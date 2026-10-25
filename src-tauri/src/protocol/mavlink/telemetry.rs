//! Publish decoded standard and product messages through one channel contract.
use super::*;

impl MavlinkAdapter {
    pub(super) fn publish_telemetry(
        &mut self,
        header: &MavHeader,
        message_id: u32,
        name: &str,
        timestamp_ms: u64,
        fields: Vec<DecodedField>,
        output: &mut ProtocolOutput,
    ) {
        for field in &fields {
            let DecodedField::Number { key, value, unit } = field else {
                continue;
            };
            let channel_key = format!("mavlink.{}.{}", name.to_uppercase(), key);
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
                    display_name: format!("{name}.{key}"),
                    unit: unit.clone(),
                    source_message_name: Some(name.into()),
                    source_field_key: Some(key.clone()),
                    tags: None,
                });
            }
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
}
