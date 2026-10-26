//! Periodic actuator targets on the existing peer connection.
use super::*;
use dialect::{HAMMER_ACTUATOR_TEST_ACK_DATA, HAMMER_ACTUATOR_TEST_DATA};
use serde::Deserialize;

const SEND_INTERVAL_MS: u64 = 50;
const UI_TIMEOUT_MS: u64 = 500;
const ACK_TIMEOUT_MS: u64 = 1000;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Request {
    system_id: u8,
    component_id: u8,
    #[serde(default)]
    motor_value: [f32; 16],
    #[serde(default)]
    servo_angle: [f32; 16],
    #[serde(default)]
    motor_mask: u16,
    #[serde(default)]
    servo_mask: u16,
}

struct Running {
    target: HAMMER_ACTUATOR_TEST_DATA,
    updated_at: u64,
    acknowledged_at: u64,
    next_send: u64,
}

#[derive(Default)]
pub(in crate::protocol::mavlink) struct ActuatorTest {
    running: Option<Running>,
    error: Option<String>,
    sequence: u8,
}

impl ActuatorTest {
    pub(in crate::protocol::mavlink) fn active(&self) -> bool {
        self.running.is_some()
    }

    fn frame(&mut self, data: HAMMER_ACTUATOR_TEST_DATA) -> Vec<u8> {
        let mut raw = MAVLinkV2MessageRaw::new();
        raw.serialize_message(
            MavHeader {
                system_id: HOST_SYSTEM,
                component_id: HOST_COMPONENT,
                sequence: self.sequence,
            },
            &dialect::MavMessage::HAMMER_ACTUATOR_TEST(data),
        );
        self.sequence = self.sequence.wrapping_add(1);
        raw.as_slice()[..12 + raw.payload_length() as usize].to_vec()
    }

    fn stop(&mut self, error: Option<String>) -> Vec<Vec<u8>> {
        self.error = error;
        let Some(running) = self.running.take() else {
            return Vec::new();
        };
        vec![self.frame(HAMMER_ACTUATOR_TEST_DATA {
            target_system: running.target.target_system,
            target_component: running.target.target_component,
            ..Default::default()
        })]
    }
}

impl MavlinkAdapter {
    fn actuator_target_ready(&self, target: (u8, u8), now: u64) -> bool {
        self.parameters
            .heartbeats
            .get(&target)
            .is_some_and(|(armed, seen)| !armed && now.saturating_sub(*seen) < 3000)
    }

    pub(in crate::protocol::mavlink) fn handle_actuator_test_command(
        &mut self,
        request: ProtocolTxRequest,
    ) -> Result<Vec<Vec<u8>>, String> {
        let data: Request = serde_json::from_value(request.payload.unwrap_or_default())
            .map_err(|error| format!("Invalid actuator targets: {error}"))?;
        let target = (data.system_id, data.component_id);
        if request.command_id == "mavlink.actuator-test.stop" {
            if self.actuator_test.running.as_ref().is_some_and(|running| {
                (
                    running.target.target_system,
                    running.target.target_component,
                ) == target
            }) {
                return Ok(self.actuator_test.stop(None));
            }
            return Ok(Vec::new());
        }
        let now = now_millis();
        if !self.actuator_target_ready(target, now) {
            return Err("A recent disarmed heartbeat is required for actuator testing".into());
        }
        if self.parameters.busy() {
            return Err("Finish the parameter operation before testing".into());
        }
        if self.parameters.hammer.target != target || self.parameters.hammer.records.is_empty() {
            return Err("Read this Flying Hammer device before testing".into());
        }
        for index in 0..16 {
            if data.motor_mask & (1 << index) != 0
                && (!data.motor_value[index].is_finite()
                    || !(0.0..=1.0).contains(&data.motor_value[index]))
            {
                return Err("Motor test values must be between 0 and 1".into());
            }
            if data.servo_mask & (1 << index) != 0 && !data.servo_angle[index].is_finite() {
                return Err("Servo test angles must be finite".into());
            }
        }
        let mut message = HAMMER_ACTUATOR_TEST_DATA {
            target_system: target.0,
            target_component: target.1,
            timeout_ms: 500,
            motor_mask: data.motor_mask,
            servo_mask: data.servo_mask,
            ..Default::default()
        };
        for index in 0..16 {
            if data.motor_mask & (1 << index) != 0 {
                message.motor_value[index] = data.motor_value[index];
            }
            if data.servo_mask & (1 << index) != 0 {
                message.servo_angle[index] = data.servo_angle[index];
            }
        }
        if request.command_id == "mavlink.actuator-test.start" {
            if self.actuator_test.active() {
                return Err("An actuator test is already running".into());
            }
            self.actuator_test.error = None;
            self.actuator_test.running = Some(Running {
                target: message.clone(),
                updated_at: now,
                acknowledged_at: now,
                next_send: now + SEND_INTERVAL_MS,
            });
            return Ok(vec![self.actuator_test.frame(message)]);
        }
        let running = self.actuator_test.running.as_mut().ok_or_else(|| {
            self.actuator_test
                .error
                .clone()
                .unwrap_or("Actuator sending has stopped".into())
        })?;
        if (
            running.target.target_system,
            running.target.target_component,
        ) != target
        {
            return Err("Actuator test belongs to a different device".into());
        }
        running.target = message;
        running.updated_at = now;
        Ok(Vec::new())
    }

    pub(in crate::protocol::mavlink) fn actuator_test_idle(
        &mut self,
        now: u64,
        output: &mut ProtocolOutput,
    ) {
        let Some(running) = &self.actuator_test.running else {
            return;
        };
        let target = (
            running.target.target_system,
            running.target.target_component,
        );
        let error = if now.saturating_sub(running.updated_at) >= UI_TIMEOUT_MS {
            Some("Actuator test view stopped updating")
        } else if !self.actuator_target_ready(target, now) {
            Some("Actuator test stopped: device armed or heartbeat lost")
        } else if now.saturating_sub(running.acknowledged_at) >= ACK_TIMEOUT_MS {
            Some("No actuator test acknowledgement from the flight controller")
        } else {
            None
        };
        if let Some(error) = error {
            output
                .pending_tx
                .extend(self.actuator_test.stop(Some(error.into())));
        } else if now >= running.next_send {
            let running = self.actuator_test.running.as_mut().unwrap();
            running.next_send = now + SEND_INTERVAL_MS;
            let data = running.target.clone();
            output.pending_tx.push(self.actuator_test.frame(data));
        }
    }

    pub(in crate::protocol::mavlink) fn handle_actuator_test_ack(
        &mut self,
        ack: &HAMMER_ACTUATOR_TEST_ACK_DATA,
        header: &MavHeader,
        output: &mut ProtocolOutput,
    ) {
        let Some(running) = &mut self.actuator_test.running else {
            return;
        };
        if (header.system_id, header.component_id)
            != (
                running.target.target_system,
                running.target.target_component,
            )
            || (ack.target_system, ack.target_component) != (HOST_SYSTEM, HOST_COMPONENT)
        {
            return;
        }
        match ack.result as u8 {
            0 => running.acknowledged_at = now_millis(),
            result => {
                let error = if result == 1 {
                    "Flight controller rejected the actuator targets"
                } else {
                    "Flight controller does not permit actuator testing"
                };
                output
                    .pending_tx
                    .extend(self.actuator_test.stop(Some(error.into())));
            }
        }
    }
}

#[cfg(test)]
#[path = "../../../../../test/rust/protocol/mavlink/hammer/actuator_test.rs"]
mod tests;
