//! Compact record locations shared by finite log parsers. Fields stay in the source file.
use std::collections::HashMap;
use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::PathBuf;
use std::time::SystemTime;

use crate::session::types::{
    DecodedMessage, SessionMessageQueryRequest, SessionMessageQueryResponse,
};

#[derive(Clone, Copy, Debug)]
pub(super) struct RecordLocation {
    pub timestamp_us: u64,
    pub file_offset: u64,
}

#[derive(Default)]
struct TopicRecords {
    locations: Vec<RecordLocation>,
    needs_sort: bool,
}

impl TopicRecords {
    fn push(&mut self, location: RecordLocation) {
        self.needs_sort |= self
            .locations
            .last()
            .is_some_and(|last| last.timestamp_us > location.timestamp_us);
        self.locations.push(location);
    }
}

struct SourceFile {
    path: PathBuf,
    length: Option<u64>,
    modified: Option<SystemTime>,
}

#[derive(Default)]
pub(super) struct MessageHistoryIndex {
    source: Option<SourceFile>,
    topics: HashMap<String, TopicRecords>,
    ready: bool,
}

pub(super) struct RecordLayout {
    pub header_size: usize,
    pub length_offset: usize,
    pub trailer_size: usize,
}

pub(super) struct MessageSelection {
    pub location: RecordLocation,
    index: usize,
    count: usize,
    first_timestamp_us: u64,
    last_timestamp_us: u64,
}

impl MessageSelection {
    pub fn response(
        self,
        request: &SessionMessageQueryRequest,
        mut message: DecodedMessage,
    ) -> Result<SessionMessageQueryResponse, String> {
        if message.message_key != request.message_key {
            return Err(
                "The source record no longer matches the message index. Reopen the log.".into(),
            );
        }
        message.session_id = request.session_id.clone();
        Ok(SessionMessageQueryResponse {
            message,
            record_index: self.index as u64,
            record_count: self.count as u64,
            timestamp_us: self.location.timestamp_us,
            first_timestamp_us: self.first_timestamp_us,
            last_timestamp_us: self.last_timestamp_us,
        })
    }
}

impl MessageHistoryIndex {
    pub fn set_source(&mut self, path: PathBuf) {
        let metadata = std::fs::metadata(&path).ok();
        self.source = Some(SourceFile {
            path,
            length: metadata.as_ref().map(|value| value.len()),
            modified: metadata.and_then(|value| value.modified().ok()),
        });
    }

    pub fn push(&mut self, key: &str, timestamp_us: u64, file_offset: u64) {
        self.ready = false;
        let location = RecordLocation {
            timestamp_us,
            file_offset,
        };
        // Called for every record: copy the key only for a new topic.
        if let Some(topic) = self.topics.get_mut(key) {
            topic.push(location);
            return;
        }
        let mut topic = TopicRecords::default();
        topic.push(location);
        self.topics.insert(key.to_owned(), topic);
    }

    pub fn finalize(&mut self) {
        for topic in self.topics.values_mut() {
            if topic.needs_sort {
                topic
                    .locations
                    .sort_unstable_by_key(|record| (record.timestamp_us, record.file_offset));
                topic.needs_sort = false;
            }
        }
        self.ready = true;
    }

    pub fn count(&self, key: &str) -> usize {
        self.topics
            .get(key)
            .map_or(0, |topic| topic.locations.len())
    }

    pub fn memory_bytes(&self) -> usize {
        self.topics
            .iter()
            .map(|(key, topic)| {
                128 + key.capacity()
                    + topic.locations.capacity() * std::mem::size_of::<RecordLocation>()
            })
            .sum()
    }

    pub fn select(&self, request: &SessionMessageQueryRequest) -> Result<MessageSelection, String> {
        if !self.ready {
            return Err("Message history is still loading".into());
        }
        if request.record_index.is_some() && request.timestamp_us.is_some() {
            return Err("Choose either a record index or a timestamp".into());
        }
        let records = &self
            .topics
            .get(&request.message_key)
            .ok_or("No history for this message")?
            .locations;
        let index = if let Some(index) = request.record_index {
            usize::try_from(index).map_err(|_| "Record index is out of range")?
        } else if let Some(timestamp) = request.timestamp_us {
            // The displayed frame is the latest one at or before the requested time.
            records
                .partition_point(|record| record.timestamp_us <= timestamp)
                .saturating_sub(1)
        } else {
            0
        };
        let location = *records.get(index).ok_or("Record index is out of range")?;
        Ok(MessageSelection {
            location,
            index,
            count: records.len(),
            first_timestamp_us: records[0].timestamp_us,
            last_timestamp_us: records[records.len() - 1].timestamp_us,
        })
    }

    pub fn read_record(
        &self,
        location: RecordLocation,
        layout: RecordLayout,
    ) -> Result<Vec<u8>, String> {
        let source = self
            .source
            .as_ref()
            .ok_or("Source log is unavailable. Reopen the original log file.")?;
        let mut file =
            File::open(&source.path).map_err(|error| format!("Cannot read source log: {error}"))?;
        let metadata = file
            .metadata()
            .map_err(|error| format!("Cannot inspect source log: {error}"))?;
        if source.length.is_some_and(|length| length != metadata.len())
            || source
                .modified
                .is_some_and(|modified| Some(modified) != metadata.modified().ok())
        {
            return Err(
                "Source log changed since it was opened. Reopen the log to rebuild its index."
                    .into(),
            );
        }
        file.seek(SeekFrom::Start(location.file_offset))
            .map_err(|error| error.to_string())?;
        let mut record = vec![0; layout.header_size];
        file.read_exact(&mut record)
            .map_err(|error| format!("Cannot read message header: {error}"))?;
        let length = u16::from_le_bytes([
            record[layout.length_offset],
            record[layout.length_offset + 1],
        ]) as usize;
        record.resize(layout.header_size + length + layout.trailer_size, 0);
        file.read_exact(&mut record[layout.header_size..])
            .map_err(|error| format!("Cannot read message payload: {error}"))?;
        Ok(record)
    }
}

#[cfg(test)]
#[path = "../../../test/rust/protocol/message_history.rs"]
mod tests;
