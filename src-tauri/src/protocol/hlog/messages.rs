//! Original HLOG records, decoded with the schema active at their file offset.
use super::*;
use crate::protocol::message_history::RecordLayout;
use crate::session::types::{SessionMessageQueryRequest, SessionMessageQueryResponse};

impl HlogAdapter {
    pub(super) fn history_schema_memory_bytes(&self) -> usize {
        self.history_schemas.capacity() * std::mem::size_of::<(u64, Arc<HlogSchema>)>()
            + self
                .history_schemas
                .iter()
                .map(|(_, schema)| {
                    schema
                        .records
                        .values()
                        .map(|record| {
                            256 + record.name.capacity()
                                + record
                                    .fields
                                    .iter()
                                    .map(|field| 128 + field.name.capacity())
                                    .sum::<usize>()
                        })
                        .sum::<usize>()
                })
                .sum::<usize>()
    }

    pub(super) fn query_history_message(
        &self,
        request: &SessionMessageQueryRequest,
    ) -> Result<SessionMessageQueryResponse, String> {
        let selection = self.history.select(request)?;
        let record = self.history.read_record(
            selection.location,
            RecordLayout {
                header_size: RECORD_HEADER_SIZE,
                length_offset: 2,
                trailer_size: 0,
            },
        )?;
        let id = u16::from_le_bytes([record[0], record[1]]);
        let time_us = u64::from_le_bytes(record[8..16].try_into().unwrap());
        let payload = &record[RECORD_HEADER_SIZE..];
        let (key, fields) = if id == SCHEMA_RECORD_ID {
            let text = std::str::from_utf8(payload)
                .map_err(|error| error.to_string())?
                .trim_end_matches('\0')
                .to_string();
            (
                "hlog.schema".to_string(),
                vec![DecodedField::String {
                    key: "schema".into(),
                    value: text,
                }],
            )
        } else {
            let position = self
                .history_schemas
                .partition_point(|(offset, _)| *offset <= selection.location.file_offset);
            let schema = position
                .checked_sub(1)
                .and_then(|index| self.history_schemas.get(index))
                .ok_or("HLOG schema is unavailable")?;
            let definition = schema
                .1
                .records
                .get(&id)
                .ok_or("Unknown indexed HLOG record")?;
            let decoded = decode_record(definition, payload)?;
            let key = format!("hlog.{}", decoded.name);
            let fields = decoded
                .values
                .into_iter()
                .map(|(name, value)| DecodedField::Number {
                    key: format!("{key}.{name}"),
                    value,
                    unit: None,
                })
                .collect();
            (key, fields)
        };
        selection.response(
            request,
            DecodedMessage {
                session_id: String::new(),
                peer_id: None,
                peer_addr: None,
                message_key: key.clone(),
                message_name: key,
                timestamp_ms: time_us / 1000,
                fields,
                meta: Some(
                    serde_json::json!({ "recordId": id, "timestampUs": time_us.to_string() }),
                ),
            },
        )
    }
}
