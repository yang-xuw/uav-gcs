import { describe, expect, it } from 'vitest';
import { parameterGroups, parameterGroupParts, parameterTypeLabel } from '@src/components/session/mavlink/common/parameters/parameterModel';
import { parseParameterDraft } from '@src/services/mavlink/parameters/valueDraft';
import type { MavlinkParameterValue } from '@src/models/session';

const parameter = (patch: Partial<MavlinkParameterValue> = {}): MavlinkParameterValue => ({
  sessionId: 's', systemId: 1, componentId: 1, timestampMs: 1, name: 'control.rate.roll.kp',
  value: [0, 0, 1], protocol: 'hammer', parameterId: 42, paramType: 'HAMMER_PARAM_TYPE_6',
  elementCount: 3, valueSize: 12, paramCount: 10, paramIndex: 0, ...patch,
});
describe('shared parameter model', () => {
  it('builds parent directories from names and preserves PX4 metadata groups', () => {
    const params = [parameter(), parameter({ name: 'control.rate.roll.ki' }), parameter({ name: 'control.rate.pitch.kp' }), parameter({ name: 'system.name' })];
    const groups = parameterGroups(params, () => ({}));
    expect(groups[0].label).toBe('control');
    expect(groups[0].count).toBe(3);
    expect(groups[0].children[0].children[0]).toMatchObject({ path: 'control/rate/roll', count: 2 });
    expect(parameterGroupParts(parameter({ protocol: undefined, name: 'MPC_XY_VEL_MAX' }), { group: 'Position Control' })).toEqual(['Position Control']);
    expect(parameterGroupParts(parameter({ protocol: undefined, name: 'MPC_CUSTOM' }), {})).toEqual(['Uncategorized']);
    expect(parameterTypeLabel(parameter())).toBe('float32[3]');
  });
  it('keeps 64-bit integers exact, including integer arrays', () => {
    const param = parameter({ paramType: 'HAMMER_PARAM_TYPE_5', elementCount: 1, valueSize: 8 });
    expect(parseParameterDraft(param, {}, '18446744073709551615')).toBe('18446744073709551615');
    expect(() => parseParameterDraft(param, {}, '18446744073709551616')).toThrow('out of range');
    expect(parseParameterDraft({ ...param, elementCount: 2 }, {}, '["0","18446744073709551615"]')).toEqual(['0', '18446744073709551615']);
    expect(() => parseParameterDraft({ ...param, elementCount: 2 }, {}, '[0,18446744073709551615]')).toThrow('decimal strings');
  });
  it('validates array shape, element bounds, finite numbers and vector norms', () => {
    expect(parseParameterDraft(parameter(), { normLimits: [1, 1] }, '[0, 0, 1]')).toEqual([0, 0, 1]);
    expect(() => parseParameterDraft(parameter(), {}, '[0, 1]')).toThrow('3 elements');
    expect(() => parseParameterDraft(parameter(), { min: [0, 0, 0] }, '[-1, 0, 0]')).toThrow('Minimum');
    expect(() => parseParameterDraft(parameter(), { max: [1, 1, 1] }, '[2, 0, 0]')).toThrow('Maximum');
    expect(() => parseParameterDraft(parameter(), { normLimits: [1, 1] }, '[0, 0, 0]')).toThrow('norm');
    expect(() => parseParameterDraft(parameter({ elementCount: 1 }), {}, 'NaN')).toThrow('finite');
  });
  it('checks UTF-8 byte capacity and keeps empty strings and false values valid', () => {
    const param = parameter({ paramType: 'HAMMER_PARAM_TYPE_8', elementCount: 7, valueSize: 7 });
    expect(parseParameterDraft(param, {}, '中文')).toBe('中文');
    expect(() => parseParameterDraft({ ...param, valueSize: 6 }, {}, '中文')).toThrow('NUL');
    expect(parseParameterDraft(param, {}, '')).toBe('');
    expect(parseParameterDraft(parameter({ paramType: 'HAMMER_PARAM_TYPE_1', elementCount: 1 }), {}, 'false')).toBe(false);
  });
  it('handles optional norm bounds from bulk metadata without treating null as zero', () => {
    expect(parseParameterDraft(parameter(), { normLimits: [0.5, null] }, '[0, 0, 2]')).toEqual([0, 0, 2]);
    expect(parseParameterDraft(parameter(), { normLimits: [null, 2] }, '[0, 0, 1]')).toEqual([0, 0, 1]);
    expect(() => parseParameterDraft(parameter(), { normLimits: [0.5, null] }, '[0, 0, 0]')).toThrow('at least');
    expect(() => parseParameterDraft(parameter(), { normLimits: [null, 2] }, '[0, 0, 3]')).toThrow('at most');
  });
  it('supports PX4 scalar ranges and rejects fractional integer writes', () => {
    const param = parameter({ protocol: undefined, name: 'SYS_AUTOSTART', paramType: 'MAV_PARAM_TYPE_INT32', elementCount: undefined });
    expect(parseParameterDraft(param, { min: 0, max: 2000 }, '1001')).toBe(1001);
    expect(() => parseParameterDraft(param, {}, '1.25')).toThrow('integer');
  });
});
