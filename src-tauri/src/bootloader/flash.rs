//! Erase, program, verify, and reboot sequence.
use super::detection::{acquire_bootloader_port, read_device_info};
use super::wire::{
    expect_ok, px4_crc32_fill_ff, px4_crc32_update, read_exact, send_cmd, PROG_MULTI_MAX,
    PROTO_BOOT, PROTO_CHIP_ERASE, PROTO_EOC, PROTO_GET_CRC, PROTO_PROG_MULTI,
};
use super::{emit_log, emit_progress, BootloaderError, RetainedBootloaderConnection};
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};

// --- Main flash entry ---

#[derive(Default)]
pub struct FlashFlags {
    pub expected_board_id: Option<u32>,
}

pub struct FlashOutcome {
    pub bytes_written: usize,
}

pub fn flash_firmware(
    port_name: Option<&str>,
    firmware_path: &Path,
    app_handle: &AppHandle,
    cancel_flag: &AtomicBool,
    flags: FlashFlags,
    retained_connection: Option<RetainedBootloaderConnection>,
) -> Result<FlashOutcome, BootloaderError> {
    emit_log(
        app_handle,
        "info",
        "flash",
        &format!(
            "Flash request started: firmware={}, preferred port={}",
            firmware_path.display(),
            port_name.unwrap_or("automatic detection")
        ),
    );
    emit_progress(
        app_handle,
        "waiting",
        0.0,
        "Waiting for a PX4 bootloader...",
    );

    let (detected_port_name, mut port) = acquire_bootloader_port(
        port_name,
        retained_connection,
        app_handle,
        cancel_flag,
        Duration::from_secs(60),
    )?;

    emit_log(
        app_handle,
        "info",
        "open",
        &format!(
            "Exclusive serial session acquired on {}",
            detected_port_name
        ),
    );

    emit_progress(app_handle, "reading-info", 5.0, "Reading device info...");
    let mut info = read_device_info(port.as_mut()).map_err(|error| {
        BootloaderError::Protocol(format!(
            "device information read failed on {}: {}",
            detected_port_name, error
        ))
    })?;
    info.port = detected_port_name;
    let bl_rev = info.bl_rev;
    let board_id = info.board_id;
    let board_rev = info.board_rev;
    let flash_size = info.flash_size as usize;
    let _ = app_handle.emit("bootloader-found", info);

    emit_progress(
        app_handle,
        "reading-info",
        5.0,
        &format!(
            "BL rev={}, Board ID={}, Board rev={}, Flash={} bytes",
            bl_rev, board_id, board_rev, flash_size
        ),
    );

    if let Some(expected) = flags.expected_board_id {
        if board_id != expected {
            return Err(BootloaderError::Protocol(format!(
                "board ID mismatch: expected {}, got {}",
                expected, board_id
            )));
        }
    }

    let mut fw = std::fs::read(firmware_path)
        .map_err(|e| BootloaderError::Protocol(format!("cannot read firmware file: {}", e)))?;

    if fw.is_empty() {
        return Err(BootloaderError::Protocol("firmware file is empty".into()));
    }

    let original_size = fw.len();
    emit_log(
        app_handle,
        "info",
        "firmware",
        &format!("Firmware file loaded: {} bytes", original_size),
    );

    if fw.len() % 4 != 0 {
        let pad = 4 - (fw.len() % 4);
        fw.extend(std::iter::repeat(0xFF).take(pad));
        emit_log(
            app_handle,
            "debug",
            "firmware",
            &format!(
                "Padded firmware with {} 0xFF byte(s) for 4-byte alignment",
                pad
            ),
        );
    }

    if fw.len() > flash_size {
        return Err(BootloaderError::Protocol(format!(
            "firmware too large: {} bytes > flash size {} bytes",
            fw.len(),
            flash_size
        )));
    }

    emit_log(
        app_handle,
        "info",
        "firmware",
        &format!(
            "Firmware validation passed: {} programmed bytes, {:.1}% of {}-byte flash",
            fw.len(),
            fw.len() as f64 / flash_size as f64 * 100.0,
            flash_size
        ),
    );

    // Erase
    let erase_timeout = 20.0
        + if flash_size > 2_000_000 {
            (flash_size as f64 - 2_000_000.0) / 1_000_000.0 * 4.0
        } else {
            0.0
        };

    emit_progress(
        app_handle,
        "erasing",
        10.0,
        &format!("Erasing flash (may take {}s)...", erase_timeout as u32),
    );

    let erase_started = Instant::now();
    port.set_timeout(Duration::from_secs_f64(erase_timeout))?;
    send_cmd(port.as_mut(), PROTO_CHIP_ERASE, true).map_err(|error| {
        BootloaderError::Protocol(format!(
            "CHIP_ERASE command failed after {:.2}s: {}",
            erase_started.elapsed().as_secs_f64(),
            error
        ))
    })?;
    port.set_timeout(Duration::from_secs(2))?;
    emit_log(
        app_handle,
        "info",
        "erasing",
        &format!(
            "CHIP_ERASE acknowledged after {:.2}s",
            erase_started.elapsed().as_secs_f64()
        ),
    );

    // Program
    emit_progress(app_handle, "programming", 10.0, "Programming...");

    let mut crc: u32 = 0;
    let mut last_percent: u32 = 10;
    let start = Instant::now();
    let chunk_count = fw.len().div_ceil(PROG_MULTI_MAX);
    emit_log(
        app_handle,
        "info",
        "programming",
        &format!(
            "Starting {} PROG_MULTI chunk(s), up to {} bytes per chunk",
            chunk_count, PROG_MULTI_MAX
        ),
    );

    for off in (0..fw.len()).step_by(PROG_MULTI_MAX) {
        if cancel_flag.load(Ordering::SeqCst) {
            return Err(BootloaderError::Cancelled);
        }

        let end = (off + PROG_MULTI_MAX).min(fw.len());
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

        let percent = 10 + ((off + chunk.len()) as f64 / fw.len() as f64 * 80.0) as u32;
        if percent != last_percent && (percent % 10 == 0 || percent >= 90) {
            let elapsed = start.elapsed().as_secs_f64();
            let speed = if elapsed > 0.0 {
                (off + chunk.len()) as f64 / elapsed / 1024.0
            } else {
                0.0
            };
            emit_progress(
                app_handle,
                "programming",
                percent as f64,
                &format!("{}%  {:.1} KiB/s", percent, speed),
            );
            last_percent = percent;
        }
    }

    emit_log(
        app_handle,
        "info",
        "programming",
        &format!(
            "Programming acknowledged: {} bytes in {:.2}s ({:.1} KiB/s)",
            fw.len(),
            start.elapsed().as_secs_f64(),
            fw.len() as f64 / start.elapsed().as_secs_f64().max(0.001) / 1024.0
        ),
    );

    if flash_size > fw.len() {
        crc = px4_crc32_fill_ff(flash_size - fw.len(), crc);
    }

    emit_log(
        app_handle,
        "info",
        "verifying",
        &format!(
            "Local PX4 CRC over {} flash bytes (unused bytes as 0xFF): 0x{:08X}",
            flash_size, crc
        ),
    );

    // Verify CRC
    emit_progress(app_handle, "verifying", 95.0, "Verifying CRC...");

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
    emit_log(
        app_handle,
        "info",
        "verifying",
        &format!("Bootloader reported CRC: 0x{:08X}", board_crc),
    );

    if board_crc != crc {
        return Err(BootloaderError::CrcMismatch {
            local: crc,
            board: board_crc,
        });
    }

    emit_progress(
        app_handle,
        "verifying",
        98.0,
        &format!("CRC OK: 0x{:08X}", crc),
    );

    // Boot
    emit_progress(app_handle, "booting", 100.0, "Booting application...");

    port.write_all(&[PROTO_BOOT, PROTO_EOC]).map_err(|error| {
        BootloaderError::Protocol(format!("BOOT command write failed: {}", error))
    })?;
    match port.flush() {
        Ok(()) => emit_log(
            app_handle,
            "debug",
            "booting",
            "BOOT command sent and serial output flushed",
        ),
        Err(error) => emit_log(
            app_handle,
            "warn",
            "booting",
            &format!("BOOT command sent but serial flush failed: {}", error),
        ),
    }
    std::thread::sleep(Duration::from_secs(1));

    Ok(FlashOutcome {
        bytes_written: original_size,
    })
}
