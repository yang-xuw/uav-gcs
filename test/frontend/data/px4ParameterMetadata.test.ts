import { describe, expect, it } from 'vitest';
import {
  selectPx4ParameterMetadataPackAutomatically,
  type Px4ParameterMetadataPack,
} from '@src/data/px4ParameterMetadata';

function pack(
  id: string,
  version: string,
  parameterNames: string[],
): Px4ParameterMetadataPack {
  return {
    id,
    label: id,
    version,
    params: Object.fromEntries(
      parameterNames.map((name) => [
        name,
        { name, group: 'Test', summary: name },
      ]),
    ),
  };
}

describe('PX4 parameter metadata auto-selection', () => {
  const packs = [
    pack('px4-1.14', '1.14', ['OLD_ONLY', 'COMMON']),
    pack('px4-1.15', '1.15', ['COMMON']),
    pack('px4-main', 'main-v1.16.2-fallback', ['NEW_ONLY', 'COMMON']),
  ];

  it('prefers an exact firmware major/minor match over parameter-name coverage', () => {
    const selection = selectPx4ParameterMetadataPackAutomatically(
      ['NEW_ONLY', 'COMMON'],
      { major: 1, minor: 15, patch: 4 },
      packs,
    );

    expect(selection.pack.id).toBe('px4-1.15');
    expect(selection.matched).toBe(1);
    expect(selection.reason).toBe('firmware-version');
  });

  it('falls back to parameter-name matching when the firmware version is not bundled', () => {
    const selection = selectPx4ParameterMetadataPackAutomatically(
      ['NEW_ONLY', 'COMMON'],
      { major: 1, minor: 17, patch: 0 },
      packs,
    );

    expect(selection.pack.id).toBe('px4-main');
    expect(selection.matched).toBe(2);
    expect(selection.reason).toBe('parameter-match');
  });

  it('uses parameter-name matching while firmware discovery is unavailable', () => {
    const selection = selectPx4ParameterMetadataPackAutomatically(
      ['OLD_ONLY'],
      null,
      packs,
    );

    expect(selection.pack.id).toBe('px4-1.14');
    expect(selection.reason).toBe('parameter-match');
  });
});
