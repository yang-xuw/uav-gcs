use crate::session::types::{
    ActuatorCapabilities, ActuatorCapabilitiesReport, MavlinkParameterDefinitionsEvent,
};
use serde_json::Value;
use std::collections::HashSet;

pub(super) fn parse(raw: &Value) -> ActuatorCapabilitiesReport {
    if raw.is_null() {
        return unavailable(
            "missing",
            "The device did not report actuator output capabilities.",
        );
    }
    let Some(version) = raw.get("format_version").and_then(Value::as_u64) else {
        return unavailable(
            "invalid",
            "Actuator capabilities have no valid format version.",
        );
    };
    if version != 1 {
        return unavailable(
            "unsupported",
            &format!("Actuator capabilities format {version} is not supported."),
        );
    }
    match validate(raw) {
        Ok(value) => ActuatorCapabilitiesReport {
            state: "ready".into(),
            value: Some(value),
            message: None,
        },
        Err(message) => unavailable(
            "invalid",
            &format!("Invalid actuator capabilities: {message}"),
        ),
    }
}

fn unavailable(state: &str, message: &str) -> ActuatorCapabilitiesReport {
    ActuatorCapabilitiesReport {
        state: state.into(),
        value: None,
        message: Some(message.into()),
    }
}

fn validate(raw: &Value) -> Result<ActuatorCapabilities, String> {
    let value: ActuatorCapabilities =
        serde_json::from_value(raw.clone()).map_err(|error| error.to_string())?;
    if value.ports.len() > 4096 || value.groups.len() > 4096 {
        return Err("too many ports or groups".into());
    }
    let groups: HashSet<_> = value.groups.iter().map(|group| group.id).collect();
    if groups.len() != value.groups.len() {
        return Err("duplicate group ID".into());
    }
    let mut ports = HashSet::new();
    for port in &value.ports {
        if port.id == 0 || !ports.insert(port.id) {
            return Err("port IDs must be unique and nonzero".into());
        }
        if !groups.contains(&port.group) {
            return Err(format!("port {} references an unknown group", port.id));
        }
        if port.name.trim().is_empty() || port.name.len() > 1024 {
            return Err("invalid port name".into());
        }
        if port.protocols.is_empty()
            || port.protocols.len() > 32
            || port
                .protocols
                .iter()
                .any(|protocol| protocol.is_empty() || protocol.len() > 128)
        {
            return Err("invalid port protocols".into());
        }
        // Unknown protocols are retained; clients offer only protocols they understand.
    }
    Ok(value)
}

pub(super) fn event(
    target: (u8, u8),
    hash: Option<String>,
    report: ActuatorCapabilitiesReport,
) -> MavlinkParameterDefinitionsEvent {
    MavlinkParameterDefinitionsEvent {
        session_id: String::new(),
        peer_id: None,
        peer_addr: None,
        system_id: target.0,
        component_id: target.1,
        metadata_hash: hash,
        actuator_capabilities: report,
        timestamp_ms: super::now_millis(),
    }
}

pub(in crate::protocol::mavlink) fn missing(target: (u8, u8)) -> MavlinkParameterDefinitionsEvent {
    event(target, None, parse(&Value::Null))
}

pub(super) fn retained_bytes(report: &ActuatorCapabilitiesReport) -> usize {
    report.state.capacity()
        + report.message.as_ref().map_or(0, String::capacity)
        + report.value.as_ref().map_or(0, |value| {
            value.ports.capacity()
                * std::mem::size_of::<crate::session::types::ActuatorPortCapability>()
                + value.groups.capacity()
                    * std::mem::size_of::<crate::session::types::ActuatorGroupCapability>()
                + value
                    .ports
                    .iter()
                    .map(|port| {
                        port.name.capacity()
                            + port.protocols.capacity() * std::mem::size_of::<String>()
                            + port.protocols.iter().map(String::capacity).sum::<usize>()
                    })
                    .sum::<usize>()
        })
}
