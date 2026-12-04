import { describe, expect, it } from 'vitest';
import { createParameterProfile, parseParameterProfile, planProfileRestore } from '@src/services/mavlink/hammer/parameters/profile';
import { hammerParameter } from '../../../../fixtures/parameters';

describe('parameter difference files', () => {
  it('exports all values including defaults and read-only fields without requiring default metadata', () => {
    const params = [
      hammerParameter({ value: .1 }),
      hammerParameter({ name: 'serial', paramType: 'HAMMER_PARAM_TYPE_5', valueSize: 8,
        value: '18446744073709551615', metadata: { readOnly: true } }),
    ];
    const full = createParameterProfile(params, 'schema', 'all');
    expect(full.format).toBe('uav-gcs-parameters');
    expect(parseParameterProfile(JSON.stringify(full)).parameters.map(entry => entry.value)).toEqual([.1, '18446744073709551615']);
    const restore = planProfileRestore(full, params);
    expect(restore.writes).toHaveLength(1);
    expect(restore.unchangedReadOnly).toBe(1);
    expect(restore.issues).toEqual([]);
    expect(() => createParameterProfile([{ ...params[0], value: null }], null, 'all')).toThrow('parameter value');
  });

  it('compares FLOAT32 values at their actual precision without an epsilon', () => {
    const defaults = hammerParameter({ value: Math.fround(0.1), metadata: { defaultValue: 0.1 } });
    const tinyChange = hammerParameter({ parameterId: 43, name: 'tiny', value: Math.fround(0.10000001), metadata: { defaultValue: 0.1 } });
    const negativeZero = hammerParameter({ parameterId: 44, name: 'negative_zero', value: -0, metadata: { defaultValue: 0 } });
    const profile = createParameterProfile([defaults, tinyChange, negativeZero], 'schema');
    expect(profile.parameters.map(entry => entry.name)).toEqual(['tiny', 'negative_zero']);
    const restored = parseParameterProfile(JSON.stringify(profile));
    expect(restored.parameters[0].value).toBe(tinyChange.value);
    expect(restored.parameters[1].value).toBe('-0');
  });

  it('round trips exact integers, strings with delimiters/newlines, bytes and full arrays', () => {
    const text = '中文 "quoted"\n default=\\path';
    const params = [
      hammerParameter({ name: 'wide', paramType: 'HAMMER_PARAM_TYPE_5', valueSize: 16, elementCount: 2,
        value: ['9007199254740993', '18446744073709551615'], metadata: { defaultValue: ['0', '0'] } }),
      hammerParameter({ name: 'text', paramType: 'HAMMER_PARAM_TYPE_8', valueSize: 128, elementCount: 128,
        value: text, metadata: { defaultValue: '' } }),
      hammerParameter({ name: 'bytes', paramType: 'HAMMER_PARAM_TYPE_7', valueSize: 1, elementCount: 1,
        value: [255], metadata: { defaultValue: [0] } }),
      hammerParameter({ name: 'array', valueSize: 12, elementCount: 3, value: [0.123456789, -0, 3], metadata: { defaultValue: [0, 0, 0] } }),
    ];
    const profile = parseParameterProfile(JSON.stringify(createParameterProfile(params, null)));
    expect(profile.parameters.map(entry => entry.value)).toEqual([params[0].value, text, [255], [0.123456789, '-0', 3]]);
    expect(planProfileRestore(profile, params).issues).toEqual([]);
  });

  it('refuses a misleading backup if any default or current value is missing', () => {
    for (const patch of [{ metadata: {} }, { value: null }, { readError: 'snapshot failed' }, { protocol: 'standard' as const }]) {
      expect(() => createParameterProfile([hammerParameter(patch)], null)).toThrow();
    }
    expect(createParameterProfile([hammerParameter({ value: .1 })], null).parameters).toEqual([]);
  });

  it('matches full names on the new device and rebinds IDs, retaining same-value writes for persistence', () => {
    const original = hammerParameter();
    const profile = createParameterProfile([original], 'old-schema');
    const current = { ...original, parameterId: 900, systemId: 55 };
    const unrelated = hammerParameter({ name: 'unrelated', parameterId: 42 });
    const plan = planProfileRestore(profile, [unrelated, current]);
    expect(plan.issues).toEqual([]);
    expect(plan.writes).toEqual([{ parameterId: 900, name: original.name, value: original.value, current: current.value }]);
  });

  it.each([
    { paramType: 'HAMMER_PARAM_TYPE_3' }, { valueSize: 12, elementCount: 3, value: [0, 0, 0] },
    { metadata: { min: .5 } }, { metadata: { max: .01 } }, { readError: 'unreadable' },
    { value: null }, { metadata: { readOnly: true }, value: .1 },
  ])('blocks incompatible target values or definitions: %j', patch => {
    const original = hammerParameter();
    const profile = createParameterProfile([original], null);
    const plan = planProfileRestore(profile, [hammerParameter(patch)]);
    expect(plan.issues).toHaveLength(1);
    expect(plan.writes).toEqual([]);
  });

  it('reports missing/ambiguous names and read-only matches without silently dropping them', () => {
    const original = hammerParameter();
    const profile = createParameterProfile([original], null);
    expect(planProfileRestore(profile, []).issues[0]).toContain('not found');
    expect(planProfileRestore(profile, [original, original]).issues[0]).toContain('ambiguous');
    const readOnly = planProfileRestore(profile, [hammerParameter({ metadata: { readOnly: true } })]);
    expect(readOnly.unchangedReadOnly).toBe(1);
    expect(readOnly.rows[0].write).toBeUndefined();
    expect(readOnly.issues).toEqual([]);
  });

  it('does not allow large read-only snapshot values into SET', () => {
    const param = hammerParameter({ paramType: 'HAMMER_PARAM_TYPE_7', valueSize: 225, elementCount: 225,
      value: Array(225).fill(1), metadata: { defaultValue: Array(225).fill(0) } });
    const profile = createParameterProfile([param], null);
    expect(planProfileRestore(profile, [param]).writes).toEqual([]);
    expect(planProfileRestore(profile, [{ ...param, value: Array(225).fill(0) }]).issues).toHaveLength(1);
  });

  it('validates selected values against current vector and string limits', () => {
    const vector = hammerParameter({ elementCount: 3, valueSize: 12, value: [1, 1, 1], metadata: { defaultValue: [0, 0, 1] } });
    const profile = createParameterProfile([vector], null);
    expect(planProfileRestore(profile, [{ ...vector, metadata: { normLimits: [1, 1] } }]).issues[0]).toContain('Vector norm');
    const shortString = hammerParameter({ paramType: 'HAMMER_PARAM_TYPE_8', elementCount: 4, valueSize: 4, value: '中文', metadata: { defaultValue: '' } });
    expect(() => createParameterProfile([shortString], null)).toThrow('NUL terminator');
  });

  it('rejects malformed, duplicate, unsupported and imprecise file values', () => {
    const valid = createParameterProfile([hammerParameter()], null);
    const invalid = [
      { ...valid, version: 2 }, { ...valid, protocol: 'standard' },
      { ...valid, parameters: [...valid.parameters, ...valid.parameters] },
      ...[null, true, {}, [1], 'garbage'].map(value => ({ ...valid, parameters: [{ ...valid.parameters[0], value }] })),
      { ...valid, parameters: [{ ...valid.parameters[0], type: 'uint64', valueSize: 8, value: Number('18446744073709551615') }] },
      { ...valid, parameters: [{ ...valid.parameters[0], type: 'uint64', valueSize: 8, value: '18446744073709551616' }] },
    ];
    for (const profile of invalid) expect(() => parseParameterProfile(JSON.stringify(profile))).toThrow();
    expect(() => parseParameterProfile('{')).toThrow('JSON');
    expect(() => parseParameterProfile(' '.repeat(4 * 1024 * 1024 + 1))).toThrow('4 MiB');
  });
});
