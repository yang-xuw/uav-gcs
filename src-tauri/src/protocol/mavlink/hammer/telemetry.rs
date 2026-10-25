//! Product telemetry stays in its wire units; presentation decides how to transform it.
use super::*;

fn number(fields: &mut Vec<DecodedField>, key: &str, value: f64, unit: Option<&str>) {
    // JSON has no NaN/Infinity numbers. Keep invalid wire values inspectable
    // without publishing them as valid numeric samples or silently turning them into null.
    if !value.is_finite() {
        fields.push(DecodedField::String {
            key: key.into(),
            value: value.to_string(),
        });
        return;
    }
    fields.push(DecodedField::Number {
        key: key.into(),
        value,
        unit: unit.map(str::to_owned),
    });
}

fn vector(fields: &mut Vec<DecodedField>, key: &str, values: &[f32], unit: Option<&str>) {
    for (index, value) in values.iter().enumerate() {
        number(fields, &format!("{key}_{index}"), f64::from(*value), unit);
    }
}

impl MavlinkAdapter {
    pub(in crate::protocol::mavlink) fn publish_hammer_telemetry(
        &mut self,
        frame: &MavFrame<dialect::MavMessage>,
        output: &mut ProtocolOutput,
    ) {
        let mut fields = Vec::new();
        match &frame.msg {
            dialect::MavMessage::HAMMER_THRUST_TORQUE_SETPOINT(data) => {
                number(
                    &mut fields,
                    "time_boot_ms",
                    data.time_boot_ms.into(),
                    Some("ms"),
                );
                vector(&mut fields, "thrust", &data.thrust, None);
                vector(&mut fields, "torque", &data.torque, None);
            }
            dialect::MavMessage::HAMMER_MOTOR_SETPOINT(data) => {
                number(
                    &mut fields,
                    "time_boot_ms",
                    data.time_boot_ms.into(),
                    Some("ms"),
                );
                number(&mut fields, "count", data.count.into(), None);
                fields.push(DecodedField::String {
                    key: "unit".into(),
                    value: format!("{:?}", data.unit),
                });
                vector(&mut fields, "value", &data.value, None);
            }
            dialect::MavMessage::HAMMER_SERVO_SETPOINT(data) => {
                number(
                    &mut fields,
                    "time_boot_ms",
                    data.time_boot_ms.into(),
                    Some("ms"),
                );
                number(&mut fields, "count", data.count.into(), None);
                vector(&mut fields, "angle", &data.angle, Some("rad"));
            }
            _ => return,
        }
        let timestamp_ms = now_millis();
        if let dialect::MavMessage::HAMMER_MOTOR_SETPOINT(data) = &frame.msg {
            self.publish_numeric_field(
                &frame.header(),
                frame.msg.message_name(),
                timestamp_ms,
                &DecodedField::Number {
                    key: "unit".into(),
                    value: data.unit as u8 as f64,
                    unit: None,
                },
                output,
                true,
            );
        }
        self.publish_telemetry(
            &frame.header(),
            frame.msg.message_id(),
            frame.msg.message_name(),
            timestamp_ms,
            fields,
            output,
            true,
        );
    }
}

#[cfg(test)]
#[path = "../../../../../test/rust/protocol/mavlink/hammer/telemetry.rs"]
mod tests;
