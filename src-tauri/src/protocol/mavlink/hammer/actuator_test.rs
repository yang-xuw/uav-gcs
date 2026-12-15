//! Periodic actuator targets on the existing peer connection.
use super::*;
use dialect::{HAMMER_ACTUATOR_TEST_ACK_DATA, HAMMER_ACTUATOR_TEST_DATA};
use serde::Deserialize;

const SEND_INTERVAL_MS: u64 = 50;
// Device-side validity of each frame; also how long a view may go without updating its targets.
const FRAME_TIMEOUT_MS: u16 = 500;
const ACK_TIMEOUT_MS: u64 = 1000;
const MISSING_ACK: &str = "No actuator test acknowledgement from the flight controller";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Request {
    system_id: u8,
    component_id: u8,
    test_id: Option<String>,
    duration_ms: Option<u32>,
    #[serde(default)]
    motor_value: [f32; 16],
    #[serde(default)]
    servo_angle: [f32; 16],
    #[serde(default)]
    motor_mask: u16,
    #[serde(default)]
    servo_mask: u16,
}

struct TimedTest {
    id: String,
    deadline: u64,
}

struct Running {
    target: HAMMER_ACTUATOR_TEST_DATA,
    started_at: u64,
    updated_at: u64,
    acknowledged_at: Option<u64>,
    next_send: u64,
    timed: Option<TimedTest>,
}

impl Running {
    fn address(&self) -> (u8, u8) {
        (self.target.target_system, self.target.target_component)
    }

    fn matches(&self, target: (u8, u8), test_id: Option<&str>) -> bool {
        self.address() == target && self.timed.as_ref().map(|test| test.id.as_str()) == test_id
    }
}

struct FinishedTest {
    id: String,
    target: (u8, u8),
    result: Result<(), String>,
}

#[derive(Default)]
pub(in crate::protocol::mavlink) struct ActuatorTest {
    running: Option<Running>,
    error: Option<String>,
    finished: Option<FinishedTest>,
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
        let Some(running) = self.running.take() else {
            return Vec::new();
        };
        let target = running.address();
        if let Some(timed) = running.timed {
            let error = error.clone().or_else(|| {
                running
                    .acknowledged_at
                    .is_none()
                    .then(|| MISSING_ACK.into())
            });
            self.finished = Some(FinishedTest {
                id: timed.id,
                target,
                result: error.map_or(Ok(()), Err),
            });
        }
        self.error = error;
        vec![self.frame(HAMMER_ACTUATOR_TEST_DATA {
            target_system: target.0,
            target_component: target.1,
            ..Default::default()
        })]
    }

    fn verify(&self, target: (u8, u8), test_id: &str) -> Result<Vec<Vec<u8>>, String> {
        if let Some(running) = self
            .running
            .as_ref()
            .filter(|running| running.matches(target, Some(test_id)))
        {
            return running
                .acknowledged_at
                .map(|_| Vec::new())
                .ok_or_else(|| MISSING_ACK.into());
        }
        let result = self
            .finished
            .as_ref()
            .filter(|test| test.id == test_id && test.target == target)
            .ok_or("The actuator test result is unavailable")?;
        result.result.clone().map(|()| Vec::new())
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
        let test_id = data.test_id.as_deref();
        if request.command_id == "mavlink.actuator-test.stop" {
            if self
                .actuator_test
                .running
                .as_ref()
                .is_some_and(|running| running.matches(target, test_id))
            {
                return Ok(self
                    .actuator_test
                    .stop(test_id.map(|_| "Actuator test cancelled".into())));
            }
            return Ok(Vec::new());
        }
        if request.command_id == "mavlink.actuator-test.verify" {
            return self
                .actuator_test
                .verify(target, test_id.ok_or("Provide a timed actuator test ID")?);
        }
        let now = now_millis();
        let starting = request.command_id == "mavlink.actuator-test.start";
        let deadline = match data.duration_ms {
            Some(0) => return Err("Actuator test durations must be positive".into()),
            duration => duration.map(|duration| now + u64::from(duration)),
        };
        if test_id.is_some_and(|id| id.is_empty() || id.len() > 128) {
            return Err("Invalid actuator test ID".into());
        }
        // A timed test has an ID and a deadline; its updates name the ID and may move the deadline.
        if deadline.is_some() && test_id.is_none()
            || starting && test_id.is_some() && deadline.is_none()
        {
            return Err("A timed actuator test requires a test ID and a duration".into());
        }
        if starting && test_id.is_some() && data.motor_mask == 0 && data.servo_mask == 0 {
            return Err("Select at least one actuator to test".into());
        }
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
            timeout_ms: FRAME_TIMEOUT_MS,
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
                started_at: now,
                updated_at: now,
                acknowledged_at: None,
                next_send: now + SEND_INTERVAL_MS,
                timed: test_id.zip(deadline).map(|(id, deadline)| TimedTest {
                    id: id.into(),
                    deadline,
                }),
            });
            return Ok(vec![self.actuator_test.frame(message)]);
        }
        let running = self.actuator_test.running.as_mut().ok_or_else(|| {
            self.actuator_test
                .error
                .clone()
                .unwrap_or("Actuator sending has stopped".into())
        })?;
        if !running.matches(target, test_id) {
            return Err("Actuator test belongs to a different device or test".into());
        }
        if let (Some(test), Some(deadline)) = (&mut running.timed, deadline) {
            test.deadline = deadline;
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
        let target = running.address();
        let error = if !self.actuator_target_ready(target, now) {
            Some("Actuator test stopped: device armed or heartbeat lost")
        } else if running.timed.is_none()
            && now.saturating_sub(running.updated_at) >= u64::from(FRAME_TIMEOUT_MS)
        {
            Some("Actuator test view stopped updating")
        } else {
            let last_ack = running.acknowledged_at.unwrap_or(running.started_at);
            (now.saturating_sub(last_ack) >= ACK_TIMEOUT_MS).then_some(MISSING_ACK)
        };
        let expired = running
            .timed
            .as_ref()
            .is_some_and(|test| now >= test.deadline);
        if error.is_some() || expired {
            output
                .pending_tx
                .extend(self.actuator_test.stop(error.map(str::to_string)));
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
        if (header.system_id, header.component_id) != running.address()
            || (ack.target_system, ack.target_component) != (HOST_SYSTEM, HOST_COMPONENT)
        {
            return;
        }
        match ack.result as u8 {
            0 => running.acknowledged_at = Some(now_millis()),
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
