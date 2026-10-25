import type { ControlMetric } from '../../../../models/mavlink/telemetry';
import { controlTelemetry } from '../../common/controlTelemetry';
import { ChannelSampleBuffer } from '../../../../data/ChannelSampleBuffer';
import type { ChannelSample, DecodedMessage } from '../../../../models/session';
import { parameterSourceKey } from '../../../../models/parameters';
import { EMPTY_TUNING_TELEMETRY, RESPONSE_STALE_MS, type AttitudeFeedback, type TuningAxis, type TuningTelemetry } from '../../../../models/mavlink/hammer/tuningTelemetry';
import { decodedMetaNumber } from '../../../../store/session/mavlinkStats';

export interface TuningSource { systemId: number; componentId: number; peerId?: string }
const MESSAGES = new Set(['ATTITUDE', 'ATTITUDE_QUATERNION', 'ATTITUDE_TARGET', 'LOCAL_POSITION_NED', 'POSITION_TARGET_LOCAL_NED']);

export function tuningChannelKey(source: TuningSource, message: string, metric: ControlMetric, axis: TuningAxis): string {
  return `${messageKey(source, message)}/${metric}/${axis}`;
}
const messageKey = (source: TuningSource, message: string) => `$tuning/${encodeURIComponent(parameterSourceKey(source))}/${message}`;
const timeout = (intervalMs = 0) => Math.max(RESPONSE_STALE_MS, intervalMs * 3);
export function responseSeriesTimeout(telemetry: TuningTelemetry, channelKey: string): number {
  const group = channelKey.slice(0, channelKey.lastIndexOf('/'));
  return timeout(telemetry.timing[group.slice(0, group.lastIndexOf('/'))]?.intervalMs);
}
function sourceOf(message: DecodedMessage): TuningSource | null {
  const systemId = decodedMetaNumber(message, 'systemId'), componentId = decodedMetaNumber(message, 'componentId');
  return systemId !== null && componentId !== null && Number.isInteger(systemId) && Number.isInteger(componentId)
    && systemId > 0 && systemId <= 255 && componentId > 0 && componentId <= 255 ? { systemId, componentId, peerId: message.peerId } : null;
}

export function appendTuningTelemetry(previous: TuningTelemetry | undefined, messages: DecodedMessage[]): TuningTelemetry | undefined {
  const current = previous ?? EMPTY_TUNING_TELEMETRY;
  const additions: Record<string, ChannelSample[]> = {}, angles = { ...current.angles }, timing = { ...current.timing };
  for (const message of messages) {
    if (!MESSAGES.has(message.messageName) || !Number.isFinite(message.timestampMs)) continue;
    const source = sourceOf(message); if (!source) continue;
    const group = messageKey(source, message.messageName), previousTiming = timing[group];
    const elapsed = previousTiming ? message.timestampMs - previousTiming.timestampMs : 0;
    if (elapsed < 0) continue;
    const gap = Boolean(previousTiming?.intervalMs && elapsed > timeout(previousTiming.intervalMs));
    const intervalMs = elapsed > 0 && !gap ? previousTiming?.intervalMs ? previousTiming.intervalMs * .8 + elapsed * .2 : elapsed : previousTiming?.intervalMs ?? 0;
    timing[group] = { timestampMs: message.timestampMs, intervalMs };
    for (const [metric, values] of controlTelemetry(message)) for (let axis = 0; axis < 3; axis++) {
      const key = tuningChannelKey(source, message.messageName, metric, axis as TuningAxis), points = additions[key] ??= [];
      const last = points.at(-1) ?? current.samples[key]?.at(-1);
      if (last && message.timestampMs < last.timestampMs) continue;
      const angular = metric === 'attitude' || metric === 'rate';
      let value = values[axis] * (angular && axis !== 0 ? -1 : 1);
      if (value === 0) value = 0;
      if (metric === 'attitude' && axis !== 1 && Number.isFinite(value)) {
        const own = angles[key];
        const peers = message.messageName === 'ATTITUDE_TARGET' ? ['ATTITUDE', 'ATTITUDE_QUATERNION'] : ['ATTITUDE_TARGET'];
        const other = peers.map(name => angles[tuningChannelKey(source, name, metric, axis as TuningAxis)]).filter(Boolean).sort((a, b) => b.timestampMs - a.timestampMs)[0];
        const reference = own && message.timestampMs - own.timestampMs <= timeout(intervalMs) ? own : other && message.timestampMs - other.timestampMs <= timeout(intervalMs) ? other : undefined;
        if (reference) value += 360 * Math.round((reference.value - value) / 360);
        angles[key] = { value, timestampMs: message.timestampMs };
      }
      const sample = { sessionId: message.sessionId, peerId: message.peerId, peerAddr: message.peerAddr, channelKey: key, timestampMs: message.timestampMs, value };
      if (last && gap) points.push({ ...sample, timestampMs: (last.timestampMs + message.timestampMs) / 2, value: NaN });
      points.push(sample);
    }
  }
  if (!Object.values(additions).some(points => points.length)) return previous;
  const samples = { ...current.samples };
  for (const [key, points] of Object.entries(additions)) if (points.length) samples[key] = (samples[key] ?? ChannelSampleBuffer.empty).append(points);
  const startedAtMs = previous?.startedAtMs ?? Math.min(...Object.values(additions).filter(points => points.length).map(points => points[0].timestampMs));
  return { startedAtMs, samples, angles, timing };
}
export function clearTuningTelemetry(telemetry: TuningTelemetry | undefined, peerId: string | null): TuningTelemetry {
  if (!peerId || !telemetry) return EMPTY_TUNING_TELEMETRY;
  const samples = Object.fromEntries(Object.entries(telemetry.samples).filter(([, samples]) => samples.at(0)?.peerId !== peerId));
  const groups = new Set(Object.keys(samples).map(key => key.slice(0, key.lastIndexOf('/')).replace(/\/[^/]+$/, '')));
  return { startedAtMs: telemetry.startedAtMs, samples, angles: Object.fromEntries(Object.entries(telemetry.angles).filter(([key]) => samples[key])),
    timing: Object.fromEntries(Object.entries(telemetry.timing).filter(([key]) => groups.has(key))) };
}
export function attitudeFeedback(telemetry: TuningTelemetry, source: TuningSource, metric: ControlMetric = 'rate', axis: TuningAxis = 0): AttitudeFeedback {
  const latest = (name: AttitudeFeedback) => {
    const sample = telemetry.samples[tuningChannelKey(source, name, metric, axis)]?.at(-1);
    return sample && Number.isFinite(sample.value) ? sample.timestampMs : -Infinity;
  };
  const euler = latest('ATTITUDE'), quaternion = latest('ATTITUDE_QUATERNION');
  return quaternion > euler + timeout(telemetry.timing[messageKey(source, 'ATTITUDE')]?.intervalMs) ? 'ATTITUDE_QUATERNION' : 'ATTITUDE';
}
