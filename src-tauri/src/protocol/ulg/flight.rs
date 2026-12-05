//! Canonical flight overview channels derived from raw ULog fields.
use super::schema::ParsedNumericField;

/// A derived channel's field name and unit.
#[derive(Debug, Clone, Copy, PartialEq)]
pub(super) struct DerivedChannel {
    pub(super) local_key: &'static str,
    pub(super) unit: &'static str,
}

#[derive(Debug, Clone, Copy)]
enum Source {
    /// One Euler angle, in degrees, of the WXYZ quaternion at these field indices.
    Euler {
        quaternion: [usize; 4],
        axis: usize,
    },
    Degrees(usize),
    Negated(usize),
}

/// One way to compute a derived channel. A channel takes the first finite candidate.
#[derive(Debug, Clone, Copy)]
struct Candidate {
    channel: usize,
    source: Source,
}

/// Flight overview channels of one message type, resolved against its numeric
/// fields once so that each record only evaluates them.
#[derive(Debug, Default)]
pub(super) struct FlightDerivations {
    channels: Vec<DerivedChannel>,
    candidates: Vec<Candidate>,
}

impl FlightDerivations {
    /// `local_keys` are a record's numeric fields in order. A derived channel never
    /// replaces a field of the same name.
    pub(super) fn new(message_name: &str, local_keys: &[&str]) -> Self {
        let field = |key: &str| local_keys.iter().position(|local_key| *local_key == key);
        let quaternion = |prefix: &str| -> Option<[usize; 4]> {
            Some([
                field(&format!("{prefix}.1"))?,
                field(&format!("{prefix}.2"))?,
                field(&format!("{prefix}.3"))?,
                field(&format!("{prefix}.4"))?,
            ])
        };
        let mut derivations = Self::default();
        let mut add = |local_key: &'static str, unit: &'static str, source: Source| {
            if local_keys.contains(&local_key) {
                return;
            }
            let channel = derivations
                .channels
                .iter()
                .position(|channel| channel.local_key == local_key)
                .unwrap_or_else(|| {
                    derivations
                        .channels
                        .push(DerivedChannel { local_key, unit });
                    derivations.channels.len() - 1
                });
            derivations.candidates.push(Candidate { channel, source });
        };
        let euler = |quaternion| [0, 1, 2].map(|axis| Source::Euler { quaternion, axis });

        match message_name {
            "vehicle_attitude" => {
                if let Some(q) = quaternion("q") {
                    let [roll, pitch, yaw] = euler(q);
                    add("roll_deg", "deg", roll);
                    add("pitch_deg", "deg", pitch);
                    add("yaw_deg", "deg", yaw);
                }
            }
            "vehicle_attitude_setpoint" => {
                if let Some(q) = quaternion("q_d") {
                    let [roll, pitch, yaw] = euler(q);
                    add("roll_setpoint_deg", "deg", roll);
                    add("pitch_setpoint_deg", "deg", pitch);
                    add("yaw_setpoint_deg", "deg", yaw);
                } else {
                    for (source, target) in [
                        ("roll_body", "roll_setpoint_deg"),
                        ("pitch_body", "pitch_setpoint_deg"),
                        ("yaw_body", "yaw_setpoint_deg"),
                        ("roll_d", "roll_setpoint_deg"),
                        ("pitch_d", "pitch_setpoint_deg"),
                        ("yaw_d", "yaw_setpoint_deg"),
                    ] {
                        if let Some(index) = field(source) {
                            add(target, "deg", Source::Degrees(index));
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
                    if let Some(index) = field(source) {
                        add(target, "deg/s", Source::Degrees(index));
                    }
                }
            }
            "vehicle_rates_setpoint" => {
                for (source, target) in [
                    ("roll", "roll_rate_setpoint_deg_s"),
                    ("pitch", "pitch_rate_setpoint_deg_s"),
                    ("yaw", "yaw_rate_setpoint_deg_s"),
                ] {
                    if let Some(index) = field(source) {
                        add(target, "deg/s", Source::Degrees(index));
                    }
                }
            }
            "vehicle_local_position" => {
                if let Some(index) = field("z") {
                    add("altitude_m", "m", Source::Negated(index));
                }
            }
            "vehicle_local_position_setpoint" => {
                if let Some(index) = field("z") {
                    add("altitude_setpoint_m", "m", Source::Negated(index));
                }
            }
            _ => {}
        }
        derivations
    }

    pub(super) fn channels(&self) -> &[DerivedChannel] {
        &self.channels
    }

    /// Calls `emit` with a channel index and value for each channel that has a
    /// finite value, in the order of its first finite candidate.
    pub(super) fn evaluate(&self, values: &[f64], mut emit: impl FnMut(usize, f64)) {
        // Each message type derives at most three channels.
        let mut done = 0u32;
        let mut euler = None;
        for candidate in &self.candidates {
            if done & (1 << candidate.channel) != 0 {
                continue;
            }
            let value = match candidate.source {
                Source::Euler { quaternion, axis } => euler.get_or_insert_with(|| {
                    let [w, x, y, z] = quaternion.map(|index| values[index]);
                    quaternion_to_euler_degrees(w, x, y, z)
                })[axis],
                Source::Degrees(index) => values[index].to_degrees(),
                Source::Negated(index) => -values[index],
            };
            if value.is_finite() {
                done |= 1 << candidate.channel;
                emit(candidate.channel, value);
            }
        }
    }
}

pub(super) fn append_flight_overview_fields(
    message_name: &str,
    fields: &mut Vec<ParsedNumericField>,
) {
    let keys = fields
        .iter()
        .map(|field| field.local_key.as_str())
        .collect::<Vec<_>>();
    let derivations = FlightDerivations::new(message_name, &keys);
    let values = fields.iter().map(|field| field.value).collect::<Vec<_>>();
    let channels = derivations.channels();
    let mut derived = Vec::new();
    derivations.evaluate(&values, |channel, value| {
        derived.push(ParsedNumericField {
            local_key: channels[channel].local_key.to_string(),
            value,
            unit: Some(channels[channel].unit),
            timestamp_us: None,
        });
    });
    fields.extend(derived);
}

fn quaternion_to_euler_degrees(w: f64, x: f64, y: f64, z: f64) -> [f64; 3] {
    let roll = (2.0 * (w * x + y * z)).atan2(1.0 - 2.0 * (x * x + y * y));
    let pitch = (2.0 * (w * y - z * x)).clamp(-1.0, 1.0).asin();
    let yaw = (2.0 * (w * z + x * y)).atan2(1.0 - 2.0 * (y * y + z * z));
    [roll.to_degrees(), pitch.to_degrees(), yaw.to_degrees()]
}
