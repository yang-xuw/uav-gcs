import {
  MAX_RAW_FRAMES,
  MIN_RAW_FRAMES,
} from '../models/bufferLimits';
import type { DecodedField, JsonValue, TransportConfig } from '../models/session';
import type { DesiredAttitudeReference, DesiredReferenceTiming, AttitudeReference, Vector3Tuple } from '../models/spatialPlot';
import { compileExpression } from '../components/session/analysis/expression';
import { spatialActuationSchema } from './spatialActuationSchema';
import { logParameterSnapshotSchema } from './logParameterSchema';
import { ARCHIVE_FORMAT, ARCHIVE_VERSION, type SessionArchiveV1 } from './archiveFormat';
import {
  array,
  asObject,
  between,
  boolean,
  count,
  fallback,
  nullable,
  number,
  object,
  oneOf,
  optional,
  record,
  tagged,
  text,
  type Reader,
} from './archiveValidation';

const strings = array(text);
const emptyArray = <T>(read: Reader<T>) => fallback(array(read), () => []);
const emptyRecord = <T>(read: Reader<T>) => fallback(record(read), () => ({}));
const source = { sessionId: text, peerId: optional(text), peerAddr: optional(text) };
const boundedCount = (min: number, max: number): Reader<number> => (value, path) => between(min, max)(count(value, path), path);
const range = (value: unknown, path: string) => {
  const result = object({ min: number, max: number })(value, path);
  if (result.min >= result.max) throw new Error(`Invalid archive ${path}: min must be less than max`);
  return result;
};
const config = object({
  id: text, name: text, parser: object({ id: text }),
  transport: tagged<'kind', TransportConfig>('kind', {
    serial: object({ kind: oneOf('serial'), port: text, baudRate: count }),
    'tcp-client': object({ kind: oneOf('tcp-client'), host: text, port: between(0, 65535) }),
    'tcp-server': object({ kind: oneOf('tcp-server'), host: text, port: between(0, 65535) }),
    udp: object({
      kind: oneOf('udp'),
      localHost: text,
      localPort: between(0, 65535),
      remoteHost: optional(text),
      remotePort: optional(between(0, 65535)),
    }),
    file: object({ kind: oneOf('file'), path: text, readOnly: fallback(boolean, () => true) }),
  }),
  limits: optional(object({
    rawFrames: optional(count),
    decodedMessages: optional(count),
    logs: optional(count),
  })),
});
const primitive = (value: unknown, path: string): string | number | boolean => {
  if (typeof value === 'string' || typeof value === 'boolean') return value;
  return number(value, path);
};
const jsonValue: Reader<JsonValue> = (value, path) => {
  if (value === null) return null;
  if (Array.isArray(value)) return array(jsonValue)(value, path);
  if (typeof value === 'object') return record(jsonValue)(value, path);
  return primitive(value, path);
};
const field = tagged<'kind', DecodedField>('kind', {
  number: object({ kind: oneOf('number'), key: text, value: nullable(number), unit: optional(text) }),
  string: object({ kind: oneOf('string'), key: text, value: text }),
  boolean: object({ kind: oneOf('boolean'), key: text, value: boolean }),
  array: object({ kind: oneOf('array'), key: text, value: array(jsonValue) }),
});
const message = object({
  ...source, messageKey: text, messageName: text, timestampMs: number, fields: array(field),
  meta: optional(record(nullable(primitive))),
});
const vector3: Reader<Vector3Tuple> = (value, path) => {
  const values = array(number)(value, path);
  if (values.length !== 3) throw new Error(`Invalid archive ${path}: expected three coordinates`);
  return values as Vector3Tuple;
};
const attitudeBase = {
  messageName: text, frame: oneOf('ned', 'enu'), bodyFrame: oneOf('frd', 'flu'), direction: oneOf('body-to-world', 'world-to-body'),
};
const positionFields = { messageName: text, x: text, y: text, z: text, frame: oneOf('ned', 'enu'), unit: oneOf('m', 'cm', 'mm') };
const targetTiming = {
  clock: optional(text),
  validity: optional(tagged<'kind', NonNullable<DesiredReferenceTiming['validity']>>('kind', {
    'mavlink-position': object({ kind: oneOf('mavlink-position'), mask: text, frame: text }),
    'mavlink-attitude': object({ kind: oneOf('mavlink-attitude'), mask: text }),
  })),
};
const spatial = object({
  position: nullable(object(positionFields)),
  attitude: nullable(tagged<'kind', AttitudeReference>('kind', {
    euler: object({ ...attitudeBase, kind: oneOf('euler'), roll: text, pitch: text, yaw: text, unit: oneOf('rad', 'deg') }),
    quaternion: object({ ...attitudeBase, kind: oneOf('quaternion'), w: text, x: text, y: text, z: text }),
  })),
  timeSeconds: nullable(number), speed: between(0.1, 16), followLive: boolean,
  camera: nullable(object({ position: vector3, target: vector3 })),
  actuation: optional(spatialActuationSchema),
  desired: optional(object({
    position: nullable(object({ ...positionFields, ...targetTiming })),
    attitude: nullable(tagged<'kind', DesiredAttitudeReference>('kind', {
      euler: object({ ...attitudeBase, ...targetTiming, kind: oneOf('euler'), roll: text, pitch: text, yaw: text, unit: oneOf('rad', 'deg') }),
      quaternion: object({ ...attitudeBase, ...targetTiming, kind: oneOf('quaternion'), w: text, x: text, y: text, z: text }),
    })),
  })),
});
const chart = object({
  id: text, title: optional(text), selectedMessageName: text, selectedChannelKeys: strings,
  dimension: optional(oneOf('2d', '3d')), spatial: optional(spatial),
  seriesLabels: optional(record(text)), xAxisChannelKey: fallback(text, () => ''),
  height: between(120, 10000), paused: boolean, dragMode: oneOf('pan', 'zoom'), yMode: oneOf('auto', 'fixed'),
  fixedYRange: nullable(range), decimalPlaces: fallback(between(0, 9), () => 3),
  hiddenChannelKeys: fallback(strings, () => []),
  viewState: fallback(object({ x: nullable(range), y: nullable(range), xManuallyAdjusted: boolean }),
    () => ({ x: null, y: null, xManuallyAdjusted: false })),
  measurementRange: optional(nullable(range)),
});
const derivedChannel = (value: unknown, path: string) => {
  const result = object({ id: text, name: text, unit: text, expression: text,
    inputs: array(object({ alias: text, channelKey: text })), interpolation: oneOf('linear', 'previous') })(value, path);
  if (!result.id || !result.name.trim() || result.inputs.some(input => !input.channelKey || input.channelKey.startsWith('$derived/'))) {
    throw new Error(`Invalid archive ${path}: invalid calculated curve`);
  }
  try { compileExpression(result.expression, result.inputs.map(input => input.alias)); }
  catch (error) { throw new Error(`Invalid archive ${path}: ${String(error)}`, { cause: error }); }
  return result;
};
const plotUi = fallback(object({
  charts: array(chart), clearEpoch: fallback(count, () => 0), layoutMode: fallback(oneOf('list', 'grid'), () => 'list' as const),
  columnSplitPercent: fallback(between(0, 100), () => 50), flightOverviewApplied: optional(boolean),
  analysis: optional(object({ linked: boolean, timeSeconds: nullable(number), speed: between(0.1, 16), followLive: boolean, interval: nullable(range) })),
  derivedChannels: optional((value, path) => {
    const definitions = array(derivedChannel)(value, path);
    if (new Set(definitions.map(definition => definition.id)).size !== definitions.length) throw new Error(`Invalid archive ${path}: duplicate calculated curve IDs`);
    return definitions;
  }),
}), () => ({
  charts: [],
  clearEpoch: 0,
  layoutMode: 'list' as const,
  columnSplitPercent: 50,
  flightOverviewApplied: false,
  analysis: undefined,
  derivedChannels: undefined,
}));
const catalogEntry = object({
  ...source,
  systemId: optional(count), componentId: optional(count),
  logId: count,
  fileName: text,
  sizeBytes: count,
  numLogs: count,
  lastLogNum: count,
  localPath: optional(text),
});
const download = object({
  systemId: optional(count), componentId: optional(count),
  ...source, logId: count, state: oneOf('idle', 'listing', 'downloading', 'retrying', 'complete', 'partial', 'cancelled', 'error'),
  expectedSizeBytes: count, receivedSizeBytes: count,
  missingRanges: array((value, path) => {
    const result = object({ start: count, end: count })(value, path);
    if (result.start > result.end) throw new Error(`Invalid archive ${path}: reversed missing range`);
    return result;
  }),
  localPath: optional(text), message: optional(text),
});
const sample = object({ ...source, channelKey: text, timestampMs: number, value: number });
const samples: Reader<SessionArchiveV1['data']['channelSamples']> = (value, path) => {
  const map = emptyRecord(array(sample))(value, path);
  for (const [key, entries] of Object.entries(map)) {
    if (entries.some(sample => sample.channelKey !== key)) throw new Error(`Invalid archive ${path}.${key}: mismatched channel key`);
  }
  return map;
};

export const readSessionArchive: Reader<SessionArchiveV1> = object({
  format: oneOf(ARCHIVE_FORMAT), version: oneOf(ARCHIVE_VERSION), savedAtMs: number,
  app: object({ name: oneOf('uav-gcs') }), capture: object({ rawFramePayload: oneOf('full-hex'), note: text }),
  session: object({
    config, status: oneOf('idle', 'connecting', 'connected', 'loading', 'ready', 'disconnecting', 'error'),
    statusMessage: nullable(text), startedAtMs: fallback(number, () => 0), selectedPeerId: nullable(text),
    peers: emptyArray(object({
      peerId: text, peerAddr: text, connected: boolean, connectedAtMs: number, disconnectedAtMs: optional(number),
      rxBytes: count, txBytes: count, lastRxMs: optional(number), lastTxMs: optional(number),
    })),
  }),
  limits: fallback(object({
    rawFrames: nullable(boundedCount(MIN_RAW_FRAMES, MAX_RAW_FRAMES)),
  }),
    () => ({ rawFrames: null })),
  data: object({
    logParameterSnapshots: emptyArray(logParameterSnapshotSchema),
    rawFrames: emptyArray(object({
      ...source, frameId: text, timestampMs: number, direction: oneOf('rx', 'tx'), sizeBytes: count,
      textPreview: nullable(text), hexPreview: text, truncated: boolean
    })),
    messageHistory: optional(array(message)),
    decodedGroups: emptyRecord(object({
      messageKey: text, messageName: text, count, lastMessage: message,
      lastSeenMs: number, recentTimestamps: array(number)
    })),
    channelDescriptors: emptyArray(object({
      ...source, channelKey: text, displayName: text, unit: optional(text),
      sourceMessageName: optional(text), sourceFieldKey: optional(text), tags: optional(strings)
    })),
    channelSamples: samples,
    logs: emptyArray(object({ ...source, timestampMs: number, level: oneOf('info', 'warn', 'error'), message: text })),
    plotUi,
    remoteLogs: fallback(object({
      catalog: emptyArray(catalogEntry),
      download: nullable(download),
      downloadsByPeer: optional(record(download)),
    }),
      () => ({ catalog: [], download: null, downloadsByPeer: undefined })),
  }),
});

export function parseSessionArchive(bytes: ArrayBuffer): SessionArchiveV1 {
  const value: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  const root = asObject(value, 'root');
  if (root.format !== ARCHIVE_FORMAT) throw new Error('Unsupported archive format');
  if (root.version !== ARCHIVE_VERSION) throw new Error(`Unsupported archive version: ${String(root.version)}`);
  return readSessionArchive(root, '');
}
