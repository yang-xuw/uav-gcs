//! Parameter commands, value encoding and vehicle identity.
use super::*;
mod client;
pub(super) use client::ParameterState;

impl MavlinkAdapter {
    pub(super) fn handle_param_set(
        &mut self,
        payload: Option<&serde_json::Value>,
    ) -> Result<Vec<Vec<u8>>, String> {
        let payload = payload.ok_or_else(|| "Missing parameter write payload".to_string())?;
        if self.parameters.busy() {
            return Err("Finish or stop the current parameter request before writing".into());
        }
        if payload.get("protocol").and_then(serde_json::Value::as_str) == Some("hammer") {
            let mut output = ProtocolOutput::new();
            self.parameters.hammer.begin_write(payload, &mut output)?;
            self.parameters.events.extend(output.protocol_events);
            return Ok(output.pending_tx);
        }
        let name = payload
            .get("name")
            .and_then(|value| value.as_str())
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .ok_or_else(|| "Missing parameter name".to_string())?;
        if !name.is_ascii() {
            return Err("MAVLink parameter names must be ASCII".into());
        }
        if name.len() > 16 {
            return Err(format!("MAVLink parameter name is too long: {}", name));
        }

        let value = payload
            .get("value")
            .and_then(|value| value.as_f64())
            .filter(|value| value.is_finite())
            .ok_or_else(|| "Missing or invalid parameter value".to_string())?;
        let param_type = payload
            .get("paramType")
            .and_then(|value| value.as_str())
            .ok_or_else(|| "Missing parameter type".to_string())
            .and_then(parse_param_type)?;
        let target_system = payload_u8(payload, "systemId")?
            .or(self.target_system)
            .ok_or_else(|| "No target system for parameter write".to_string())?;
        let target_component =
            payload_u8(payload, "componentId")?.unwrap_or(self.target_component());
        let param_value = encode_param_value(value, param_type)?;
        if target_system == 0 || target_component == 0 {
            return Err("Parameter writes require a specific nonzero target address".into());
        }

        let msg = MavMessage::PARAM_SET(mavlink::dialects::ardupilotmega::PARAM_SET_DATA {
            target_system,
            target_component,
            param_id: name.into(),
            param_value,
            param_type,
        });
        Ok(vec![serialize_message(&msg)])
    }
    pub(super) fn handle_heartbeat(
        &mut self,
        msg: &mavlink::dialects::ardupilotmega::HEARTBEAT_DATA,
        header: &MavHeader,
    ) -> Option<Vec<u8>> {
        let is_autopilot = msg.autopilot != MavAutopilot::MAV_AUTOPILOT_INVALID;
        if is_autopilot || self.target_system.is_none() {
            self.target_system = Some(header.system_id);
            self.target_component = Some(header.component_id);
            self.target_autopilot = Some(msg.autopilot);
        }

        let target = (header.system_id, header.component_id);
        self.parameters.heartbeats.insert(
            target,
            (
                msg.base_mode.contains(
                    mavlink::dialects::ardupilotmega::MavModeFlag::MAV_MODE_FLAG_SAFETY_ARMED,
                ),
                now_millis(),
            ),
        );
        if msg.autopilot == MavAutopilot::MAV_AUTOPILOT_PX4
            && self.discovered_px4_targets.insert(target)
        {
            return Some(build_autopilot_version_request(target.0, target.1));
        }

        None
    }
    pub(super) fn handle_autopilot_version(
        &self,
        msg: &mavlink::dialects::ardupilotmega::AUTOPILOT_VERSION_DATA,
        header: &MavHeader,
        timestamp_ms: u64,
        output: &mut ProtocolOutput,
    ) {
        let is_known_px4_system = self
            .discovered_px4_targets
            .iter()
            .any(|(system_id, _)| *system_id == header.system_id);
        if !is_known_px4_system {
            return;
        }

        let (major, minor, patch, version_type) = decode_flight_sw_version(msg.flight_sw_version);
        output
            .protocol_events
            .push(ProtocolEvent::MavlinkAutopilotVersion(
                MavlinkAutopilotVersionEvent {
                    session_id: String::new(),
                    peer_id: None,
                    peer_addr: None,
                    system_id: header.system_id,
                    component_id: header.component_id,
                    flight_sw_version: msg.flight_sw_version,
                    major,
                    minor,
                    patch,
                    version_type,
                    vendor_id: msg.vendor_id,
                    product_id: msg.product_id,
                    timestamp_ms,
                },
            ));
    }
    pub(super) fn handle_param_value(
        &mut self,
        msg: &mavlink::dialects::ardupilotmega::PARAM_VALUE_DATA,
        header: &MavHeader,
        timestamp_ms: u64,
        output: &mut ProtocolOutput,
    ) {
        let name = msg.param_id.to_str().unwrap_or("").trim().to_string();
        if name.is_empty() {
            return;
        }
        self.note_standard_parameter(msg, header, output);
        let decoded = decode_param_value(msg.param_value, msg.param_type);
        let read_error = if matches!(
            msg.param_type,
            MavParamType::MAV_PARAM_TYPE_UINT64
                | MavParamType::MAV_PARAM_TYPE_INT64
                | MavParamType::MAV_PARAM_TYPE_REAL64
        ) {
            Some("This type cannot be represented completely by PARAM_VALUE".into())
        } else if !decoded.is_finite() {
            Some("Device returned a non-finite value".into())
        } else {
            None
        };

        output.protocol_events.push(ProtocolEvent::MavlinkParameter(
            MavlinkParameterValueEvent {
                session_id: String::new(),
                peer_id: None,
                peer_addr: None,
                name,
                value: if read_error.is_none() {
                    serde_json::json!(decoded)
                } else {
                    serde_json::Value::Null
                },
                param_type: format!("{:?}", msg.param_type),
                param_index: msg.param_index,
                param_count: msg.param_count,
                timestamp_ms,
                system_id: header.system_id,
                component_id: header.component_id,
                protocol: None,
                parameter_id: None,
                element_count: None,
                value_size: None,
                metadata: None,
                read_error,
            },
        ));
    }
}

pub(super) fn payload_u8(payload: &serde_json::Value, key: &str) -> Result<Option<u8>, String> {
    let Some(value) = payload.get(key) else {
        return Ok(None);
    };
    let raw = value
        .as_u64()
        .ok_or_else(|| format!("Invalid {}: expected integer", key))?;
    if raw > u8::MAX as u64 {
        return Err(format!("Invalid {}: {}", key, raw));
    }
    Ok(Some(raw as u8))
}

pub(super) fn parse_param_type(value: &str) -> Result<MavParamType, String> {
    let normalized = value.trim();
    match normalized {
        "MAV_PARAM_TYPE_UINT8" | "UINT8" => Ok(MavParamType::MAV_PARAM_TYPE_UINT8),
        "MAV_PARAM_TYPE_INT8" | "INT8" => Ok(MavParamType::MAV_PARAM_TYPE_INT8),
        "MAV_PARAM_TYPE_UINT16" | "UINT16" => Ok(MavParamType::MAV_PARAM_TYPE_UINT16),
        "MAV_PARAM_TYPE_INT16" | "INT16" => Ok(MavParamType::MAV_PARAM_TYPE_INT16),
        "MAV_PARAM_TYPE_UINT32" | "UINT32" => Ok(MavParamType::MAV_PARAM_TYPE_UINT32),
        "MAV_PARAM_TYPE_INT32" | "INT32" => Ok(MavParamType::MAV_PARAM_TYPE_INT32),
        "MAV_PARAM_TYPE_UINT64" | "UINT64" => Ok(MavParamType::MAV_PARAM_TYPE_UINT64),
        "MAV_PARAM_TYPE_INT64" | "INT64" => Ok(MavParamType::MAV_PARAM_TYPE_INT64),
        "MAV_PARAM_TYPE_REAL32" | "REAL32" => Ok(MavParamType::MAV_PARAM_TYPE_REAL32),
        "MAV_PARAM_TYPE_REAL64" | "REAL64" => Ok(MavParamType::MAV_PARAM_TYPE_REAL64),
        _ => Err(format!("Unsupported MAVLink parameter type: {}", value)),
    }
}

pub(super) fn decode_param_value(encoded: f32, param_type: MavParamType) -> f64 {
    let bytes = encoded.to_le_bytes();
    match param_type {
        MavParamType::MAV_PARAM_TYPE_UINT8 => bytes[0] as f64,
        MavParamType::MAV_PARAM_TYPE_INT8 => i8::from_le_bytes([bytes[0]]) as f64,
        MavParamType::MAV_PARAM_TYPE_UINT16 => u16::from_le_bytes([bytes[0], bytes[1]]) as f64,
        MavParamType::MAV_PARAM_TYPE_INT16 => i16::from_le_bytes([bytes[0], bytes[1]]) as f64,
        MavParamType::MAV_PARAM_TYPE_UINT32 => {
            u32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]) as f64
        }
        MavParamType::MAV_PARAM_TYPE_INT32 => {
            i32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]) as f64
        }
        MavParamType::MAV_PARAM_TYPE_REAL32 => encoded as f64,
        MavParamType::MAV_PARAM_TYPE_UINT64
        | MavParamType::MAV_PARAM_TYPE_INT64
        | MavParamType::MAV_PARAM_TYPE_REAL64 => encoded as f64,
    }
}

pub(super) fn encode_param_value(value: f64, param_type: MavParamType) -> Result<f32, String> {
    match param_type {
        MavParamType::MAV_PARAM_TYPE_UINT8 => encode_integer_param(value, 0.0, u8::MAX as f64)
            .map(|value| f32::from_le_bytes([value as u8, 0, 0, 0])),
        MavParamType::MAV_PARAM_TYPE_INT8 => {
            encode_integer_param(value, i8::MIN as f64, i8::MAX as f64).map(|value| {
                let bytes = (value as i8).to_le_bytes();
                f32::from_le_bytes([bytes[0], 0, 0, 0])
            })
        }
        MavParamType::MAV_PARAM_TYPE_UINT16 => encode_integer_param(value, 0.0, u16::MAX as f64)
            .map(|value| {
                let bytes = (value as u16).to_le_bytes();
                f32::from_le_bytes([bytes[0], bytes[1], 0, 0])
            }),
        MavParamType::MAV_PARAM_TYPE_INT16 => {
            encode_integer_param(value, i16::MIN as f64, i16::MAX as f64).map(|value| {
                let bytes = (value as i16).to_le_bytes();
                f32::from_le_bytes([bytes[0], bytes[1], 0, 0])
            })
        }
        MavParamType::MAV_PARAM_TYPE_UINT32 => encode_integer_param(value, 0.0, u32::MAX as f64)
            .map(|value| f32::from_le_bytes((value as u32).to_le_bytes())),
        MavParamType::MAV_PARAM_TYPE_INT32 => {
            encode_integer_param(value, i32::MIN as f64, i32::MAX as f64)
                .map(|value| f32::from_le_bytes((value as i32).to_le_bytes()))
        }
        MavParamType::MAV_PARAM_TYPE_REAL32 => {
            if value < f32::MIN as f64 || value > f32::MAX as f64 {
                Err(format!(
                    "Parameter value is outside REAL32 range: {}",
                    value
                ))
            } else {
                Ok(value as f32)
            }
        }
        MavParamType::MAV_PARAM_TYPE_UINT64
        | MavParamType::MAV_PARAM_TYPE_INT64
        | MavParamType::MAV_PARAM_TYPE_REAL64 => Err(format!(
            "MAVLink parameter type {:?} cannot be encoded into PARAM_SET",
            param_type
        )),
    }
}

pub(super) fn encode_integer_param(value: f64, min: f64, max: f64) -> Result<f64, String> {
    if (value - value.round()).abs() > 1e-9 {
        return Err(format!(
            "Integer parameter requires an integer value: {}",
            value
        ));
    }
    if value < min || value > max {
        return Err(format!(
            "Integer parameter value {} is outside range {}..{}",
            value, min, max
        ));
    }
    Ok(value.round())
}

pub(super) fn decode_flight_sw_version(encoded: u32) -> (u8, u8, u8, u8) {
    (
        ((encoded >> 24) & 0xff) as u8,
        ((encoded >> 16) & 0xff) as u8,
        ((encoded >> 8) & 0xff) as u8,
        (encoded & 0xff) as u8,
    )
}
