//! Multi-resolution Min/Max summaries for indexed time plots.
use crate::session::types::SessionPlotPoint;

const HLOG_PLOT_BASE_BUCKET_SAMPLES: usize = 64;
const HLOG_PLOT_LEVEL_FANOUT: usize = 4;

#[derive(Debug, Clone, Copy)]
pub(super) struct HlogIndexedPoint {
    pub(super) timestamp_us: u64,
    pub(super) value: f64,
}

#[derive(Debug, Clone, Copy)]
struct HlogPlotSummary {
    start_time_us: u64,
    end_time_us: u64,
    sample_count: u64,
    min: HlogIndexedPoint,
    max: HlogIndexedPoint,
}

impl HlogPlotSummary {
    fn from_points(points: &[HlogIndexedPoint]) -> Self {
        debug_assert!(!points.is_empty());
        let mut min = points[0];
        let mut max = points[0];
        for point in &points[1..] {
            if point.value < min.value {
                min = *point;
            }
            if point.value > max.value {
                max = *point;
            }
        }
        Self {
            start_time_us: points[0].timestamp_us,
            end_time_us: points[points.len() - 1].timestamp_us,
            sample_count: points.len() as u64,
            min,
            max,
        }
    }

    fn merge(summaries: &[Self]) -> Self {
        debug_assert!(!summaries.is_empty());
        let mut min = summaries[0].min;
        let mut max = summaries[0].max;
        let mut sample_count = 0u64;
        for summary in summaries {
            sample_count = sample_count.saturating_add(summary.sample_count);
            if summary.min.value < min.value {
                min = summary.min;
            }
            if summary.max.value > max.value {
                max = summary.max;
            }
        }
        Self {
            start_time_us: summaries[0].start_time_us,
            end_time_us: summaries[summaries.len() - 1].end_time_us,
            sample_count,
            min,
            max,
        }
    }
}

#[derive(Debug, Default)]
pub(super) struct HlogPlotSeriesIndex {
    pub(super) total_sample_count: u64,
    pub(super) first_time_us: Option<u64>,
    pub(super) last_time_us: Option<u64>,
    pending_base_points: Vec<HlogIndexedPoint>,
    levels: Vec<Vec<HlogPlotSummary>>,
    base_prefix_counts: Vec<u64>,
    finalized: bool,
}

impl HlogPlotSeriesIndex {
    pub(super) fn memory_bytes(&self) -> usize {
        self.pending_base_points.capacity() * std::mem::size_of::<HlogIndexedPoint>()
            + self.base_prefix_counts.capacity() * 8
            + self
                .levels
                .iter()
                .map(|level| level.capacity() * std::mem::size_of::<HlogPlotSummary>())
                .sum::<usize>()
    }
    pub(super) fn push(&mut self, point: HlogIndexedPoint) {
        if !point.value.is_finite() {
            return;
        }
        self.total_sample_count = self.total_sample_count.saturating_add(1);
        self.first_time_us.get_or_insert(point.timestamp_us);
        self.last_time_us = Some(point.timestamp_us);
        self.pending_base_points.push(point);
        if self.pending_base_points.len() >= HLOG_PLOT_BASE_BUCKET_SAMPLES {
            self.flush_base_bucket();
        }
    }

    fn flush_base_bucket(&mut self) {
        if self.pending_base_points.is_empty() {
            return;
        }
        let summary = HlogPlotSummary::from_points(&self.pending_base_points);
        if self.levels.is_empty() {
            self.levels.push(Vec::new());
        }
        self.levels[0].push(summary);
        self.pending_base_points.clear();
    }

    pub(super) fn finalize(&mut self) {
        if self.finalized {
            return;
        }
        self.flush_base_bucket();
        if self.levels.is_empty() {
            self.finalized = true;
            return;
        }

        loop {
            let previous = self.levels.last().expect("plot level should exist");
            if previous.len() <= 1 {
                break;
            }
            let next = previous
                .chunks(HLOG_PLOT_LEVEL_FANOUT)
                .map(HlogPlotSummary::merge)
                .collect::<Vec<_>>();
            self.levels.push(next);
        }

        self.base_prefix_counts = Vec::with_capacity(self.levels[0].len() + 1);
        self.base_prefix_counts.push(0);
        let mut total = 0u64;
        for summary in &self.levels[0] {
            total = total.saturating_add(summary.sample_count);
            self.base_prefix_counts.push(total);
        }
        self.finalized = true;
    }

    fn overlap_bounds(
        summaries: &[HlogPlotSummary],
        start_time_us: u64,
        end_time_us: u64,
    ) -> (usize, usize) {
        let mut low = 0usize;
        let mut high = summaries.len();
        while low < high {
            let mid = (low + high) / 2;
            if summaries[mid].end_time_us < start_time_us {
                low = mid + 1;
            } else {
                high = mid;
            }
        }
        let start = low;

        low = start;
        high = summaries.len();
        while low < high {
            let mid = (low + high) / 2;
            if summaries[mid].start_time_us <= end_time_us {
                low = mid + 1;
            } else {
                high = mid;
            }
        }
        (start, low)
    }

    pub(super) fn estimated_visible_count(&self, start_time_us: u64, end_time_us: u64) -> u64 {
        let Some(base) = self.levels.first() else {
            return 0;
        };
        let (start, end) = Self::overlap_bounds(base, start_time_us, end_time_us);
        self.base_prefix_counts
            .get(end)
            .copied()
            .unwrap_or(self.total_sample_count)
            .saturating_sub(
                self.base_prefix_counts
                    .get(start)
                    .copied()
                    .unwrap_or_default(),
            )
    }

    pub(super) fn summarized_points(
        &self,
        start_time_us: u64,
        end_time_us: u64,
        target_points: usize,
    ) -> Vec<SessionPlotPoint> {
        let Some(_) = self.levels.first() else {
            return Vec::new();
        };

        let mut selected_level = self.levels.len() - 1;
        for (level_index, summaries) in self.levels.iter().enumerate() {
            let (start, end) = Self::overlap_bounds(summaries, start_time_us, end_time_us);
            if end.saturating_sub(start).saturating_mul(2) <= target_points {
                selected_level = level_index;
                break;
            }
        }

        let summaries = &self.levels[selected_level];
        let (start, end) = Self::overlap_bounds(summaries, start_time_us, end_time_us);
        let mut points = Vec::with_capacity(end.saturating_sub(start).saturating_mul(2));
        for summary in &summaries[start..end] {
            let (first, second) = if summary.min.timestamp_us <= summary.max.timestamp_us {
                (summary.min, summary.max)
            } else {
                (summary.max, summary.min)
            };
            points.push(SessionPlotPoint {
                timestamp_us: first.timestamp_us,
                value: first.value,
            });
            if second.timestamp_us != first.timestamp_us || second.value != first.value {
                points.push(SessionPlotPoint {
                    timestamp_us: second.timestamp_us,
                    value: second.value,
                });
            }
        }
        points
    }
}
