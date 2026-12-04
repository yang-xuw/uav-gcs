//! PX4 NSH carried by MAVLink SERIAL_CONTROL on the existing transport.
use super::super::*;
use crate::session::types::MavlinkShellOutputEvent;
use mavlink::dialects::ardupilotmega::{
    MavState, MavType, SerialControlDev, SerialControlFlag, HEARTBEAT_DATA, SERIAL_CONTROL_DATA,
};
use serde::Deserialize;

const GCS_SYSTEM: u8 = 255;
const GCS_COMPONENT: u8 = 190;
const HEARTBEAT_INTERVAL_MS: u64 = 1000;
const EXCLUSIVE_LEASE_MS: u64 = 30_000;

pub(in crate::protocol::mavlink) struct ShellSession {
    id: String,
    target: (u8, u8),
    tx_sequence: u8,
    output_sequence: u64,
    next_heartbeat_ms: u64,
    exclusive_until_ms: Option<u64>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ShellRequest {
    shell_id: String,
    system_id: Option<u8>,
    component_id: Option<u8>,
    bytes: Option<Vec<u8>>,
    #[serde(default)]
    exclusive: bool,
}

impl ShellSession {
    fn frame(&mut self, message: &MavMessage) -> Vec<u8> {
        let mut raw = MAVLinkV2MessageRaw::new();
        raw.serialize_message(
            MavHeader {
                system_id: GCS_SYSTEM,
                component_id: GCS_COMPONENT,
                sequence: self.tx_sequence,
            },
            message,
        );
        self.tx_sequence = self.tx_sequence.wrapping_add(1);
        raw.as_slice()[..12 + raw.payload_length() as usize].to_vec()
    }

    fn serial_control(&mut self, bytes: &[u8], flags: SerialControlFlag) -> Vec<u8> {
        debug_assert!(bytes.len() <= 70);
        let mut data = [0; 70];
        data[..bytes.len()].copy_from_slice(bytes);
        self.frame(&MavMessage::SERIAL_CONTROL(SERIAL_CONTROL_DATA {
            device: SerialControlDev::SERIAL_CONTROL_DEV_SHELL,
            flags,
            timeout: 0,
            baudrate: 0,
            count: bytes.len() as u8,
            data,
            target_system: self.target.0,
            target_component: self.target.1,
        }))
    }

    fn write(&mut self, bytes: &[u8]) -> Vec<Vec<u8>> {
        bytes
            .chunks(70)
            .map(|chunk| {
                self.serial_control(
                    chunk,
                    SerialControlFlag::SERIAL_CONTROL_FLAG_EXCLUSIVE
                        | SerialControlFlag::SERIAL_CONTROL_FLAG_RESPOND,
                )
            })
            .collect()
    }

    fn heartbeat(&mut self, timestamp_ms: u64) -> Vec<u8> {
        self.next_heartbeat_ms = timestamp_ms.saturating_add(HEARTBEAT_INTERVAL_MS);
        self.frame(&MavMessage::HEARTBEAT(HEARTBEAT_DATA {
            mavtype: MavType::MAV_TYPE_GCS,
            autopilot: MavAutopilot::MAV_AUTOPILOT_INVALID,
            system_status: MavState::MAV_STATE_ACTIVE,
            mavlink_version: 3,
            ..Default::default()
        }))
    }
}

impl MavlinkAdapter {
    pub(in crate::protocol::mavlink) fn handle_shell_command(
        &mut self,
        request: ProtocolTxRequest,
    ) -> Result<Vec<Vec<u8>>, String> {
        let payload: ShellRequest = serde_json::from_value(request.payload.unwrap_or_default())
            .map_err(|error| format!("Invalid shell request: {error}"))?;
        if payload.shell_id.is_empty() || payload.shell_id.len() > 128 {
            return Err("Invalid shell ID".into());
        }
        match request.command_id.as_str() {
            "mavlink.shell.open" => {
                let target = payload
                    .system_id
                    .zip(payload.component_id)
                    .filter(|target| self.discovered_px4_targets.contains(target))
                    .ok_or("Wait for a PX4 HEARTBEAT before opening NSH")?;
                if self
                    .shell
                    .as_ref()
                    .is_some_and(|shell| payload.exclusive || shell.exclusive_until_ms.is_some())
                {
                    return Err("A PX4 shell is already active on this link".into());
                }
                let now = now_millis();
                let mut frames = Vec::new();
                if let Some(mut previous) = self.shell.take() {
                    frames.push(previous.serial_control(&[], SerialControlFlag::empty()));
                }
                let mut shell = ShellSession {
                    id: payload.shell_id,
                    target,
                    tx_sequence: 0,
                    output_sequence: 0,
                    next_heartbeat_ms: 0,
                    exclusive_until_ms: payload.exclusive.then_some(now + EXCLUSIVE_LEASE_MS),
                };
                frames.push(shell.heartbeat(now));
                // PX4 starts NSH lazily; a newline requests its initial prompt.
                frames.extend(shell.write(b"\n"));
                self.shell = Some(shell);
                Ok(frames)
            }
            "mavlink.shell.write" => {
                let shell = self
                    .shell
                    .as_mut()
                    .filter(|shell| shell.id == payload.shell_id)
                    .ok_or("Shell is no longer open")?;
                let bytes = payload.bytes.ok_or("Missing shell bytes")?;
                if bytes.len() > 4096 {
                    return Err(
                        "Shell writes must be split into requests of at most 4096 bytes".into(),
                    );
                }
                Ok(shell.write(&bytes))
            }
            "mavlink.shell.close" => {
                // A delayed cleanup from an old panel must not close a newer shell.
                if self
                    .shell
                    .as_ref()
                    .is_some_and(|shell| shell.id == payload.shell_id)
                {
                    let mut shell = self.shell.take().unwrap();
                    Ok(vec![shell.serial_control(&[], SerialControlFlag::empty())])
                } else {
                    Ok(Vec::new())
                }
            }
            _ => Err("Unknown shell command".into()),
        }
    }

    pub(in crate::protocol::mavlink) fn handle_shell_output(
        &mut self,
        message: &SERIAL_CONTROL_DATA,
        header: &MavHeader,
        output: &mut ProtocolOutput,
    ) {
        let Some(shell) = &mut self.shell else {
            return;
        };
        if message.device != SerialControlDev::SERIAL_CONTROL_DEV_SHELL
            || !message
                .flags
                .contains(SerialControlFlag::SERIAL_CONTROL_FLAG_REPLY)
            || (header.system_id, header.component_id) != shell.target
            || (message.target_system != 0 && message.target_system != GCS_SYSTEM)
            || (message.target_component != 0 && message.target_component != GCS_COMPONENT)
            || message.count == 0
            || message.count as usize > message.data.len()
        {
            return;
        }
        shell.output_sequence += 1;
        output
            .protocol_events
            .push(ProtocolEvent::MavlinkShellOutput(MavlinkShellOutputEvent {
                session_id: String::new(),
                peer_id: None,
                peer_addr: None,
                shell_id: shell.id.clone(),
                sequence: shell.output_sequence,
                data: message.data[..message.count as usize].to_vec(),
            }));
    }

    pub(in crate::protocol::mavlink) fn shell_idle(
        &mut self,
        timestamp_ms: u64,
        output: &mut ProtocolOutput,
    ) {
        if self
            .shell
            .as_ref()
            .and_then(|shell| shell.exclusive_until_ms)
            .is_some_and(|expires| timestamp_ms >= expires)
        {
            let mut shell = self.shell.take().unwrap();
            output
                .pending_tx
                .push(shell.serial_control(&[], SerialControlFlag::empty()));
            return;
        }
        if let Some(shell) = &mut self.shell {
            if timestamp_ms >= shell.next_heartbeat_ms {
                output.pending_tx.push(shell.heartbeat(timestamp_ms));
            }
        }
    }
}

#[cfg(test)]
#[path = "../../../../../test/rust/protocol/mavlink/px4/shell.rs"]
mod tests;
