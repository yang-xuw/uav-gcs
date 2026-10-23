use std::io::{Read, Write};
use std::sync::atomic::{AtomicBool, Ordering};

use super::package::Package;
use super::types::DeviceInfo;
use super::wire::{Client, Clock, ABORT, BEGIN, DATA, END, REBOOT};
use super::{Error, Result};

pub enum Event {
    Device(DeviceInfo),
    Progress {
        stage: &'static str,
        offset: u32,
        total: u32,
        message: String,
    },
    Committed,
}

#[derive(Debug)]
pub enum Outcome {
    Committed {
        reboot_confirmed: bool,
        message: String,
    },
    Cancelled {
        confirmed: bool,
        message: String,
    },
}

fn progress(
    emit: &mut impl FnMut(Event),
    stage: &'static str,
    offset: u32,
    total: u32,
    message: impl Into<String>,
) {
    emit(Event::Progress {
        stage,
        offset,
        total,
        message: message.into(),
    });
}

pub fn abort<P: Read + Write, C: Clock>(
    client: &mut Client<P, C>,
    transfer_id: u32,
    emit: &mut impl FnMut(Event),
) -> Outcome {
    progress(
        emit,
        "cancelling",
        0,
        0,
        "Waiting for the device to acknowledge ABORT…",
    );
    let result = client
        .request(ABORT, transfer_id, &[], &AtomicBool::new(false))
        .and_then(|reply| reply.check());
    if let Ok(info) = client.get_info(&AtomicBool::new(false)) {
        emit(Event::Device(info));
    }
    match result {
        Ok(()) => Outcome::Cancelled { confirmed: true, message: "Upgrade aborted. Any flash already erased must be programmed again.".into() },
        Err(error) => Outcome::Cancelled { confirmed: false, message: format!("Stopped sending, but ABORT was not confirmed: {error}. Read the device before retrying.") },
    }
}

pub fn reboot<P: Read + Write, C: Clock>(
    client: &mut Client<P, C>,
    transfer_id: u32,
) -> Result<()> {
    client
        .request(REBOOT, transfer_id, &[], &AtomicBool::new(false))?
        .check()
}

fn finish<P: Read + Write, C: Clock>(
    client: &mut Client<P, C>,
    transfer_id: u32,
    cancel: &AtomicBool,
    emit: &mut impl FnMut(Event),
) -> Outcome {
    emit(Event::Committed);
    if cancel.load(Ordering::SeqCst) {
        return Outcome::Committed { reboot_confirmed: false, message: "Firmware is verified and committed. Reboot was skipped because cancellation was requested.".into() };
    }
    progress(
        emit,
        "rebooting",
        1,
        1,
        "Firmware committed; waiting for reboot acknowledgement…",
    );
    match reboot(client, transfer_id) {
        Ok(()) => Outcome::Committed { reboot_confirmed: true, message: "Firmware verified and committed. Reboot acknowledged; allow the 3-second boot window to expire.".into() },
        Err(error) => Outcome::Committed { reboot_confirmed: false, message: format!("Firmware is verified and committed, but reboot was not confirmed: {error}") },
    }
}

pub fn upload<P: Read + Write, C: Clock>(
    client: &mut Client<P, C>,
    info: &DeviceInfo,
    package: &Package,
    cancel: &AtomicBool,
    emit: &mut impl FnMut(Event),
) -> Result<Outcome> {
    package.check_device(info)?;
    if info.state == 6 {
        if info.confirms(&package.info) {
            return Ok(finish(client, info.transfer_id, cancel, emit));
        }
        return Err(Error::Invalid(
            "The device has a committed update. Reboot it before uploading another package.".into(),
        ));
    }
    if cancel.load(Ordering::SeqCst) {
        return Ok(Outcome::Cancelled {
            confirmed: true,
            message: "Stopped before BEGIN; no firmware was written.".into(),
        });
    }
    let total = package.info.payload_size;
    progress(
        emit,
        "beginning",
        0,
        total,
        "Opening the firmware transfer…",
    );
    let begin = client.request(BEGIN, 0, &package.header, cancel)?;
    begin.check()?;
    if begin.transfer_id == 0 || begin.next_offset > total {
        return Err(Error::Invalid(
            "BEGIN returned an invalid transfer ID or body offset".into(),
        ));
    }
    let id = begin.transfer_id;
    let mut offset = begin.next_offset;
    let mut current = info.clone();
    current.transfer_id = id;
    current.state = begin.state;
    current.next_offset = offset;
    current.flags |= 2;
    current.active_payload_size = total;
    current.active_firmware_version = package.info.firmware_version;
    current.active_payload_sha256 = package.info.payload_sha256;
    emit(Event::Device(current.clone()));
    let chunk_size = info.maximum_chunk_size.min(u16::MAX as u32 - 4);
    let mut corrections = 0;
    progress(
        emit,
        "transferring",
        offset,
        total,
        if offset == 0 {
            "Sending firmware body…".into()
        } else {
            format!("Resuming at byte {offset} of {total}")
        },
    );
    while offset < total {
        if cancel.load(Ordering::SeqCst) {
            return Ok(abort(client, id, emit));
        }
        let count = chunk_size.min(total - offset);
        let next = offset + count;
        let mut payload = Vec::with_capacity(4 + count as usize);
        payload.extend_from_slice(&offset.to_le_bytes());
        payload.extend_from_slice(&package.body[offset as usize..next as usize]);
        let reply = match client.request(DATA, id, &payload, cancel) {
            Ok(reply) => reply,
            Err(error) => {
                if cancel.load(Ordering::SeqCst) {
                    client.quiet();
                    return Ok(abort(client, id, emit));
                }
                return Err(error);
            }
        };
        if reply.status == 10 {
            corrections += 1;
            if reply.next_offset > total || corrections > 3 {
                return Err(Error::Invalid(
                    "Device offset is out of bounds or failed to converge after 3 corrections"
                        .into(),
                ));
            }
            offset = reply.next_offset;
            progress(
                emit,
                "transferring",
                offset,
                total,
                format!("Device corrected the next body offset to {offset}"),
            );
            continue;
        }
        reply.check()?;
        if reply.next_offset != next {
            return Err(Error::Invalid(format!(
                "DATA acknowledged byte {}, expected {next}; transmission stopped",
                reply.next_offset
            )));
        }
        offset = next;
        progress(
            emit,
            "transferring",
            offset,
            total,
            format!("{offset} / {total} bytes acknowledged"),
        );
    }
    if cancel.load(Ordering::SeqCst) {
        return Ok(abort(client, id, emit));
    }
    progress(
        emit,
        "verifying",
        total,
        total,
        "Body sent; waiting for END verification and commit…",
    );
    match client.request(END, id, &[], cancel) {
        Ok(reply) => {
            reply.check()?;
            if reply.state != 6 || reply.next_offset != total {
                return Err(Error::Invalid(
                    "END did not confirm SUCCESS with the complete body length".into(),
                ));
            }
        }
        Err(error) if error.transport_failure() => {
            client.quiet();
            if let Ok(current) = client.get_info(&AtomicBool::new(false)) {
                let committed = current.confirms(&package.info);
                emit(Event::Device(current.clone()));
                if committed {
                    return Ok(finish(client, current.transfer_id, cancel, emit));
                }
                if cancel.load(Ordering::SeqCst) && current.transfer_id == id && current.state != 6
                {
                    return Ok(abort(client, id, emit));
                }
            }
            return Err(Error::Protocol(format!("END commit was not confirmed: {error}. Reconnect using the same package to check or resume.")));
        }
        Err(error) => return Err(error),
    }
    // The END acknowledgement is authoritative; REBOOT failure must not erase this result.
    current.state = 6;
    current.next_offset = total;
    current.flags = (current.flags | 1) & !2;
    current.installed_payload_size = total;
    current.installed_firmware_version = package.info.firmware_version;
    current.installed_payload_sha256 = package.info.payload_sha256;
    emit(Event::Device(current));
    Ok(finish(client, id, cancel, emit))
}

#[cfg(test)]
#[path = "../../../test/rust/cdc_firmware/transfer.rs"]
mod tests;
