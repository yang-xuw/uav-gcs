
export interface CursorSeriesValue {
  key: string;
  label: string;
  unit?: string;
  value: number | null;
  color: string;
  markerLeft: number;
  markerTop: number;
  labelWidthCh: number;
  valueWidthCh: number;
}

export interface CursorInfo {
  left: number;
  top: number;
  containerWidth: number;
  x: number;
  timeWidthCh: number;
  values: CursorSeriesValue[];
}

export interface TooltipWidths {
  time: number;
  valuesByKey: Map<string, number>;
}

export type FacetedSeriesData = [xValues: number[], yValues: (number | null)[]];
