import type uPlot from 'uplot';
import type { ChannelSampleMap } from '../../../data/ChannelSampleBuffer';
import type { PlotChartConfig, PlotFieldOption, TimelineMode } from '../../../models/plot';
import type { readPlotTheme } from './theme';

export interface PlotInput {
  sessionId: string;
  config: PlotChartConfig;
  fields: PlotFieldOption[];
  sampleMap: ChannelSampleMap;
  maxDataPoints: number;
  sessionStartedAtMs: number;
  timelineMode: TimelineMode;
  indexedSource: boolean;
  clearEpoch: number;
}

export interface PlotRuntime {
  input: PlotInput;
  plot: uPlot | null;
  data: uPlot.AlignedData | null;
  theme: ReturnType<typeof readPlotTheme>;
  wrapper: HTMLDivElement;
  host: HTMLDivElement;
}

export const isIndexed = (input: PlotInput) => input.indexedSource && !input.config.xAxisChannelKey;
export const isFaceted = (input: PlotInput) => Boolean(input.config.xAxisChannelKey) || isIndexed(input);
export const fieldKeys = (input: PlotInput) => input.fields.map(field => field.channelKey);
