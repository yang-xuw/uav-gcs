//! Canonical flight overview channels derived from raw ULog fields.
use super::schema::ParsedNumericField;

pub(super) fn append_flight_overview_fields(
    message_name: &str,
    fields: &mut Vec<ParsedNumericField>,
) {
    let value = |key: &str| {
        fields
            .iter()
            .find(|field| field.local_key == key)
            .map(|field| field.value)
    };
    let mut derived = Vec::new();

    let mut push = |local_key: &str, value: f64, unit: Option<&'static str>| {
        if value.is_finite()
            && !fields.iter().any(|field| field.local_key == local_key)
            && !derived
                .iter()
                .any(|field: &ParsedNumericField| field.local_key == local_key)
        {
            derived.push(ParsedNumericField {
                local_key: local_key.to_string(),
                value,
                unit,
                timestamp_us: None,
            });
        }
    };

    match message_name {
        "vehicle_attitude" => {
            if let (Some(w), Some(x), Some(y), Some(z)) =
                (value("q.1"), value("q.2"), value("q.3"), value("q.4"))
            {
                let (roll, pitch, yaw) = quaternion_to_euler_degrees(w, x, y, z);
                push("roll_deg", roll, Some("deg"));
                push("pitch_deg", pitch, Some("deg"));
                push("yaw_deg", yaw, Some("deg"));
            }
        }
        "vehicle_attitude_setpoint" => {
            if let (Some(w), Some(x), Some(y), Some(z)) = (
                value("q_d.1"),
                value("q_d.2"),
                value("q_d.3"),
                value("q_d.4"),
            ) {
                let (roll, pitch, yaw) = quaternion_to_euler_degrees(w, x, y, z);
                push("roll_setpoint_deg", roll, Some("deg"));
                push("pitch_setpoint_deg", pitch, Some("deg"));
                push("yaw_setpoint_deg", yaw, Some("deg"));
            } else {
                for (source, target) in [
                    ("roll_body", "roll_setpoint_deg"),
                    ("pitch_body", "pitch_setpoint_deg"),
                    ("yaw_body", "yaw_setpoint_deg"),
                    ("roll_d", "roll_setpoint_deg"),
                    ("pitch_d", "pitch_setpoint_deg"),
                    ("yaw_d", "yaw_setpoint_deg"),
                ] {
                    if let Some(radians) = value(source) {
                        push(target, radians.to_degrees(), Some("deg"));
                    }
                }
            }
        }
        "vehicle_angular_velocity" => {
            for (source, target) in [
                ("xyz.1", "roll_rate_deg_s"),
                ("xyz.2", "pitch_rate_deg_s"),
                ("xyz.3", "yaw_rate_deg_s"),
            ] {
                if let Some(radians_per_second) = value(source) {
                    push(target, radians_per_second.to_degrees(), Some("deg/s"));
                }
            }
        }
        "vehicle_rates_setpoint" => {
            for (source, target) in [
                ("roll", "roll_rate_setpoint_deg_s"),
                ("pitch", "pitch_rate_setpoint_deg_s"),
                ("yaw", "yaw_rate_setpoint_deg_s"),
            ] {
                if let Some(radians_per_second) = value(source) {
                    push(target, radians_per_second.to_degrees(), Some("deg/s"));
                }
            }
        }
        "vehicle_local_position" => {
            if let Some(z) = value("z") {
                push("altitude_m", -z, Some("m"));
            }
        }
        "vehicle_local_position_setpoint" => {
            if let Some(z) = value("z") {
                push("altitude_setpoint_m", -z, Some("m"));
            }
        }
        _ => {}
    }

    fields.extend(derived);
}

fn quaternion_to_euler_degrees(w: f64, x: f64, y: f64, z: f64) -> (f64, f64, f64) {
    let roll = (2.0 * (w * x + y * z)).atan2(1.0 - 2.0 * (x * x + y * y));
    let pitch = (2.0 * (w * y - z * x)).clamp(-1.0, 1.0).asin();
    let yaw = (2.0 * (w * z + x * y)).atan2(1.0 - 2.0 * (y * y + z * z));
    (roll.to_degrees(), pitch.to_degrees(), yaw.to_degrees())
}
