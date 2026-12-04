//! Erase, program, verify, and reboot sequence.
use super::detection::{acquire_bootloader_port, read_device_info};
use super::wire::{
    expect_ok, px4_crc32_fill_ff, px4_crc32_update, read_exact, send_cmd, PROG_MULTI_MAX,
    PROTO_BOOT, PROTO_CHIP_ERASE, PROTO_EOC, PROTO_GET_CRC, PROTO_PROG_MULTI,
};
use super::{BootloaderError, FlashState, RetainedBootloaderConnection};
use std::io::Read;
use std::path::Path;
use std::sync::atomic::Ordering;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};

// --- Main flash entry ---

#[derive(Default)]
pub struct FlashFlags {
    pub expected_board_id: Option<u32>,
    pub exact_port: bool,
}

pub struct FlashOutcome {
    pub bytes_written: usize,
}

/// Minimum interval between programming progress events.
const PROGRESS_INTERVAL: Duration = Duration::from_millis(100);

fn kib(bytes: usize) -> f64 {
    bytes as f64 / 1024.0
}

pub fn flash_firmware(
    port_name: Option<&str>,
    firmware_path: &Path,
    app_handle: &AppHandle,
    flash: &FlashState,
    flags: FlashFlags,
    retained_connection: Option<RetainedBootloaderConnection>,
) -> Result<FlashOutcome, BootloaderError> {
    flash.progress(
        app_handle,
        "waiting",
        0.0,
        &match port_name {
            Some(port) => format!("Waiting for the PX4 bootloader on {port}..."),
            None => "Waiting for a PX4 bootloader...".into(),
        },
    );

    let (detected_port_name, mut port) = acquire_bootloader_port(
        port_name,
        flags.exact_port,
        retained_connection,
        app_handle,
        flash,
        Duration::from_secs(60),
    )?;

    flash.progress(app_handle, "reading-info", 0.0, "Reading device info...");
    let mut info = read_device_info(port.as_mut()).map_err(|error| {
        BootloaderError::Protocol(format!(
            "device information read failed on {}: {}",
            detected_port_name, error
        ))
    })?;
    info.port = detected_port_name;
    let board_id = info.board_id;
    let flash_size = info.flash_size as usize;
    flash.log(
        app_handle,
        "info",
        &format!(
            "Bootloader on {}: board ID {}, board rev {}, BL rev {}, flash {:.0} KiB",
            info.port,
            board_id,
            info.board_rev,
            info.bl_rev,
            kib(flash_size)
        ),
    );
    let _ = app_handle.emit("bootloader-found", info);

    if let Some(expected) = flags.expected_board_id {
        if board_id != expected {
            return Err(BootloaderError::Protocol(format!(
                "board ID mismatch: expected {}, got {}",
                expected, board_id
            )));
        }
    }

    let mut fw = Vec::new();
    std::fs::File::open(firmware_path)
        .and_then(|file| file.take(flash_size as u64 + 1).read_to_end(&mut fw))
        .map_err(|e| BootloaderError::Protocol(format!("cannot read firmware file: {}", e)))?;

    if fw.is_empty() {
        return Err(BootloaderError::Protocol("firmware file is empty".into()));
    }

    let original_size = fw.len();
    if fw.len() % 4 != 0 {
        let pad = 4 - (fw.len() % 4);
        fw.extend(std::iter::repeat(0xFF).take(pad));
        flash.log(
            app_handle,
            "debug",
            &format!("Padded firmware with {pad} 0xFF byte(s) for 4-byte alignment"),
        );
    }

    if fw.len() > flash_size {
        return Err(BootloaderError::Protocol(format!(
            "firmware too large: {} bytes > flash size {} bytes",
            fw.len(),
            flash_size
        )));
    }

    flash.log(
        app_handle,
        "info",
        &format!(
            "Firmware image {}: {} bytes ({:.1}% of flash)",
            firmware_path.file_name().map_or_else(
                || firmware_path.display().to_string(),
                |name| name.to_string_lossy().into_owned()
            ),
            original_size,
            fw.len() as f64 / flash_size as f64 * 100.0,
        ),
    );

    // Erase
    let erase_timeout = 20.0
        + if flash_size > 2_000_000 {
            (flash_size as f64 - 2_000_000.0) / 1_000_000.0 * 4.0
        } else {
            0.0
        };

    flash.progress(
        app_handle,
        "erasing",
        0.0,
        &format!("Erasing flash (up to {}s)...", erase_timeout as u32),
    );

    let erase_started = Instant::now();
    port.set_timeout(Duration::from_secs_f64(erase_timeout))?;
    if flash.cancel.load(Ordering::SeqCst) {
        return Err(BootloaderError::Cancelled);
    }
    send_cmd(port.as_mut(), PROTO_CHIP_ERASE, true).map_err(|error| {
        BootloaderError::Protocol(format!(
            "CHIP_ERASE command failed after {:.2}s: {}",
            erase_started.elapsed().as_secs_f64(),
            error
        ))
    })?;
    port.set_timeout(Duration::from_secs(2))?;
    flash.log(
        app_handle,
        "info",
        &format!(
            "Erase finished in {:.1}s",
            erase_started.elapsed().as_secs_f64()
        ),
    );

    // Program
    let total = fw.len();
    flash.progress(
        app_handle,
        "programming",
        0.0,
        &format!("Writing firmware: 0 / {:.0} KiB", kib(total)),
    );

    let mut crc: u32 = 0;
    let start = Instant::now();
    let mut last_report = start;

    for off in (0..total).step_by(PROG_MULTI_MAX) {
        if flash.cancel.load(Ordering::SeqCst) {
            return Err(BootloaderError::Cancelled);
        }

        let end = (off + PROG_MULTI_MAX).min(total);
        let chunk = &fw[off..end];

        let mut packet = Vec::with_capacity(3 + chunk.len());
        packet.push(PROTO_PROG_MULTI);
        packet.push(chunk.len() as u8);
        packet.extend_from_slice(chunk);
        packet.push(PROTO_EOC);

        port.write_all(&packet).map_err(|error| {
            BootloaderError::Protocol(format!(
                "PROG_MULTI write failed at offset {} ({} bytes): {}",
                off,
                chunk.len(),
                error
            ))
        })?;
        expect_ok(port.as_mut()).map_err(|error| {
            BootloaderError::Protocol(format!(
                "PROG_MULTI rejected at offset {} ({} bytes): {}",
                off,
                chunk.len(),
                error
            ))
        })?;

        crc = px4_crc32_update(chunk, crc);

        if end == total || last_report.elapsed() >= PROGRESS_INTERVAL {
            last_report = Instant::now();
            let rate = kib(end) / start.elapsed().as_secs_f64().max(0.001);
            flash.progress(
                app_handle,
                "programming",
                end as f64 / total as f64 * 100.0,
                &format!(
                    "Writing firmware: {:.0} / {:.0} KiB · {:.1} KiB/s",
                    kib(end),
                    kib(total),
                    rate
                ),
            );
        }
    }

    let elapsed = start.elapsed().as_secs_f64();
    flash.log(
        app_handle,
        "info",
        &format!(
            "Wrote {} bytes in {:.1}s ({:.1} KiB/s)",
            total,
            elapsed,
            kib(total) / elapsed.max(0.001)
        ),
    );

    if flash_size > total {
        crc = px4_crc32_fill_ff(flash_size - total, crc);
    }

    // Verify CRC
    flash.progress(app_handle, "verifying", 100.0, "Verifying CRC...");

    port.set_timeout(Duration::from_secs(5))?;
    port.write_all(&[PROTO_GET_CRC, PROTO_EOC])
        .map_err(|error| {
            BootloaderError::Protocol(format!("GET_CRC command write failed: {}", error))
        })?;
    let mut crc_buf = [0u8; 4];
    read_exact(port.as_mut(), &mut crc_buf).map_err(|error| {
        BootloaderError::Protocol(format!("GET_CRC response read failed: {}", error))
    })?;
    expect_ok(port.as_mut())
        .map_err(|error| BootloaderError::Protocol(format!("GET_CRC rejected: {}", error)))?;
    let board_crc = u32::from_le_bytes(crc_buf);

    if board_crc != crc {
        return Err(BootloaderError::CrcMismatch {
            local: crc,
            board: board_crc,
        });
    }
    flash.log(app_handle, "info", &format!("CRC verified (0x{:08X})", crc));

    // Boot
    flash.progress(
        app_handle,
        "booting",
        100.0,
        "Rebooting into the new firmware...",
    );

    port.write_all(&[PROTO_BOOT, PROTO_EOC]).map_err(|error| {
        BootloaderError::Protocol(format!("BOOT command write failed: {}", error))
    })?;
    if let Err(error) = port.flush() {
        flash.log(
            app_handle,
            "warn",
            &format!("BOOT command sent but serial flush failed: {}", error),
        );
    }
    std::thread::sleep(Duration::from_secs(1));

    Ok(FlashOutcome {
        bytes_written: original_size,
    })
}
