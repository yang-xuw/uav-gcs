use serde::Serialize;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TelemetryData {
    pub roll: f64,
    pub pitch: f64,
    pub yaw: f64,
    pub alt: f64,
    pub battery: i32,
    pub flight_mode: String,
    pub is_armed: bool,
    pub gps_count: u8,
}

impl Default for TelemetryData {
    fn default() -> Self {
        Self {
            roll: 0.0,
            pitch: 0.0,
            yaw: 0.0,
            alt: 0.0,
            battery: 0,
            flight_mode: "UNKNOWN".into(),
            is_armed: false,
            gps_count: 0,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnStatus {
    pub status: String,
    pub conn_type: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MavlinkMessageEvent {
    pub sequence: u64,
    pub timestamp_ms: u64,
    pub name: String,
    pub message_id: u32,
    pub system_id: u8,
    pub component_id: u8,
    pub packet_sequence: u8,
    pub payload: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MavlinkFieldFrame {
    pub name: String,
    pub timestamp_ms: u64,
    pub values: Vec<(String, f64)>,
}
