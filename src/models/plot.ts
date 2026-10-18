import type { SpatialPlotConfig } from './spatialPlot';

export type PlotDimension = '2d' | '3d';
export type DragMode = 'pan' | 'zoom';
export type YMode = 'auto' | 'fixed';
export type TimelineMode = 'runtime-relative' | 'source-relative';

export interface PlotAxisRange {
  min: number;
  max: number;
}

export interface PlotViewState {
  x: PlotAxisRange | null;
  y: PlotAxisRange | null;
  xManuallyAdjusted: boolean;
}

export interface PlotFieldOption {
  channelKey: string;
  fieldKey: string;
  displayName: string;
  unit?: string;
}

export interface PlotMessageOption {
  messageName: string;
  displayName: string;
  fields: PlotFieldOption[];
}

export interface PlotChartConfig {
  id: string;
  dimension?: PlotDimension;
  spatial?: SpatialPlotConfig;
  title?: string;
  selectedMessageName: string;
  selectedChannelKeys: string[];
  seriesLabels?: Record<string, string>;
  xAxisChannelKey: string;
  height: number;
  paused: boolean;
  dragMode: DragMode;
  yMode: YMode;
  fixedYRange: PlotAxisRange | null;
  decimalPlaces: number;
  hiddenChannelKeys: string[];
  viewState: PlotViewState;
}


export type PlotLayoutMode = 'list' | 'grid';

export interface PlotPanelUiState {
  charts: PlotChartConfig[];
  clearEpoch: number;
  layoutMode: PlotLayoutMode;
  columnSplitPercent: number;
  flightOverviewApplied?: boolean;
}

export type PlotPanelUiUpdater = (
  current: PlotPanelUiState,
) => PlotPanelUiState;
