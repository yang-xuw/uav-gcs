import type {
  Px4ParameterMetadataPack,
  Px4ParameterMetadataSelection,
} from './px4ParameterMetadataTypes';

export type {
  Px4ParameterBitmask,
  Px4ParameterMetadata,
  Px4ParameterMetadataPack,
  Px4ParameterMetadataSelection,
  Px4ParameterOption,
  Px4ParameterRawValue,
} from './px4ParameterMetadataTypes';

export const PX4_PARAMETER_FALLBACK_GROUP = 'Uncategorized';

const EMPTY_METADATA_PACK: Px4ParameterMetadataPack = {
  id: 'none',
  label: 'No PX4 metadata',
  version: 'none',
  params: {},
};

export const EMPTY_PX4_PARAMETER_METADATA_PACKS: Px4ParameterMetadataPack[] = [
  EMPTY_METADATA_PACK,
];

export interface Px4FirmwareVersion {
  major: number;
  minor: number;
  patch?: number;
}

export interface Px4ParameterMetadataAutoSelection extends Px4ParameterMetadataSelection {
  reason: 'firmware-version' | 'parameter-match';
}

export async function loadPx4ParameterMetadataPacks(): Promise<Px4ParameterMetadataPack[]> {
  const generated = await import('./px4ParameterMetadata.generated');
  const packs = generated.GENERATED_PX4_PARAMETER_METADATA_PACKS;
  return packs.length > 0 ? packs : EMPTY_PX4_PARAMETER_METADATA_PACKS;
}

export function selectPx4ParameterMetadataPack(
  paramNames: string[],
  packs: Px4ParameterMetadataPack[] = EMPTY_PX4_PARAMETER_METADATA_PACKS,
): Px4ParameterMetadataSelection {
  let best = packs[0] ?? EMPTY_METADATA_PACK;
  let bestMatched = -1;
  for (const pack of packs) {
    const matched = countMetadataMatches(pack, paramNames);
    if (matched > bestMatched) {
      best = pack;
      bestMatched = matched;
    }
  }
  return { pack: best, matched: Math.max(0, bestMatched) };
}

export function selectPx4ParameterMetadataPackAutomatically(
  paramNames: string[],
  firmwareVersion: Px4FirmwareVersion | null | undefined,
  packs: Px4ParameterMetadataPack[] = EMPTY_PX4_PARAMETER_METADATA_PACKS,
): Px4ParameterMetadataAutoSelection {
  if (
    firmwareVersion
    && Number.isInteger(firmwareVersion.major)
    && Number.isInteger(firmwareVersion.minor)
    && firmwareVersion.major >= 0
    && firmwareVersion.minor >= 0
  ) {
    const expectedVersion = `${firmwareVersion.major}.${firmwareVersion.minor}`;
    const exactPack = packs.find((pack) => pack.version === expectedVersion);
    if (exactPack) {
      return {
        pack: exactPack,
        matched: countMetadataMatches(exactPack, paramNames),
        reason: 'firmware-version',
      };
    }
  }

  return {
    ...selectPx4ParameterMetadataPack(paramNames, packs),
    reason: 'parameter-match',
  };
}

export function getPx4ParameterMetadataPack(
  id: string,
  packs: Px4ParameterMetadataPack[] = EMPTY_PX4_PARAMETER_METADATA_PACKS,
): Px4ParameterMetadataPack | undefined {
  return packs.find((pack) => pack.id === id);
}

export function countMetadataMatches(
  pack: Px4ParameterMetadataPack,
  paramNames: string[],
): number {
  return paramNames.reduce((count, name) => count + (pack.params[name] ? 1 : 0), 0);
}

export function inferPx4ParameterGroup(paramName: string): string {
  const prefix = paramName.split('_')[0] ?? '';
  switch (prefix) {
    case 'BAT':
    case 'BAT1':
    case 'BAT2':
      return 'Battery';
    case 'CAL':
      return 'Calibration';
    case 'CA':
      return 'Control Allocation';
    case 'CBRK':
      return 'Circuit Breakers';
    case 'COM':
      return 'Commander';
    case 'EKF2':
      return 'Estimator';
    case 'FW':
      return 'Fixed Wing';
    case 'GPS':
    case 'SENS':
      return 'Sensors';
    case 'IMU':
      return 'IMU';
    case 'MAV':
      return 'MAVLink';
    case 'MC':
      return 'Multicopter';
    case 'MIS':
      return 'Mission';
    case 'MPC':
      return 'Multicopter Position Control';
    case 'NAV':
      return 'Navigator';
    case 'PWM':
      return 'PWM Outputs';
    case 'RC':
      return 'RC';
    case 'RTL':
      return 'Return';
    case 'SDLOG':
      return 'Logging';
    case 'SER':
      return 'Serial';
    case 'SYS':
      return 'System';
    case 'UXRCE':
      return 'uXRCE-DDS';
    case 'VT':
      return 'VTOL';
    default:
      return PX4_PARAMETER_FALLBACK_GROUP;
  }
}
