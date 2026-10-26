//! Publish decoded standard and product messages through one channel contract.
use super::*;

impl MavlinkAdapter {
    // Keep enum/bitmask names in Messages, while preserving their numeric wire
    // values in the shared sample cache for historical target validity checks.
    pub(super) fn publish_target_metadata(
        &mut self,
        header: &MavHeader,
        message: &MavMessage,
        timestamp_ms: u64,
        output: &mut ProtocolOutput,
    ) {
        let fields = match message {
            MavMessage::ATTITUDE_TARGET(data) => {
                vec![("type_mask", f64::from(data.type_mask.bits()))]
            }
            MavMessage::POSITION_TARGET_LOCAL_NED(data) => vec![
                ("type_mask", f64::from(data.type_mask.bits())),
                ("coordinate_frame", data.coordinate_frame as u8 as f64),
            ],
            _ => return,
        };
        for (key, value) in fields {
            self.publish_numeric_field(
                header,
                message.message_name(),
                timestamp_ms,
                &DecodedField::Number {
                    key: key.into(),
                    value,
                    unit: None,
                },
                output,
                false,
            );
        }
    }

    pub(super) fn publish_telemetry(
        &mut self,
        header: &MavHeader,
        message_id: u32,
        name: &str,
        timestamp_ms: u64,
        fields: Vec<DecodedField>,
        output: &mut ProtocolOutput,
        scoped: bool,
    ) {
        for field in &fields {
            self.publish_numeric_field(header, name, timestamp_ms, field, output, scoped);
        }
        output.decoded_messages.push(DecodedMessage {
            session_id: String::new(),
            peer_id: None,
            peer_addr: None,
            message_key: format!("{name}/{}/{}", header.system_id, header.component_id),
            message_name: name.into(),
            timestamp_ms,
            fields,
            meta: Some(
                serde_json::json!({ "messageId": message_id, "systemId": header.system_id,
                "componentId": header.component_id, "packetSequence": header.sequence }),
            ),
        });
    }

    pub(super) fn publish_numeric_field(
        &mut self,
        header: &MavHeader,
        name: &str,
        timestamp_ms: u64,
        field: &DecodedField,
        output: &mut ProtocolOutput,
        scoped: bool,
    ) {
        let DecodedField::Number { key, value, unit } = field else {
            return;
        };
        let address = if scoped {
            format!("/{}/{}", header.system_id, header.component_id)
        } else {
            String::new()
        };
        let channel_key = format!("mavlink.{}{address}.{}", name.to_uppercase(), key);
        output.channel_samples.push(ChannelSample {
            session_id: String::new(),
            peer_id: None,
            peer_addr: None,
            timestamp_ms: timestamp_ms as f64,
            channel_key: channel_key.clone(),
            value: *value,
        });
        if self.known_channels.insert(channel_key.clone()) {
            output.new_channels.push(ChannelDescriptor {
                session_id: String::new(),
                peer_id: None,
                peer_addr: None,
                channel_key,
                display_name: format!("{name}{address}.{key}"),
                unit: unit.clone(),
                source_message_name: Some(name.into()),
                source_field_key: Some(key.clone()),
                tags: scoped.then(|| {
                    vec![format!(
                        "mavlink-source:{}/{}",
                        header.system_id, header.component_id
                    )]
                }),
            });
        }
    }
}
