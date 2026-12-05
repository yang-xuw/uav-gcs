//! Shared record decoding for load-time summaries and history inspection.
use super::schema::UlgValueDecoder;
use super::*;
use crate::protocol::message_history::RecordLayout;
use crate::session::types::{SessionMessageQueryRequest, SessionMessageQueryResponse};

pub(super) struct UlgDecodeContext {
    file_offset: u64,
    pub(super) formats: Arc<HashMap<String, UlgFormatDef>>,
    pub(super) subscriptions: Arc<HashMap<u16, UlgSubscription>>,
}

pub(super) struct UlgDecodedRecord {
    pub message: DecodedMessage,
    pub numbers: Vec<ParsedNumericField>,
    pub timestamp_us: u64,
}

pub(super) fn decode_data_message(
    formats: &HashMap<String, UlgFormatDef>,
    subscription: &UlgSubscription,
    data: &[u8],
    start_timestamp_us: u64,
) -> Result<UlgDecodedRecord, String> {
    let format = formats
        .get(&subscription.message_name)
        .ok_or("Unknown ULG message format")?;
    let mut numbers = Vec::new();
    let mut visiting = HashSet::new();
    let mut context = FormatParseContext {
        data,
        visiting: &mut visiting,
        fields: &mut numbers,
    };
    let consumed =
        UlgValueDecoder { formats }.parse_format_values(format, 0, "", &mut context, true)?;
    if consumed > data.len() {
        return Err("Truncated ULG data record".into());
    }
    let timestamp_us = numbers
        .iter()
        .find_map(|field| field.timestamp_us)
        .unwrap_or(start_timestamp_us);
    append_flight_overview_fields(&subscription.message_name, &mut numbers);
    let key = message_key(&subscription.message_name, subscription.multi_id);
    let message = DecodedMessage {
        session_id: String::new(),
        peer_id: None,
        peer_addr: None,
        message_key: key.clone(),
        message_name: key.clone(),
        timestamp_ms: timestamp_us / 1000,
        fields: numbers
            .iter()
            .map(|field| DecodedField::Number {
                key: format!("{key}.{}", field.local_key),
                value: field.value,
                unit: field.unit.map(str::to_string),
            })
            .collect(),
        meta: Some(
            serde_json::json!({ "timestampUs": timestamp_us.to_string(), "instance": subscription.multi_id }),
        ),
    };
    Ok(UlgDecodedRecord {
        message,
        numbers,
        timestamp_us,
    })
}

/// Indexes a record, keeping the formats and subscriptions that decode it.
pub(super) fn note_message_history(
    history: &mut MessageHistoryIndex,
    contexts: &mut Vec<UlgDecodeContext>,
    formats: &Arc<HashMap<String, UlgFormatDef>>,
    subscriptions: &Arc<HashMap<u16, UlgSubscription>>,
    key: &str,
    timestamp_us: u64,
    file_offset: u64,
) {
    let same_context = contexts.last().is_some_and(|context| {
        Arc::ptr_eq(&context.formats, formats) && Arc::ptr_eq(&context.subscriptions, subscriptions)
    });
    if !same_context {
        contexts.push(UlgDecodeContext {
            file_offset,
            formats: formats.clone(),
            subscriptions: subscriptions.clone(),
        });
    }
    history.push(key, timestamp_us, file_offset);
}

impl UlgAdapter {
    pub(super) fn history_context_memory_bytes(&self) -> usize {
        let mut seen_formats = HashSet::new();
        let mut seen_subscriptions = HashSet::new();
        let mut bytes = self.history_contexts.capacity() * std::mem::size_of::<UlgDecodeContext>();
        for (formats, subscriptions) in std::iter::once((&self.formats, &self.subscriptions)).chain(
            self.history_contexts
                .iter()
                .map(|context| (&context.formats, &context.subscriptions)),
        ) {
            if seen_formats.insert(Arc::as_ptr(formats)) {
                bytes += formats
                    .iter()
                    .map(|(name, format)| {
                        128 + name.capacity()
                            + format
                                .fields
                                .iter()
                                .map(|field| {
                                    128 + field.name.capacity() + field.type_name.capacity()
                                })
                                .sum::<usize>()
                    })
                    .sum::<usize>();
            }
            if seen_subscriptions.insert(Arc::as_ptr(subscriptions)) {
                bytes += subscriptions
                    .values()
                    .map(|subscription| 128 + subscription.message_name.capacity())
                    .sum::<usize>();
            }
        }
        bytes
    }

    pub(super) fn query_history_message(
        &self,
        request: &SessionMessageQueryRequest,
    ) -> Result<SessionMessageQueryResponse, String> {
        let selection = self.history.select(request)?;
        let context_index = self
            .history_contexts
            .partition_point(|context| context.file_offset <= selection.location.file_offset);
        let context = context_index
            .checked_sub(1)
            .and_then(|index| self.history_contexts.get(index))
            .ok_or("ULG decoding context is unavailable")?;
        let record = self.history.read_record(
            selection.location,
            RecordLayout {
                header_size: MESSAGE_HEADER_SIZE,
                length_offset: 0,
                trailer_size: 0,
            },
        )?;
        if record[2] != b'D' || record.len() < MESSAGE_HEADER_SIZE + 2 {
            return Err("Invalid indexed ULG record".into());
        }
        let id = u16::from_le_bytes([record[3], record[4]]);
        let subscription = context
            .subscriptions
            .get(&id)
            .ok_or("Unknown indexed ULG subscription")?;
        let decoded = decode_data_message(
            &context.formats,
            subscription,
            &record[5..],
            self.start_timestamp_us,
        )?;
        selection.response(request, decoded.message)
    }
}
