export type Px4ParameterRawValue = number | string | boolean;

export interface Px4ParameterOption {
  value: number;
  label: string;
}

export interface Px4ParameterBitmask {
  index: number;
  label: string;
}

export interface Px4ParameterMetadata {
  name: string;
  group: string;
  summary: string;
  type?: string;
  category?: string;
  description?: string;
  unit?: string;
  min?: number;
  max?: number;
  increment?: number;
  decimalPlaces?: number;
  defaultValue?: Px4ParameterRawValue;
  values?: Px4ParameterOption[];
  bitmask?: Px4ParameterBitmask[];
  readOnly?: boolean;
  volatile?: boolean;
  rebootRequired?: boolean;
}

export interface Px4ParameterMetadataPack {
  id: string;
  label: string;
  version: string;
  source?: string;
  params: Record<string, Px4ParameterMetadata>;
}

export interface Px4ParameterMetadataSelection {
  pack: Px4ParameterMetadataPack;
  matched: number;
}
