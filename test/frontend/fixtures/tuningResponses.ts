import type { DecodedMessage } from '@src/models/session';
import { tuningTelemetryMessages } from './tuningTelemetry.generated';

export function tuningResponseFrames(timestampMs: number, elapsedSeconds: number, sessionId = 'tuning'): DecodedMessage[] {
  const attitude = (t: number) => [.18 * Math.sin(t * 1.3), .1 * Math.cos(t * .8), .3 * Math.sin(t * .4)];
  const rate = (t: number) => [.234 * Math.cos(t * 1.3), -.08 * Math.sin(t * .8), .12 * Math.cos(t * .4)];
  const position = (t: number) => [1 + Math.sin(t * .5), 2 + Math.cos(t * .5), -3 - .4 * Math.sin(t * .8)];
  const velocity = (t: number) => [.5 * Math.cos(t * .5), -.5 * Math.sin(t * .5), -.32 * Math.cos(t * .8)];
  const [roll, pitch, yaw] = attitude(elapsedSeconds), measured = attitude(elapsedSeconds - .12), measuredRate = rate(elapsedSeconds - .12);
  const [p, q, r] = rate(elapsedSeconds), cr = Math.cos(roll / 2), sr = Math.sin(roll / 2), cp = Math.cos(pitch / 2), sp = Math.sin(pitch / 2), cy = Math.cos(yaw / 2), sy = Math.sin(yaw / 2);
  const [x, y, z] = position(elapsedSeconds), [vx, vy, vz] = velocity(elapsedSeconds), actualPosition = position(elapsedSeconds - .15), actualVelocity = velocity(elapsedSeconds - .15);
  const values: Record<string, Record<string, number | string>> = {
    ATTITUDE: { roll: measured[0] * .96, pitch: measured[1] * .96, yaw: measured[2] * .96, rollspeed: measuredRate[0] * .96, pitchspeed: measuredRate[1] * .96, yawspeed: measuredRate[2] * .96 },
    ATTITUDE_TARGET: { type_mask: '', q_0: cr * cp * cy + sr * sp * sy, q_1: sr * cp * cy - cr * sp * sy, q_2: cr * sp * cy + sr * cp * sy, q_3: cr * cp * sy - sr * sp * cy,
      body_roll_rate: p, body_pitch_rate: q, body_yaw_rate: r },
    LOCAL_POSITION_NED: { x: actualPosition[0], y: actualPosition[1], z: actualPosition[2], vx: actualVelocity[0], vy: actualVelocity[1], vz: actualVelocity[2] },
    POSITION_TARGET_LOCAL_NED: { type_mask: '', x, y, z, vx, vy, vz },
  };
  return Object.entries(values).map(([name, patch]) => {
    const original = tuningTelemetryMessages.find(message => message.messageName === name)!;
    return { ...original, sessionId, timestampMs, fields: original.fields.map(field => {
      const value = field.key === 'time_boot_ms' ? Math.round(elapsedSeconds * 1000) : patch[field.key];
      return value === undefined ? field : typeof value === 'number' ? { kind: 'number', key: field.key, value } : { kind: 'string', key: field.key, value };
    }) };
  });
}
