import { attitudeKeys, defaultSpatialConfig, positionKeys } from '../../components/session/plot3d/config';
import { defaultActuationConfig } from '../../components/session/plot3d/actuation/config';
import { desiredMetadata } from '../../components/session/plot3d/desired/config';
import type { PlotMessageOption } from '../../models/plot';
import type { AttitudeReference, PositionReference, SpatialCameraState, Vector3Tuple } from '../../models/spatialPlot';
import { geometryFileSnapshot } from '../mavlink/actuationGeometry';
import { captureSessionAnalysis } from '../sessionAnalysis';
import { readParameterProfileFile } from '../SessionBridge';
import { spatialActuationSchema } from '../spatialActuationSchema';
import { getSpatialPlayback } from '../spatialPlayback';
import { applicationTool, booleanArg, enumArg, identifier, numberArg, objectArg, pathProperty, sessionProperties, sessionRequired, stringArg } from './applicationArguments';
import { requireExtension } from './applicationFiles';
import { nullable, plotMessages, readChart, readPlotTarget, replaceChart } from './applicationPlotContext';
import type { AutomationArguments } from './types';

const frames = ['ned', 'enu'] as const;
const bodyFrames = ['frd', 'flu'] as const;
const directions = ['body-to-world', 'world-to-body'] as const;
const positionUnits = ['m', 'cm', 'mm'] as const;
const angleUnits = ['rad', 'deg'] as const;
const referenceBase = { messageName: identifier, frame: { enum: frames } };
const positionProperty = { type: 'object', additionalProperties: false,
  properties: { ...referenceBase, x: identifier, y: identifier, z: identifier, unit: { enum: positionUnits } },
  required: ['messageName', 'frame', 'x', 'y', 'z', 'unit'] };
const attitudeBase = { ...referenceBase, bodyFrame: { enum: bodyFrames }, direction: { enum: directions } };
const attitudeRequired = ['messageName', 'frame', 'bodyFrame', 'direction', 'kind'];
const attitudeProperty = { oneOf: [
  { type: 'object', additionalProperties: false, required: [...attitudeRequired, 'roll', 'pitch', 'yaw', 'unit'],
    properties: { ...attitudeBase, kind: { const: 'euler' }, roll: identifier, pitch: identifier, yaw: identifier, unit: { enum: angleUnits } } },
  { type: 'object', additionalProperties: false, required: [...attitudeRequired, 'w', 'x', 'y', 'z'],
    properties: { ...attitudeBase, kind: { const: 'quaternion' }, w: identifier, x: identifier, y: identifier, z: identifier } },
] };
const vector = { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3 };
const cameraProperty = { type: 'object', additionalProperties: false, required: ['position', 'target'],
  properties: { position: vector, target: vector } };
export const speedProperty = { type: 'number', minimum: 0.1, maximum: 16 };

function resolveMessage(messages: PlotMessageOption[], name: string, keys: readonly string[]): PlotMessageOption {
  const message = messages.find(candidate => candidate.messageName === name);
  if (!message || keys.some(key => !message.fields.some(field => field.channelKey === key))) {
    throw new Error(`The fields must belong to available plot message ${JSON.stringify(name)}.`);
  }
  return message;
}

function readPosition(value: unknown): PositionReference | null {
  if (value === null) return null;
  const args = objectArg(value, 'position');
  return { messageName: stringArg(args, 'messageName'), frame: enumArg(args, 'frame', frames),
    x: stringArg(args, 'x'), y: stringArg(args, 'y'), z: stringArg(args, 'z'), unit: enumArg(args, 'unit', positionUnits) };
}

function readAttitude(value: unknown): AttitudeReference | null {
  if (value === null) return null;
  const args = objectArg(value, 'attitude');
  const kind = enumArg(args, 'kind', ['quaternion', 'euler']);
  const common = { messageName: stringArg(args, 'messageName'), frame: enumArg(args, 'frame', frames),
    bodyFrame: enumArg(args, 'bodyFrame', bodyFrames), direction: enumArg(args, 'direction', directions) };
  if (kind === 'euler') return { ...common, kind, unit: enumArg(args, 'unit', angleUnits),
    roll: stringArg(args, 'roll'), pitch: stringArg(args, 'pitch'), yaw: stringArg(args, 'yaw') };
  return { ...common, kind, w: stringArg(args, 'w'), x: stringArg(args, 'x'), y: stringArg(args, 'y'), z: stringArg(args, 'z') };
}

function coordinates(value: unknown): Vector3Tuple {
  if (!Array.isArray(value) || value.length !== 3) throw new Error('Specify three camera coordinates.');
  const [x, y, z] = value;
  return [numberArg({ x }, 'x'), numberArg({ y }, 'y'), numberArg({ z }, 'z')];
}

function readCamera(value: unknown): SpatialCameraState | null {
  if (value === null) return null;
  const args = objectArg(value, 'camera');
  const camera = { position: coordinates(args.position), target: coordinates(args.target) };
  if (camera.position.every((component, index) => component === camera.target[index])) throw new Error('Camera position and target must differ.');
  return camera;
}

function applyPoseBindings(args: AutomationArguments, messages: PlotMessageOption[], spatial: ReturnType<typeof defaultSpatialConfig>) {
  const next = { ...spatial };
  if (args.position !== undefined) {
    next.position = readPosition(args.position);
    if (next.position) resolveMessage(messages, next.position.messageName, positionKeys(next.position));
    next.camera = null;
  }
  if (args.attitude !== undefined) {
    next.attitude = readAttitude(args.attitude);
    if (next.attitude) resolveMessage(messages, next.attitude.messageName, attitudeKeys(next.attitude));
  }
  if (args.desiredPosition !== undefined || args.desiredAttitude !== undefined) {
    const desired = { position: null, attitude: null, ...next.desired };
    if (args.desiredPosition !== undefined) {
      const value = readPosition(args.desiredPosition);
      desired.position = value && { ...value, ...desiredMetadata(resolveMessage(messages, value.messageName, positionKeys(value)), 'position') };
    }
    if (args.desiredAttitude !== undefined) {
      const value = readAttitude(args.desiredAttitude);
      desired.attitude = value && { ...value, ...desiredMetadata(resolveMessage(messages, value.messageName, attitudeKeys(value)), 'attitude') };
    }
    next.desired = desired;
  }
  if (args.actuation !== undefined) {
    next.actuation = args.actuation === null ? undefined : spatialActuationSchema(args.actuation, 'actuation');
    for (const reference of [next.actuation?.thrust, next.actuation?.torque, next.actuation?.motors, next.actuation?.servos]) {
      if (!reference?.enabled) continue;
      const keys = [...reference.fields, reference.clock, ...('count' in reference ? [reference.count] : []),
        ...('unitField' in reference ? [reference.unitField] : [])].filter(Boolean);
      resolveMessage(messages, reference.messageName, keys);
    }
  }
  return next;
}

export const spatialPlotTool = applicationTool('plot_spatial_config', 'workspace', 'idempotent',
  'Configure a 3D chart, load a geometry profile file or play/pause the displayed chart. Send playback separately from configuration. Use plot_analysis for a linked timeline.',
  { ...sessionProperties, chartId: identifier, position: nullable(positionProperty), attitude: nullable(attitudeProperty),
    desiredPosition: nullable(positionProperty), desiredAttitude: nullable(attitudeProperty), camera: nullable(cameraProperty),
    timeSeconds: nullable({ type: 'number' }), speed: speedProperty, followLive: { type: 'boolean' },
    playback: { enum: ['play', 'pause'] }, geometryProfile: pathProperty,
    actuation: nullable({ type: 'object', additionalProperties: false, required: ['model'], properties: {
      model: { enum: ['generic', 'actuator'] }, defaultModelId: identifier,
      thrust: nullable({ type: 'object' }), torque: nullable({ type: 'object' }), motors: nullable({ type: 'object' }),
      servos: nullable({ type: 'object' }), geometry: nullable({ type: 'object' }),
    }, description: 'SpatialActuationConfig from plot_get. Binds retained telemetry for display only.' }) },
  [...sessionRequired, 'chartId'], (args, context) => {
    const target = readPlotTarget(args);
    const chart = readChart(target, args);
    if (chart.dimension !== '3d') throw new Error('Choose a 3D chart.');
    const timePatch = args.timeSeconds !== undefined || args.speed !== undefined || args.followLive !== undefined || args.playback !== undefined;
    const analysis = captureSessionAnalysis(target.sessionId) ?? target.plot.analysis;
    if (timePatch && analysis?.linked) throw new Error('Use plot_analysis to control the linked timeline.');
    if (args.followLive && !target.live) throw new Error('Live following requires a live session.');
    if (args.followLive && args.timeSeconds !== undefined) throw new Error('Choose either a specific time or live following.');
    const spatial = chart.spatial ?? defaultSpatialConfig(target.live);
    const result = { sessionId: target.sessionId, generation: target.generation, chartId: chart.id, timelineMode: target.timelineMode };
    if (args.playback !== undefined) {
      if (Object.keys(args).some(key => ![...sessionRequired, 'chartId', 'playback'].includes(key))) {
        throw new Error('Apply chart configuration before controlling playback.');
      }
      const playback = getSpatialPlayback(target.sessionId, target.generation, chart.id, spatial);
      if (!playback) throw new Error('Open the chart in Plots and wait for its timeline.');
      const action = enumArg(args, 'playback', ['play', 'pause']);
      if (action === 'play') playback.play();
      else playback.pause();
      const status = playback.getSnapshot();
      if (action === 'play' && !status.playing) throw new Error('The chart needs a playable time range.');
      return { ...result, playback: status };
    }
    const next = applyPoseBindings(args, plotMessages(target, true), spatial);
    const bindingsChanged = next.position !== spatial.position || next.attitude !== spatial.attitude
      || next.desired !== spatial.desired || next.actuation !== spatial.actuation;
    if (bindingsChanged) next.timeSeconds = null;
    if (args.camera !== undefined) next.camera = readCamera(args.camera);
    if (args.speed !== undefined) next.speed = numberArg(args, 'speed');
    if (args.followLive !== undefined) next.followLive = booleanArg(args, 'followLive');
    if (args.timeSeconds !== undefined) {
      next.timeSeconds = args.timeSeconds === null ? null : numberArg(args, 'timeSeconds');
      next.followLive = false;
    }
    if (args.geometryProfile !== undefined) {
      const requestedPath = stringArg(args, 'geometryProfile');
      requireExtension(requestedPath, ['json']);
      return context.startTask('Load 3D vehicle model', async task => {
        const path = await context.resolvePath(requestedPath, 'read');
        requireExtension(path, ['json']);
        const geometry = geometryFileSnapshot(await readParameterProfileFile(path), path.split(/[\\/]/).pop() ?? path);
        task.signal.throwIfAborted();
        const current = readPlotTarget(args);
        if (current.config !== target.config || current.peerId !== target.peerId || readChart(current, args) !== chart) {
          throw new Error('The 3D chart changed while loading the model.');
        }
        replaceChart(current, { ...chart, spatial: {
          ...next, actuation: { ...(next.actuation ?? defaultActuationConfig()), model: 'actuator', geometry },
        } });
        return { ...result, geometryLabel: geometry.label };
      });
    }
    replaceChart(target, { ...chart, spatial: next });
    return result;
  });
