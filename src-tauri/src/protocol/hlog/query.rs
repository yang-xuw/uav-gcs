//! Disk-backed viewport queries and sparse file offsets.
use super::schema::decode_record;
use super::{
    HlogAdapter, HlogFileIndexEntry, FILE_HEADER_SIZE, HLOG_FILE_INDEX_STRIDE,
    MAX_EXACT_PLOT_POINTS_PER_SERIES, MAX_PLOT_QUERY_CHANNELS, MAX_PLOT_QUERY_POINTS,
    MIN_PLOT_QUERY_POINTS, RECORD_HEADER_SIZE,
};
use crate::session::types::{
    SessionPlotPoint, SessionPlotQueryRequest, SessionPlotQueryResponse, SessionPlotSeries,
};
use std::collections::{HashMap, HashSet};
use std::fs::File;
use std::io::{BufReader, ErrorKind, Read, Seek, SeekFrom};

impl HlogAdapter {
    pub(super) fn note_file_record(&mut self, timestamp_us: u64, file_offset: u64) {
        if self
            .last_file_timestamp_us
            .is_some_and(|previous| timestamp_us < previous)
        {
            self.file_timestamps_monotonic = false;
        }
        self.last_file_timestamp_us = Some(timestamp_us);
        if self.file_data_record_count % HLOG_FILE_INDEX_STRIDE == 0 {
            self.file_index.push(HlogFileIndexEntry {
                timestamp_us,
                file_offset,
            });
        }
        self.file_data_record_count = self.file_data_record_count.saturating_add(1);
    }

    pub(super) fn finalize_plot_index(&mut self) {
        if self.plot_index_ready {
            return;
        }
        for series in self.plot_series.values_mut() {
            series.finalize();
        }
        self.plot_index_ready = true;
    }

    fn file_offset_for_time(&self, start_time_us: u64) -> u64 {
        if !self.file_timestamps_monotonic || self.file_index.is_empty() {
            return FILE_HEADER_SIZE as u64;
        }

        let mut low = 0usize;
        let mut high = self.file_index.len();
        while low < high {
            let mid = (low + high) / 2;
            if self.file_index[mid].timestamp_us <= start_time_us {
                low = mid + 1;
            } else {
                high = mid;
            }
        }
        if low == 0 {
            FILE_HEADER_SIZE as u64
        } else {
            self.file_index[low - 1].file_offset
        }
    }

    fn read_exact_plot_points(
        &self,
        channel_keys: &HashSet<String>,
        start_time_us: u64,
        end_time_us: u64,
    ) -> Result<HashMap<String, Vec<SessionPlotPoint>>, String> {
        let source_path = self
            .source_path
            .as_ref()
            .ok_or_else(|| "HLOG source path is unavailable for an exact plot query".to_string())?;
        let schema = self
            .schema
            .as_ref()
            .ok_or_else(|| "HLOG schema is unavailable for an exact plot query".to_string())?;
        let selected_record_ids = schema
            .records
            .iter()
            .filter_map(|(record_id, definition)| {
                let prefix = format!("hlog.{}.", definition.name);
                channel_keys
                    .iter()
                    .any(|channel_key| channel_key.starts_with(&prefix))
                    .then_some(*record_id)
            })
            .collect::<HashSet<_>>();

        let file = File::open(source_path).map_err(|error| {
            format!(
                "Failed to reopen HLOG source {}: {error}",
                source_path.display()
            )
        })?;
        let mut reader = BufReader::new(file);
        reader
            .seek(SeekFrom::Start(self.file_offset_for_time(start_time_us)))
            .map_err(|error| format!("Failed to seek HLOG source: {error}"))?;

        let mut output = channel_keys
            .iter()
            .map(|channel_key| (channel_key.clone(), Vec::new()))
            .collect::<HashMap<_, _>>();
        let mut header = [0u8; RECORD_HEADER_SIZE];

        loop {
            match reader.read_exact(&mut header) {
                Ok(()) => {}
                Err(error) if error.kind() == ErrorKind::UnexpectedEof => break,
                Err(error) => return Err(format!("Failed to read HLOG record header: {error}")),
            }

            let record_id = u16::from_le_bytes([header[0], header[1]]);
            let payload_length = u16::from_le_bytes([header[2], header[3]]) as usize;
            let timestamp_us = u64::from_le_bytes([
                header[8], header[9], header[10], header[11], header[12], header[13], header[14],
                header[15],
            ]);

            if self.file_timestamps_monotonic && timestamp_us > end_time_us {
                break;
            }

            if !selected_record_ids.contains(&record_id)
                || timestamp_us < start_time_us
                || timestamp_us > end_time_us
            {
                reader
                    .seek(SeekFrom::Current(payload_length as i64))
                    .map_err(|error| format!("Failed to skip HLOG record payload: {error}"))?;
                continue;
            }

            let mut payload = vec![0u8; payload_length];
            reader
                .read_exact(&mut payload)
                .map_err(|error| format!("Failed to read HLOG record payload: {error}"))?;
            let Some(definition) = schema.records.get(&record_id) else {
                continue;
            };
            let Ok(decoded) = decode_record(definition, &payload) else {
                continue;
            };
            let message_key = format!("hlog.{}", decoded.name);
            for (local_key, value) in decoded.values {
                if !value.is_finite() {
                    continue;
                }
                let channel_key = format!("{message_key}.{local_key}");
                if let Some(points) = output.get_mut(&channel_key) {
                    points.push(SessionPlotPoint {
                        timestamp_us,
                        value,
                    });
                }
            }
        }

        Ok(output)
    }

    pub(super) fn query_indexed_plot_data(
        &self,
        request: &SessionPlotQueryRequest,
    ) -> Result<SessionPlotQueryResponse, String> {
        if !self.plot_index_ready {
            return Err("HLOG plot index is not ready".into());
        }
        if !self.file_timestamps_monotonic {
            return Err(
                "Indexed plotting requires monotonically increasing HLOG timestamps".into(),
            );
        }
        if request.channel_keys.is_empty() {
            return Err("Plot query must contain at least one channel".into());
        }
        if request.channel_keys.len() > MAX_PLOT_QUERY_CHANNELS {
            return Err(format!(
                "Plot query contains {} channels; maximum is {}",
                request.channel_keys.len(),
                MAX_PLOT_QUERY_CHANNELS
            ));
        }
        if request
            .start_time_us
            .zip(request.end_time_us)
            .is_some_and(|(start, end)| start > end)
        {
            return Err("Plot query start time is after end time".into());
        }

        let mut unique_keys = Vec::with_capacity(request.channel_keys.len());
        let mut seen = HashSet::new();
        for channel_key in &request.channel_keys {
            if seen.insert(channel_key.clone()) {
                unique_keys.push(channel_key.clone());
            }
        }
        let missing = unique_keys
            .iter()
            .filter(|channel_key| !self.plot_series.contains_key(*channel_key))
            .cloned()
            .collect::<Vec<_>>();
        if !missing.is_empty() {
            return Err(format!(
                "Unknown HLOG plot channels: {}",
                missing.join(", ")
            ));
        }

        let full_start_time_us = unique_keys
            .iter()
            .filter_map(|channel_key| self.plot_series[channel_key].first_time_us)
            .min()
            .unwrap_or(0);
        let full_end_time_us = unique_keys
            .iter()
            .filter_map(|channel_key| self.plot_series[channel_key].last_time_us)
            .max()
            .unwrap_or(full_start_time_us);
        let requested_start_time_us = request
            .start_time_us
            .unwrap_or(full_start_time_us)
            .max(full_start_time_us);
        let requested_end_time_us = request
            .end_time_us
            .unwrap_or(full_end_time_us)
            .min(full_end_time_us);
        if requested_start_time_us > requested_end_time_us {
            return Err("Plot query range does not overlap the HLOG source".into());
        }

        let target_points = request
            .target_points_per_series
            .clamp(MIN_PLOT_QUERY_POINTS, MAX_PLOT_QUERY_POINTS);
        let exact_keys = unique_keys
            .iter()
            .filter(|channel_key| {
                self.plot_series[*channel_key]
                    .estimated_visible_count(requested_start_time_us, requested_end_time_us)
                    <= target_points.max(MAX_EXACT_PLOT_POINTS_PER_SERIES) as u64
            })
            .cloned()
            .collect::<HashSet<_>>();
        let exact_points = if exact_keys.is_empty() {
            HashMap::new()
        } else {
            self.read_exact_plot_points(
                &exact_keys,
                requested_start_time_us,
                requested_end_time_us,
            )?
        };

        let series = unique_keys
            .into_iter()
            .map(|channel_key| {
                let index = &self.plot_series[&channel_key];
                let estimated_visible =
                    index.estimated_visible_count(requested_start_time_us, requested_end_time_us);
                let exact = exact_keys.contains(&channel_key);
                let points = if exact {
                    exact_points.get(&channel_key).cloned().unwrap_or_default()
                } else {
                    index.summarized_points(
                        requested_start_time_us,
                        requested_end_time_us,
                        target_points,
                    )
                };
                let visible_sample_count = if exact {
                    points.len() as u64
                } else {
                    estimated_visible
                };
                SessionPlotSeries {
                    channel_key,
                    total_sample_count: index.total_sample_count,
                    visible_sample_count,
                    returned_sample_count: points.len(),
                    exact,
                    points,
                }
            })
            .collect();

        Ok(SessionPlotQueryResponse {
            full_start_time_us,
            full_end_time_us,
            requested_start_time_us,
            requested_end_time_us,
            series,
        })
    }
}
