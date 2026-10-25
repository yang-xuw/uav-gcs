//! SET_MESSAGE_INTERVAL transactions. ACK identifies the command and source, not the stream.
use super::*;
use crate::session::types::{MavlinkMessageIntervalEvent, MessageIntervalState};
use mavlink::dialects::ardupilotmega::{MavCmd, MavResult, COMMAND_ACK_DATA, COMMAND_LONG_DATA};
use serde::Deserialize;

const HOST_SYSTEM: u8 = 255;
const HOST_COMPONENT: u8 = 190;
const ACK_TIMEOUT_MS: u64 = 2000;
const PROGRESS_TIMEOUT_MS: u64 = 10_000;
// Largest f32 below INT32_MAX: COMMAND_LONG cannot encode the exact integer endpoint.
const MAX_INTERVAL_US: i64 = 2_147_483_520;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Request {
    request_id: String,
    system_id: u8,
    component_id: u8,
    message_id: u32,
    interval_us: i64,
}

struct Pending {
    request_id: String,
    target: (u8, u8),
    message_id: u32,
    interval_us: i32,
    started_at: u64,
    sent_at: u64,
    attempts: u8,
    confirmation: u8,
    in_progress: bool,
    unconfirmed: bool,
}

impl Pending {
    fn frame(&self) -> Vec<u8> {
        let message = MavMessage::COMMAND_LONG(COMMAND_LONG_DATA {
            target_system: self.target.0,
            target_component: self.target.1,
            command: MavCmd::MAV_CMD_SET_MESSAGE_INTERVAL,
            confirmation: self.confirmation,
            param1: self.message_id as f32,
            param2: self.interval_us as f32,
            param3: 0.0,
            param4: 0.0,
            param5: 0.0,
            param6: 0.0,
            param7: 0.0,
        });
        let mut raw = MAVLinkV2MessageRaw::new();
        raw.serialize_message(
            MavHeader {
                system_id: HOST_SYSTEM,
                component_id: HOST_COMPONENT,
                sequence: self.confirmation,
            },
            &message,
        );
        raw.as_slice()[..12 + raw.payload_length() as usize].to_vec()
    }

    fn event(
        &self,
        state: MessageIntervalState,
        message: Option<String>,
        available_after_ms: Option<u64>,
    ) -> ProtocolEvent {
        ProtocolEvent::MavlinkMessageInterval(MavlinkMessageIntervalEvent {
            session_id: String::new(),
            peer_id: None,
            peer_addr: None,
            system_id: self.target.0,
            component_id: self.target.1,
            message_id: self.message_id,
            request_id: self.request_id.clone(),
            interval_us: self.interval_us,
            state,
            message,
            available_after_ms,
            timestamp_ms: now_millis(),
        })
    }
}

#[derive(Default)]
pub(super) struct MessageIntervals {
    pending: Option<Pending>,
    cooldowns: std::collections::HashMap<(u8, u8), u64>,
    pub events: Vec<ProtocolEvent>,
}

impl MessageIntervals {
    pub(super) fn retained_bytes(&self) -> usize {
        self.pending.as_ref().map_or(0, |pending| {
            std::mem::size_of::<Pending>() + pending.request_id.capacity()
        }) + self.events.capacity() * std::mem::size_of::<ProtocolEvent>()
            + self.cooldowns.capacity() * std::mem::size_of::<((u8, u8), u64)>()
    }
}

impl MavlinkAdapter {
    pub(super) fn set_message_interval(
        &mut self,
        payload: Option<&serde_json::Value>,
    ) -> Result<Vec<Vec<u8>>, String> {
        let request: Request =
            serde_json::from_value(payload.cloned().ok_or("Missing message rate request")?)
                .map_err(|error| format!("Invalid message rate request: {error}"))?;
        if request.request_id.is_empty() || request.request_id.len() > 128 {
            return Err("Invalid message rate request ID".into());
        }
        if request.system_id == 0 || request.component_id == 0 || request.message_id > 0x00ff_ffff {
            return Err("Select a valid source and MAVLink message ID".into());
        }
        if request.message_id == 0 {
            return Err("HEARTBEAT has a fixed transmission interval".into());
        }
        if !(-1..=MAX_INTERVAL_US).contains(&request.interval_us) {
            return Err("Message interval must be -1, 0, or a positive microsecond interval within INT32 range".into());
        }
        let interval_us = (request.interval_us as f32) as i32;
        let target = (request.system_id, request.component_id);
        let now = now_millis();
        if self
            .message_intervals
            .cooldowns
            .get(&target)
            .is_some_and(|deadline| now < *deadline)
        {
            return Err("Waiting for acknowledgements from the previous retry to settle".into());
        }
        let confirmation = if let Some(previous) = &self.message_intervals.pending {
            if !previous.unconfirmed {
                return Err("A message rate change is already pending on this link".into());
            }
            if previous.target != target
                || previous.message_id != request.message_id
                || previous.interval_us != interval_us
            {
                return Err(
                    "Retry the unconfirmed rate change or reconnect before changing another stream"
                        .into(),
                );
            }
            previous.confirmation.saturating_add(1)
        } else {
            0
        };
        let pending = Pending {
            request_id: request.request_id,
            target,
            message_id: request.message_id,
            interval_us,
            started_at: now,
            sent_at: now,
            attempts: 1,
            confirmation,
            in_progress: false,
            unconfirmed: false,
        };
        let frame = pending.frame();
        self.message_intervals.events.push(pending.event(
            MessageIntervalState::Pending,
            None,
            None,
        ));
        self.message_intervals.pending = Some(pending);
        Ok(vec![frame])
    }

    pub(super) fn handle_message_interval_ack(
        &mut self,
        ack: &COMMAND_ACK_DATA,
        header: &MavHeader,
        output: &mut ProtocolOutput,
    ) {
        let Some(pending) = &mut self.message_intervals.pending else {
            return;
        };
        if ack.command != MavCmd::MAV_CMD_SET_MESSAGE_INTERVAL
            || (header.system_id, header.component_id) != pending.target
            || ack.target_system != 0 && ack.target_system != HOST_SYSTEM
            || ack.target_component != 0 && ack.target_component != HOST_COMPONENT
        {
            return;
        }
        if ack.result == MavResult::MAV_RESULT_IN_PROGRESS {
            pending.in_progress = true;
            if !pending.unconfirmed {
                output.protocol_events.push(pending.event(
                    MessageIntervalState::Pending,
                    Some("Device is applying the rate change".into()),
                    None,
                ));
            }
            return;
        }
        let accepted = ack.result == MavResult::MAV_RESULT_ACCEPTED;
        let message = (!accepted)
            .then(|| format!("Rate change rejected: {:?}", ack.result).replace("MAV_RESULT_", ""));
        // Retries may produce duplicate ACKs without a stream ID. Leave a quiet
        // window covering our retry train before issuing another command to this source.
        let available_after_ms =
            (pending.confirmation > 0).then(|| now_millis() + ACK_TIMEOUT_MS * 3);
        if let Some(deadline) = available_after_ms {
            self.message_intervals
                .cooldowns
                .insert(pending.target, deadline);
        }
        output.protocol_events.push(pending.event(
            if accepted {
                MessageIntervalState::Accepted
            } else {
                MessageIntervalState::Rejected
            },
            message,
            available_after_ms,
        ));
        self.message_intervals.pending = None;
    }

    pub(super) fn message_interval_idle(&mut self, now: u64, output: &mut ProtocolOutput) {
        self.message_intervals
            .cooldowns
            .retain(|_, deadline| now < *deadline);
        output
            .protocol_events
            .append(&mut self.message_intervals.events);
        let Some(pending) = &mut self.message_intervals.pending else {
            return;
        };
        if pending.unconfirmed {
            return;
        }
        if pending.in_progress {
            if now.saturating_sub(pending.started_at) < PROGRESS_TIMEOUT_MS {
                return;
            }
        } else {
            if now.saturating_sub(pending.sent_at) < ACK_TIMEOUT_MS {
                return;
            }
            if pending.attempts < 3 {
                pending.attempts += 1;
                pending.confirmation = pending.confirmation.saturating_add(1);
                pending.sent_at = now;
                output.pending_tx.push(pending.frame());
                return;
            }
        }
        pending.unconfirmed = true;
        output.protocol_events.push(pending.event(MessageIntervalState::Unconfirmed,
            Some("No final acknowledgement. The rate may have changed; retry this request or reconnect before changing another stream.".into()), None));
    }
}

#[cfg(test)]
#[path = "../../../../test/rust/protocol/mavlink/message_interval.rs"]
mod tests;
