import type uPlot from 'uplot';
import type { ChannelSampleMap } from '../../../data/ChannelSampleBuffer';
import type { PlotChartConfig, PlotFieldOption, TimelineMode } from '../../../models/plot';
import type { readPlotTheme } from './theme';
import type { SessionAnalysis } from '../analysis/SessionAnalysis';

export interface PlotInput {
  sessionId: string;
  config: PlotChartConfig;
  fields: PlotFieldOption[];
  sampleMap: ChannelSampleMap;
  sessionStartedAtMs: number;
  timelineMode: TimelineMode;
  clearEpoch: number;
  analysis?: SessionAnalysis;
  measuring?: boolean;
}

export interface PlotRuntime {
  input: PlotInput;
  plot: uPlot | null;
  data: uPlot.AlignedData | null;
  theme: ReturnType<typeof readPlotTheme>;
  wrapper: HTMLDivElement;
  host: HTMLDivElement;
}

export const isFaceted = (input: PlotInput) => Boolean(input.config.xAxisChannelKey);
export const fieldKeys = (input: PlotInput) => input.fields.map(field => field.channelKey);
