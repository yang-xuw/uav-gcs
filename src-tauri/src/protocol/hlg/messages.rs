//! Original HLG records, decoded for history queries.
use super::*;
use crate::protocol::message_history::RecordLayout;
use crate::session::types::{SessionMessageQueryRequest, SessionMessageQueryResponse};

/// Decodes one topic record; `None` for a record ID the schema does not define.
pub(super) fn decode_topic(
    schema: &ValidSchema,
    id: u16,
    payload: &[u8],
    start_boot_us: u64,
) -> Result<Option<DecodedMessage>, String> {
    let Some(layout) = schema.topic(id) else {
        return Ok(None);
    };
    let mut values = Vec::new();
    let timestamp_us = layout.decode(payload, start_boot_us, &mut values)?;
    Ok(Some(layout.message(timestamp_us, &values)))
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
            _ => decode_topic(
                self.schema.as_ref().ok_or("HLG schema is unavailable")?,
                id,
                payload,
                self.start_boot_us,
            )?
            .ok_or("Unknown indexed HLG topic")?,
        };
        selection.response(request, message)
    }
}
