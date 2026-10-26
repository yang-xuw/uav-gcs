import type { DecodedMessage, MavlinkParameterValue } from '@src/models/session';
import type { ParameterDefinitions } from '@src/models/parameters';

export function radioParameters(sessionId = 'radio'): MavlinkParameterValue[] {
  const channel = (name: string, value: number, optional = false): Partial<MavlinkParameterValue> => ({ name, value, metadata: { min: optional ? 0 : 1, max: 16 } });
  const records: Partial<MavlinkParameterValue>[] = [
    channel('rc.roll', 1), channel('rc.pitch', 2), channel('rc.throttle', 3), channel('rc.yaw', 4), channel('rc.mode', 5), channel('rc.arm', 6),
    channel('rc.actuation', 7, true), channel('rc.kill', 11, true), channel('rc.tilt.roll', 8, true), channel('rc.tilt.pitch', 9, true), channel('rc.tilt.reuse', 10, true),
    { name: 'rc.mode_map', value: [1, 1, 1, 2, 2, 3], elementCount: 6, valueSize: 24, metadata: { min: [0, 0, 0, 0, 0, 0], max: [5, 5, 5, 5, 5, 5], values: ['Rate', 'Attitude', 'Altitude', 'Position', 'Onboard', 'Offboard'].map((label, value) => ({ value, label })) } },
    { name: 'rc.deadband', value: .05, paramType: 'HAMMER_PARAM_TYPE_6', metadata: { min: 0, max: .3 } },
    { name: 'rc.port', value: 1, metadata: { min: 0, max: 5 } },
    { name: 'rc.timeout_ms', value: 100, metadata: { min: 20, max: 1000 } },
    { name: 'control.attitude.tilt_rate', value: [.5, .5], paramType: 'HAMMER_PARAM_TYPE_6', elementCount: 2, valueSize: 8, metadata: { min: [0, 0], max: [6, 6] } },
    channel('rc.tilt.reset', 0, true),
  ];
  return records.map((record, index) => ({ sessionId, systemId: 2, componentId: 1, protocol: 'hammer', parameterId: 0x2100 + index * 3,
    paramIndex: index, paramCount: records.length, paramType: 'HAMMER_PARAM_TYPE_3', elementCount: 1, valueSize: 4, timestampMs: Date.now(), ...record }) as MavlinkParameterValue);
}
export function radioDefinitions(sessionId = 'radio'): ParameterDefinitions {
  return { sessionId, systemId: 2, componentId: 1, metadataHash: 'radio-schema-1', timestampMs: Date.now(), actuatorCapabilities: { state: 'missing', value: null, message: null } };
}
export function radioHeartbeat(sessionId = 'radio', armed = false): DecodedMessage {
  return { sessionId, messageName: 'HEARTBEAT', messageKey: 'HEARTBEAT/2/1', timestampMs: Date.now(),
    fields: [{ kind: 'string', key: 'autopilot', value: 'MAV_AUTOPILOT_GENERIC' }, { kind: 'number', key: 'base_mode', value: armed ? 128 : 0 }],
    meta: { systemId: 2, componentId: 1, messageId: 0, packetSequence: 1 } };
}
export function radioChannels(sessionId = 'radio', values = [1500, 1500, 988, 1500, 1500, 988, 2012, 1500, 1500, 988, 988, 1500, 1500, 1500, 1500, 1500]): DecodedMessage {
  return { sessionId, messageName: 'RC_CHANNELS', messageKey: 'RC_CHANNELS/2/1', timestampMs: Date.now(),
    fields: [{ kind: 'number', key: 'chancount', value: values.length }, ...values.map((value, index) => ({ kind: 'number' as const, key: `chan${index + 1}_raw`, value }))],
    meta: { systemId: 2, componentId: 1, messageId: 65, packetSequence: 2 } };
}
