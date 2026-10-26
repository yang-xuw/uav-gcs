import { expect, it } from 'vitest';
import { channelOptions, nominalModeBin, normalizeRadioChannel, radioEnumOptions, radioSnapshot, setModeBins, supportsThreePositions, validateRadio } from '@src/services/mavlink/hammer/radio/configuration';
import { configurationValue } from '@src/services/mavlink/hammer/parameters/numericConfiguration';
import { radioMessage, radioTelemetry } from '@src/services/mavlink/common/radioTelemetry';
import { radioChannels, radioParameters } from '../../../../fixtures/radio';

it('binds device-assigned IDs by name without substituting defaults or the legacy array', () => {
  const records = radioParameters().map(record => ({ ...record, parameterId: record.parameterId! + 400 }));
  const roll = records.find(record => record.name === 'rc.roll')!; roll.value = 12;
  const snapshot = radioSnapshot(records, 'schema');
  expect(snapshot.bindings.roll.param?.parameterId).toBe(roll.parameterId);
  expect(configurationValue(snapshot, snapshot.values, 'roll')).toBe(12);
  records.splice(records.indexOf(roll), 1);
  records.push({ ...roll, name: 'control.rc_map.rc_channels', value: [1, 2, 3, 4, 5, 6, 7], elementCount: 7, valueSize: 28 });
  const missing = radioSnapshot(records);
  expect(missing.bindings.roll.error).toContain('Not supported');
  expect(configurationValue(missing, missing.values, 'roll')).toBeUndefined();
  expect(missing.values[roll.parameterId!]).toBeUndefined();
});
it('isolates missing, unreadable and incompatible settings instead of blocking other settings', () => {
  const records = radioParameters(); records[0].paramType = 'HAMMER_PARAM_TYPE_6'; records[1].readError = 'NO_SUCH_ID';
  records.find(record => record.name === 'rc.mode_map')!.elementCount = 3;
  const snapshot = radioSnapshot(records);
  expect(snapshot.bindings.roll.error).toContain('Incompatible');
  expect(snapshot.bindings.pitch.error).toContain('Read failed');
  expect(snapshot.bindings.modeMap.error).toContain('Incompatible');
  expect(validateRadio(snapshot, { [snapshot.bindings.yaw.param!.parameterId!]: 12 })).toEqual([]);
});
it('uses per-parameter channel bounds, permits shared channels and distinguishes disabled from CH1', () => {
  const records = radioParameters(); records[0].metadata = { min: 2, max: 8 };
  const snapshot = radioSnapshot(records);
  expect(channelOptions(snapshot, 'roll')).toEqual([2, 3, 4, 5, 6, 7, 8]);
  expect(channelOptions(snapshot, 'kill')[0]).toBe(0);
  expect(channelOptions(snapshot, 'pitch')[0]).toBe(1);
  expect(validateRadio(snapshot, { [records[0].parameterId!]: 2, [records[1].parameterId!]: 2 })).toEqual([]);
  expect(validateRadio(snapshot, { [records[0].parameterId!]: 0 })).toHaveLength(1);
});
it('uses firmware enum labels and intersects element bounds for a three-position edit', () => {
  const param = radioParameters().find(record => record.name === 'rc.mode_map')!;
  param.metadata = { min: [0, 0, 1, 0, 0, 0], max: [7, 7, 7, 7, 7, 7], values: [{ value: 0, label: 'Rate' }, { value: 7, label: 'Firmware mode' }] };
  expect(radioEnumOptions(param, [0, 1, 2])).toEqual([{ value: 7, label: 'Firmware mode' }]);
  expect(setModeBins([0, 1, 2, 3, 4, 5], [0, 1, 2], 7)).toEqual([7, 7, 7, 3, 4, 5]);
  expect(supportsThreePositions([1, 1, 1, 2, 2, 3])).toBe(true);
  expect(supportsThreePositions([0, 1, 2, 3, 4, 5])).toBe(false);
});
it('binds the optional tilt reset channel by name and validates its device-specific limits', () => {
  const records = radioParameters();
  const reset = records.find(record => record.name === 'rc.tilt.reset')!;
  reset.parameterId = 0x7abc;
  reset.value = 7;
  reset.metadata = { defaultValue: 0, min: 0, max: 12 };
  const snapshot = radioSnapshot(records);
  expect(snapshot.bindings.tiltReset.param?.parameterId).toBe(0x7abc);
  expect(configurationValue(snapshot, snapshot.values, 'tiltReset')).toBe(7);
  expect(channelOptions(snapshot, 'tiltReset')).toEqual(Array.from({ length: 13 }, (_, index) => index));
  expect(validateRadio(snapshot, { [reset.parameterId]: 0 })).toEqual([]);
  expect(validateRadio(snapshot, { [reset.parameterId]: 10 })).toEqual([]);
  for (const value of [-1, 1.5, 13]) expect(validateRadio(snapshot, { [reset.parameterId]: value })).toHaveLength(1);
});
it('keeps other radio settings available when tilt reset is missing or has an incompatible definition', () => {
  const records = radioParameters();
  const reset = records.find(record => record.name === 'rc.tilt.reset')!;
  for (const patch of [
    { paramType: 'HAMMER_PARAM_TYPE_1', valueSize: 1, value: false },
    { elementCount: 2, valueSize: 8, value: [0, 0] },
  ]) {
    const snapshot = radioSnapshot(records.map(record => record === reset ? { ...record, ...patch } : record));
    expect(snapshot.bindings.tiltReset.error).toContain('Incompatible');
    expect(configurationValue(snapshot, snapshot.values, 'tiltReset')).toBeUndefined();
    expect(validateRadio(snapshot, { [records[0].parameterId!]: 2 })).toEqual([]);
  }
  const missing = radioSnapshot(records.filter(record => record !== reset));
  expect(missing.bindings.tiltReset.error).toContain('Not supported');
  expect(missing.values[reset.parameterId!]).toBeUndefined();
});
it('rejects incomplete numeric drafts, malformed arrays, read-only fields and per-element range violations', () => {
  const records = radioParameters(), rate = records.find(record => record.name === 'control.attitude.tilt_rate')!, timeout = records.find(record => record.name === 'rc.timeout_ms')!;
  timeout.metadata!.readOnly = true;
  const snapshot = radioSnapshot(records);
  for (const value of [['', .5], [7, .5], [.5], [Infinity, .5]]) expect(validateRadio(snapshot, { [rate.parameterId!]: value })).toHaveLength(1);
  expect(validateRadio(snapshot, { [timeout.parameterId!]: 200 })).toHaveLength(1);
});
it('previews the documented six nominal bins without applying yaw sign or switch hysteresis as flight state', () => {
  expect([988, 1500, 2012].map(normalizeRadioChannel).map(nominalModeBin)).toEqual([0, 3, 5]);
  expect(normalizeRadioChannel(1756)).toBe(.5);
  expect(normalizeRadioChannel(3000)).toBe(1);
});
it('scopes raw telemetry by exact device and peer and excludes missing, unused and stale channel values', () => {
  const message = radioChannels('radio', [1500, 65535, 0, 1756]);
  const anotherPeer = { ...message, peerId: 'remote', timestampMs: message.timestampMs + 1 };
  const groups = { local: { lastMessage: message }, other: { lastMessage: anotherPeer } };
  const target = { systemId: 2, componentId: 1 };
  expect(radioMessage(groups, target)).toBe(message);
  expect(radioMessage(groups, { ...target, componentId: 2 })).toBeUndefined();
  expect(radioMessage(groups, { ...target, peerId: 'remote' })).toBe(anotherPeer);
  const input = radioTelemetry(message, true, message.timestampMs);
  expect(input.channels.slice(0, 5)).toEqual([1500, null, null, 1756, null]);
  expect(radioTelemetry(message, true, message.timestampMs + 1001).channels.every(value => value === null)).toBe(true);
  expect(radioTelemetry(message, false, message.timestampMs).status).toBe('Disconnected');
  expect(radioTelemetry(undefined, true, message.timestampMs).status).toContain('Waiting');
});
