//! HLG topic decoding shared by streaming telemetry and single-record queries.
use super::*;
use crate::protocol::message_history::RecordLayout;
use crate::session::types::{SessionMessageQueryRequest, SessionMessageQueryResponse};

pub(super) struct DecodedTopic {
    pub timestamp_us: u64,
    pub message: DecodedMessage,
    pub numbers: Vec<(String, f64, Option<String>)>,
}

pub(super) fn decode_topic(
    schema: &ValidSchema,
    id: u16,
    payload: &[u8],
    start_boot_us: u64,
) -> Result<Option<DecodedTopic>, String> {
    let Some(definition) = schema.records.get(&id) else {
        return Ok(None);
    };
    if payload.len() != schema.payload_sizes[&id] {
        return Err(format!(
            "HLG topic {} has the wrong payload length",
            definition.topic
        ));
    }
    let key = format!("hlg.{}", definition.topic);
    let mut fields = Vec::new();
    let mut numbers = Vec::new();
    let mut offset = 0;
    let mut timestamp_us = start_boot_us;
    decode_type(
        &definition.type_name,
        &schema.types,
        payload,
        &mut offset,
        &key,
        true,
        &mut timestamp_us,
        &mut fields,
        &mut numbers,
    )?;
    if offset != payload.len() {
        return Err(format!(
            "HLG topic {} did not consume its payload",
            definition.topic
        ));
    }
    Ok(Some(DecodedTopic {
        timestamp_us,
        message: DecodedMessage {
            session_id: String::new(),
            peer_id: None,
            peer_addr: None,
            message_key: key.clone(),
            message_name: key,
            timestamp_ms: timestamp_us / 1000,
            fields,
            meta: Some(
                serde_json::json!({ "recordId": id, "timestampUs": timestamp_us.to_string() }),
            ),
        },
        numbers,
    }))
}

impl HlgAdapter {
    pub(super) fn query_history_message(
        &self,
        request: &SessionMessageQueryRequest,
    ) -> Result<SessionMessageQueryResponse, String> {
        let selection = self.history.select(request)?;
        let record = self.history.read_record(
            selection.location,
            RecordLayout {
                header_size: 4,
                length_offset: 2,
                trailer_size: 4,
            },
        )?;
        let length = le_u16(&record[2..4]) as usize;
        if length > MAX_PAYLOAD_SIZE
            || crc32(&record[..4 + length]) != le_u32(&record[4 + length..])
        {
            return Err("Invalid indexed HLG record CRC or length".into());
        }
        let id = le_u16(&record[..2]);
        let payload = &record[4..4 + length];
        let message = match id {
            0 => {
                let mut output = ProtocolOutput::new();
                self.parse_loss(payload, &mut output)?;
                output
                    .decoded_messages
                    .pop()
                    .ok_or("Invalid HLG loss record")?
            }
            65_533 => decode_parameter(payload, selection.location.timestamp_us)?,
            _ => {
                decode_topic(
                    self.schema.as_ref().ok_or("HLG schema is unavailable")?,
                    id,
                    payload,
                    self.start_boot_us,
                )?
                .ok_or("Unknown indexed HLG topic")?
                .message
            }
        };
        selection.response(request, message)
    }
}
