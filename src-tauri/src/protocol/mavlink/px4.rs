use super::*;

pub(super) mod shell;

impl MavlinkAdapter {
    pub(super) fn is_px4_target(&self, target: (u8, u8)) -> bool {
        self.discovered_px4_targets.contains(&target)
            || self.target_autopilot == Some(MavAutopilot::MAV_AUTOPILOT_PX4)
                && self.target_system == Some(target.0)
    }

    pub(super) fn note_px4_heartbeat(
        &mut self,
        autopilot: MavAutopilot,
        target: (u8, u8),
    ) -> Option<Vec<u8>> {
        if autopilot == MavAutopilot::MAV_AUTOPILOT_PX4
            && self.discovered_px4_targets.insert(target)
        {
            Some(build_autopilot_version_request(target.0, target.1))
        } else {
            None
        }
    }

    pub(in crate::protocol::mavlink) fn handle_autopilot_version(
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
}

fn decode_flight_sw_version(encoded: u32) -> (u8, u8, u8, u8) {
    (
        ((encoded >> 24) & 0xff) as u8,
        ((encoded >> 16) & 0xff) as u8,
        ((encoded >> 8) & 0xff) as u8,
        (encoded & 0xff) as u8,
    )
}
