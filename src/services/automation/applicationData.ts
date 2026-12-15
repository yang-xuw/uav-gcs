import { buildAvailableChannels } from '../../components/session/plot/channelOptions';
import { derivedKey } from '../../components/session/analysis/derivedEngine';
import { sampleBounds } from '../../components/session/analysis/workerTransfer';
import { matchesGenericMessageQuery, sortMessageGroups } from '../../components/session/messages/messageInspectorUtils';
import { ChannelSampleBuffer } from '../../data/ChannelSampleBuffer';
import { RawFrameBuffer } from '../../data/RawFrameBuffer';
import { MAX_RAW_FRAMES, MIN_RAW_FRAMES, sessionBufferLimits } from '../../models/bufferLimits';
import { channelMessageIdentity, mavlinkChannelSource } from '../../models/channelSource';
import { displayFieldPath } from '../../models/fieldNames';
import type { PlotAxisRange } from '../../models/plot';
import type { DecodedMessage, JsonValue } from '../../models/session';
import { sessionSourceKind } from '../../models/sessionSource';
import { EMPTY_CHANNEL_SAMPLES, EMPTY_MESSAGE_HISTORY } from '../../store/session/defaults';
import { decodedMetaNumber } from '../../store/session/mavlinkStats';
import { filterChannelDescriptorsByPeer, filterChannelSamplesByPeer, filterDecodedGroupsByPeer, matchesPeerFilter } from '../../store/session/peerFilters';
import { useSessionStore } from '../../store/useSessionStore';
import { writeLogParameters } from '../logParameters';
import { captureMessageExportSelection, exportMessages } from '../messageExport';
import { queryMessageExportPage, querySessionMessage } from '../SessionBridge';
import {
  type ApplicationTarget, applicationTool, arrayPage, boundedPage, currentSessionTarget, enumArg, identifier, numberArg,
  offsetProperty, pageProperties, pathProperty, peerArg, peerProperty, readSessionTarget, sessionProperties,
  sessionRequired, sessionTimestampBasis, stringArg,
} from './applicationArguments';
import { calculateDerivedSamples } from './applicationDerived';
import { writeAutomationOutput } from './applicationFiles';
import type { AutomationArguments, AutomationTool } from './types';

const recordProperties = { ...sessionProperties, peerId: peerProperty, ...pageProperties };
const timeProperties = { fromMs: { type: 'number' }, toMs: { type: 'number' } };
const historyFormats = ['json', 'jsonl', 'csv'] as const;
const sessionBuffers = ['rx', 'tx', 'messages', 'events'] as const;

function timeWindow(args: AutomationArguments): PlotAxisRange {
  const min = args.fromMs === undefined ? -Infinity : numberArg(args, 'fromMs');
  const max = args.toMs === undefined ? Infinity : numberArg(args, 'toMs');
  if (min > max) throw new Error('fromMs must be at or before toMs.');
  return { min, max };
}

const within = ({ min, max }: PlotAxisRange, timestampMs: number) => timestampMs >= min && timestampMs <= max;

function messageGroups(target: ApplicationTarget, peerId: string | null) {
  return filterDecodedGroupsByPeer(target.state.decodedGroupsBySession[target.sessionId] ?? {}, peerId);
}

function hasNativeMessageHistory({ state, config }: ApplicationTarget): boolean {
  return sessionSourceKind(config) === 'log-file'
    && Boolean(state.parserDescriptors.find(parser => parser.id === config.parser.id)?.capabilities.messageHistory);
}

function messageSummary(message: DecodedMessage) {
  return {
    messageKey: message.messageKey,
    messageName: message.messageName.slice(0, 1024),
    messageNameTruncated: message.messageName.length > 1024,
    peerId: message.peerId ?? null,
    peerAddr: message.peerAddr ?? null,
    systemId: decodedMetaNumber(message, 'systemId'),
    componentId: decodedMetaNumber(message, 'componentId'),
    timestampMs: message.timestampMs,
    fieldCount: message.fields.length,
  };
}

function previewFieldValue(value: JsonValue) {
  let budget = 2048;
  let truncated = false;
  function trim(item: JsonValue, depth: number): JsonValue {
    if (--budget <= 0 || depth === 8) { truncated = true; return null; }
    if (typeof item === 'string') {
      const clip = item.slice(0, Math.min(512, budget));
      budget -= clip.length;
      if (clip.length !== item.length) truncated = true;
      return clip;
    }
    if (Array.isArray(item)) {
      const result: JsonValue[] = [];
      for (const value of item) {
        if (result.length >= 256 || budget <= 0) { truncated = true; break; }
        result.push(trim(value, depth + 1));
      }
      return result;
    }
    if (item === null || typeof item !== 'object') return item;
    const entries: [string, JsonValue][] = [];
    // A single decoded array can contain nested objects from user-supplied archives.
    for (const key in item) {
      if (!Object.hasOwn(item, key)) continue;
      if (key.length > 512 || budget - key.length <= 0) { truncated = true; break; }
      budget -= key.length;
      entries.push([key, trim(item[key], depth + 1)]);
    }
    return Object.fromEntries(entries);
  }
  const preview = trim(value, 0);
  return { value: preview, valueTruncated: truncated };
}

function messageDetails(message: DecodedMessage, args: AutomationArguments) {
  const fields = boundedPage(message.fields, args, field => ({
    key: field.key, displayKey: displayFieldPath(message, field.key), kind: field.kind,
    unit: field.kind === 'number' ? field.unit : undefined, ...previewFieldValue(field.value),
  }));
  return { ...messageSummary(message), meta: message.meta ? previewFieldValue(message.meta) : null, fields };
}

function logSnapshot(target: ApplicationTarget, args: AutomationArguments) {
  const snapshots = target.state.logParameterSnapshotsBySession[target.sessionId] ?? [];
  const snapshot = snapshots.find(item => item.snapshotId === args.snapshotId);
  if (!snapshot) throw new Error('The recorded parameter snapshot is unavailable.');
  return snapshot;
}

export const applicationData: AutomationTool[] = [
  applicationTool('session_buffer_clear', 'data', 'destructive-idempotent', 'Clear retained Console RX or TX, Messages, or Events in the chosen session and peer scope. Source log files are preserved.',
    { ...sessionProperties, peerId: peerProperty, buffer: { enum: sessionBuffers } }, [...sessionRequired, 'peerId', 'buffer'], args => {
      const { state, sessionId, generation, config } = readSessionTarget(args);
      const peerId = peerArg(args);
      const buffer = enumArg(args, 'buffer', sessionBuffers);
      if (buffer === 'events') state.clearLogs(sessionId, peerId);
      else if (buffer === 'messages') state.clearDecodedGroups(sessionId, peerId);
      else {
        if (sessionSourceKind(config) !== 'live' || config.parser.id === 'terminal') throw new Error('Select a live Console session.');
        state.clearRawFrames(sessionId, peerId, buffer);
      }
      return { sessionId, generation, peerId, buffer, cleared: true };
    }),

  applicationTool('session_raw_retention', 'data', 'destructive-idempotent', 'Read or set the live Console frame limit. Use null to rely on the global memory budget.',
    { ...sessionProperties, maxFrames: { anyOf: [{ type: 'integer', minimum: MIN_RAW_FRAMES, maximum: MAX_RAW_FRAMES }, { type: 'null' }] } },
    sessionRequired, args => {
      const { state, sessionId, generation, config } = readSessionTarget(args);
      if (config.transport.kind === 'file' || config.parser.id === 'terminal') throw new Error('Select a live Console session.');
      if (args.maxFrames !== undefined) state.setRawFrameLimit(sessionId, args.maxFrames === null ? null : numberArg(args, 'maxFrames'));
      return { sessionId, generation, maxFrames: sessionBufferLimits(useSessionStore.getState().sessionsById[sessionId]).rawFrames };
    }),

  applicationTool('session_data_counts', 'data', 'read', 'Count retained frames, decoded data, channels, events and parameter snapshots, and report cache evictions.',
    sessionProperties, sessionRequired, args => {
      const { state, sessionId, generation } = readSessionTarget(args);
      const groups = Object.values(state.decodedGroupsBySession[sessionId] ?? {});
      const samples = state.channelSamplesBySession[sessionId] ?? EMPTY_CHANNEL_SAMPLES;
      return { sessionId, generation, rawFrames: state.rawFramesBySession[sessionId]?.length ?? 0,
        decodedGroups: groups.length, messagesCountedInGroups: groups.reduce((count, group) => count + group.count, 0),
        retainedMessageRecords: state.messageHistoryBySession[sessionId]?.length ?? 0,
        channelDescriptors: state.channelDescriptorsBySession[sessionId]?.length ?? 0,
        channelsWithSamples: Object.keys(samples).length,
        channelSamples: Object.values(samples).reduce((count, channel) => count + channel.length, 0),
        events: state.logsBySession[sessionId]?.length ?? 0,
        logParameterSnapshots: state.logParameterSnapshotsBySession[sessionId]?.length ?? 0,
        cache: state.cacheUsageBySession[sessionId] ?? null };
    }),

  applicationTool('raw_frames', 'data', 'read', 'Read a page of retained RX/TX frames and optional bounded Text or Hex payloads. Offsets refer to the current retained buffer before filtering.',
    { ...recordProperties, ...timeProperties, direction: { enum: ['rx', 'tx'] }, payload: { enum: ['none', 'text', 'hex'] },
      payloadCharacters: { type: 'integer', minimum: 1, maximum: 4096 }, payloadOffset: offsetProperty }, sessionRequired, args => {
      const { sessionId, generation, state, config } = readSessionTarget(args);
      const peerId = peerArg(args);
      const range = timeWindow(args);
      const payload = args.payload === undefined ? 'none' : enumArg(args, 'payload', ['none', 'text', 'hex']);
      const max = args.payloadCharacters === undefined ? 1024 : numberArg(args, 'payloadCharacters');
      const payloadOffset = args.payloadOffset === undefined ? 0 : numberArg(args, 'payloadOffset');
      const frames = state.rawFramesBySession[sessionId] ?? RawFrameBuffer.empty;
      const page = boundedPage(frames, args, (frame, index) => {
        if (!matchesPeerFilter(frame.peerId, peerId) || !within(range, frame.timestampMs) || (args.direction && args.direction !== frame.direction)) return;
        const { hexPreview, textPreview, ...identity } = frame;
        const value = payload === 'hex' ? hexPreview : payload === 'text' ? textPreview : null;
        return { ...identity, index, payload: value?.slice(payloadOffset, payloadOffset + max) ?? null,
          payloadTruncated: Boolean(value && (payloadOffset > 0 || value.length > max)),
          ...(payloadOffset ? { payloadOffset } : {}),
          nextPayloadOffset: value && value.length > payloadOffset + max ? payloadOffset + max : null };
      });
      return { sessionId, generation, peerId, timestampUnit: 'ms', timestampBasis: sessionTimestampBasis(config), payload, ...page };
    }),

  applicationTool('session_events', 'data', 'read', 'Read bounded retained Events entries for one session, with peer, level and time filters.',
    { ...recordProperties, ...timeProperties, level: { enum: ['info', 'warn', 'error'] } }, sessionRequired, args => {
      const { sessionId, generation, state, config } = readSessionTarget(args);
      const peerId = peerArg(args);
      const range = timeWindow(args);
      const page = boundedPage(state.logsBySession[sessionId] ?? [], args, entry => {
        if (!matchesPeerFilter(entry.peerId, peerId) || !within(range, entry.timestampMs) || (args.level && args.level !== entry.level)) return;
        return { ...entry, message: entry.message.slice(0, 2048), truncated: entry.message.length > 2048 };
      });
      return { sessionId, generation, peerId, timestampUnit: 'ms', timestampBasis: config.transport.kind === 'file' ? 'recorded' : 'unix', ...page };
    }),

  applicationTool('message_groups', 'data', 'read', 'List decoded message keys, source identities, observed counts and latest timestamps, optionally filtered by peer or search text.',
    { ...recordProperties, query: { type: 'string', maxLength: 256 } }, sessionRequired, args => {
      const target = readSessionTarget(args);
      const peerId = peerArg(args);
      const query = args.query === undefined ? '' : stringArg(args, 'query').trim().toLowerCase();
      const groups = sortMessageGroups(messageGroups(target, peerId)).filter(group => !query || matchesGenericMessageQuery(group, query));
      const page = boundedPage(groups, args, group => ({ ...messageSummary(group.lastMessage), count: group.count }));
      return { sessionId: target.sessionId, generation: target.generation, peerId, nativeHistory: hasNativeMessageHistory(target),
        timestampUnit: 'ms', timestampBasis: sessionTimestampBasis(target.config), ...page };
    }),

  applicationTool('message_history', 'data', 'read', 'Page through retained live or UGS message history in receive order. Offsets refer to the retained history before filtering. Use message_query with historyIndex for fields.',
    { ...recordProperties, ...timeProperties, messageKey: identifier }, sessionRequired, args => {
      const target = readSessionTarget(args);
      const { sessionId, generation, state, config } = target;
      if (hasNativeMessageHistory(target)) throw new Error('Query indexed log records by message key using message_query.');
      const peerId = peerArg(args);
      const range = timeWindow(args);
      const history = state.messageHistoryBySession[sessionId] ?? EMPTY_MESSAGE_HISTORY;
      const page = boundedPage(history, args, (message, historyIndex) => {
        if (!matchesPeerFilter(message.peerId, peerId) || !within(range, message.timestampMs)
          || (args.messageKey && message.messageKey !== args.messageKey)) return;
        return { ...messageSummary(message), historyIndex };
      });
      return { sessionId, generation, peerId, snapshotOnly: sessionSourceKind(config) === 'archive' && !state.messageHistoryBySession[sessionId],
        timestampUnit: 'ms', timestampBasis: sessionTimestampBasis(config), ...page };
    }),

  applicationTool('message_query', 'data', 'read', 'Read decoded fields for one message. Choose the latest snapshot, a retained historyIndex, or a native log recordIndex or source timestampUs. Offset and limit page fields.',
    { ...recordProperties, messageKey: identifier, historyIndex: offsetProperty, recordIndex: offsetProperty, timestampUs: offsetProperty },
    [...sessionRequired, 'messageKey'], async (args, context) => {
      const target = readSessionTarget(args);
      const { sessionId, generation, state, config } = target;
      const peerId = peerArg(args);
      const messageKey = stringArg(args, 'messageKey');
      const response = { sessionId, generation, peerId, timestampUnit: 'ms', timestampBasis: sessionTimestampBasis(config) };
      const selectors = ['historyIndex', 'recordIndex', 'timestampUs'].filter(key => args[key] !== undefined);
      if (selectors.length > 1) throw new Error('Choose one of historyIndex, recordIndex or timestampUs.');
      if (args.historyIndex !== undefined) {
        const historyIndex = numberArg(args, 'historyIndex');
        const message = state.messageHistoryBySession[sessionId]?.at(historyIndex);
        if (!message || message.messageKey !== messageKey || !matchesPeerFilter(message.peerId, peerId)) {
          throw new Error('The message is no longer retained at that index for this source.');
        }
        return { ...response, historyIndex, message: messageDetails(message, args) };
      }
      const groups = messageGroups(target, peerId);
      const group = Object.hasOwn(groups, messageKey) ? groups[messageKey] : undefined;
      if (!group) throw new Error('The message key is unavailable from this source.');
      if (!selectors.length) return { ...response, count: group.count, message: messageDetails(group.lastMessage, args) };
      if (!hasNativeMessageHistory(target) || state.sessionStatusById[sessionId] !== 'ready') {
        throw new Error('Indexed record queries require a loaded native log.');
      }
      const request = { sessionId, generation, messageKey };
      const result = await querySessionMessage(args.recordIndex === undefined
        ? { ...request, timestampUs: numberArg(args, 'timestampUs') } : { ...request, recordIndex: numberArg(args, 'recordIndex') });
      context.signal.throwIfAborted();
      if (currentSessionTarget(target).state.sessionStatusById[sessionId] !== 'ready'
        || result.message.messageKey !== messageKey || !matchesPeerFilter(result.message.peerId, peerId)) {
        throw new Error('The indexed record is unavailable from this source.');
      }
      let timestampUs = Number.isSafeInteger(result.timestampUs) ? String(result.timestampUs) : null;
      if (timestampUs === null) {
        // The export reader carries the full unsigned microsecond timestamp as decimal text.
        const page = await queryMessageExportPage({ ...request, recordIndex: result.recordIndex });
        context.signal.throwIfAborted();
        if (currentSessionTarget(target).state.sessionStatusById[sessionId] !== 'ready') throw new Error('The source log closed during the query.');
        const first = page.records[0];
        if (first?.recordIndex === result.recordIndex && first.message.messageKey === messageKey) timestampUs = first.timestampUs;
      }
      return { ...response, timestampUs, recordIndex: result.recordIndex, count: result.recordCount,
        firstTimestampUs: Number.isSafeInteger(result.firstTimestampUs) ? String(result.firstTimestampUs) : null,
        lastTimestampUs: Number.isSafeInteger(result.lastTimestampUs) ? String(result.lastTimestampUs) : null,
        message: messageDetails(result.message, args) };
    }),

  applicationTool('message_export', 'data', 'destructive-idempotent', 'Export all selected records or one message type as JSON, JSON Lines or CSV to an absolute path.',
    { ...sessionProperties, peerId: peerProperty, messageKey: identifier, path: pathProperty, format: { enum: historyFormats } },
    [...sessionRequired, 'path', 'format'], (args, context) => {
      const target = readSessionTarget(args);
      const { sessionId, generation, state } = target;
      const peerId = peerArg(args);
      const key = args.messageKey === undefined ? null : stringArg(args, 'messageKey');
      const groups = messageGroups(target, peerId);
      const fileHistory = hasNativeMessageHistory(target);
      if (fileHistory && state.sessionStatusById[sessionId] !== 'ready') throw new Error('Wait for the log to finish loading.');
      if (key && fileHistory && !Object.hasOwn(groups, key)) throw new Error('The message key is unavailable from this source.');
      const selection = captureMessageExportSelection(state, sessionId, Object.values(groups), peerId, fileHistory);
      const format = enumArg(args, 'format', historyFormats);
      const requestedPath = stringArg(args, 'path');
      return context.startTask('Export decoded messages', task => writeAutomationOutput(context, task, requestedPath, [format], async path => {
        currentSessionTarget(target);
        const result = await exportMessages(selection, key, format, {
          path, signal: task.signal, onProgress: written => task.update({ written }), beforeCommit: () => task.setCancellable(false),
        });
        task.signal.throwIfAborted();
        if (!result) throw new Error('The export was cancelled in the application.');
        return { ...result, sessionId, generation, peerId, messageKey: key, format, source: selection.source.kind };
      }));
    }),

  applicationTool('channel_list', 'data', 'read', 'List numeric channels with units, message IDs, source identities and retained sample counts.',
    { ...recordProperties, query: { type: 'string', maxLength: 256 } }, sessionRequired, args => {
      const { sessionId, generation, config, state } = readSessionTarget(args);
      const peerId = peerArg(args);
      const sampleMap = filterChannelSamplesByPeer(state.channelSamplesBySession[sessionId] ?? EMPTY_CHANNEL_SAMPLES, peerId);
      const descriptors = filterChannelDescriptorsByPeer(state.channelDescriptorsBySession[sessionId] ?? [], peerId);
      const query = args.query === undefined ? '' : stringArg(args, 'query').trim().toLowerCase();
      const channels = buildAvailableChannels(descriptors, sampleMap).filter(channel => !query
        || channel.channelKey.toLowerCase().includes(query) || channel.displayName.toLowerCase().includes(query));
      const page = boundedPage(channels, args, channel => {
        const { channelKey, displayName, unit, sourceFieldKey, sourceMessageName } = channel;
        const samples = Object.hasOwn(sampleMap, channelKey) ? sampleMap[channelKey] : ChannelSampleBuffer.empty;
        const source = mavlinkChannelSource(channel);
        const observed = samples.at(0);
        const plotMessageName = channelMessageIdentity(channel) ?? (channelKey.includes('.') ? channelKey.slice(0, channelKey.lastIndexOf('.')) : 'default');
        return { channelKey, displayName, unit: unit ?? null, sourceFieldKey: sourceFieldKey ?? null,
          sourceMessageName: sourceMessageName ?? null, plotMessageName, peerId: channel.peerId ?? observed?.peerId ?? null,
          peerAddr: channel.peerAddr ?? observed?.peerAddr ?? null, systemId: source?.systemId ?? null, componentId: source?.componentId ?? null,
          retainedSamples: samples.length };
      });
      return { sessionId, generation, peerId, timestampUnit: 'ms', timestampBasis: sessionTimestampBasis(config), ...page };
    }),

  applicationTool('channel_samples', 'data', 'read', 'Read a bounded page of samples for a numeric channel or calculated curve. A calculated curve returns a task. Time filters use the stated millisecond clock.',
    { ...recordProperties, ...timeProperties, channelKey: identifier }, [...sessionRequired, 'channelKey'], (args, context) => {
      const target = readSessionTarget(args);
      const { sessionId, generation, state, config } = target;
      const peerId = peerArg(args);
      const range = timeWindow(args);
      const channelKey = stringArg(args, 'channelKey');
      const sampleMap = state.channelSamplesBySession[sessionId] ?? EMPTY_CHANNEL_SAMPLES;
      const definition = state.plotUiBySession[sessionId]?.derivedChannels?.find(item => derivedKey(item.id) === channelKey);
      if (definition) {
        const input = filterChannelSamplesByPeer(sampleMap, peerId);
        return context.startTask('Read calculated curve samples', async task => {
          const result = await calculateDerivedSamples(target, [definition], input, task.signal);
          const samples = result[channelKey] ?? ChannelSampleBuffer.empty;
          const [start, end] = sampleBounds(samples, range.min, range.max);
          const page = boundedPage(samples, args, (sample, index) => ({ index, timestampMs: sample.timestampMs, value: sample.value, peerId }),
            { start, end });
          currentSessionTarget(target);
          return { sessionId, generation, channelKey, derivedId: definition.id, peerId, unit: definition.unit,
            timestampUnit: 'ms', timestampBasis: sessionTimestampBasis(config), ...page };
        });
      }
      const samples = Object.hasOwn(sampleMap, channelKey) ? sampleMap[channelKey] : ChannelSampleBuffer.empty;
      const descriptor = state.channelDescriptorsBySession[sessionId]?.find(channel => channel.channelKey === channelKey);
      if ((!descriptor && !samples.length) || !matchesPeerFilter(descriptor?.peerId ?? samples.at(0)?.peerId, peerId)) {
        throw new Error('The channel is unavailable from this source.');
      }
      const [start, end] = samples.timeOrdered ? sampleBounds(samples, range.min, range.max) : [0, samples.length];
      const page = boundedPage(samples, args, (sample, index) => within(range, sample.timestampMs) && matchesPeerFilter(sample.peerId, peerId)
        ? { index, timestampMs: sample.timestampMs, value: sample.value, peerId: sample.peerId ?? null } : undefined, { start, end });
      return { sessionId, generation, channelKey, peerId: peerId ?? descriptor?.peerId ?? samples.at(0)?.peerId ?? null,
        unit: descriptor?.unit ?? null, timestampUnit: 'ms', timestampBasis: sessionTimestampBasis(config), ...page };
    }),

  applicationTool('log_parameters_list', 'data', 'read', 'List the recorded parameter snapshots in a HLG or UGS session.',
    { ...sessionProperties, ...pageProperties }, sessionRequired, args => {
      const { sessionId, generation, state } = readSessionTarget(args);
      const page = arrayPage(state.logParameterSnapshotsBySession[sessionId] ?? [], args);
      return { sessionId, generation, timestampUnit: 'us', timestampBasis: 'source', ...page, items: page.items.map(snapshot => ({
        snapshotId: snapshot.snapshotId, timestampUs: snapshot.timestampUs, parameterCount: snapshot.parameters.length,
      })) };
    }),

  applicationTool('log_parameters_query', 'data', 'read', 'Read parameter values and types from a recorded snapshot. Values use the original HLG representation.',
    { ...sessionProperties, ...pageProperties, snapshotId: identifier, parameterId: { type: 'integer', minimum: 1, maximum: 65534 } },
    [...sessionRequired, 'snapshotId'], args => {
      const target = readSessionTarget(args);
      const snapshot = logSnapshot(target, args);
      const parameters = args.parameterId === undefined ? snapshot.parameters
        : snapshot.parameters.filter(parameter => parameter.parameterId === args.parameterId);
      const page = boundedPage(parameters, args, parameter => parameter);
      return { sessionId: target.sessionId, generation: target.generation, snapshotId: snapshot.snapshotId,
        timestampUs: snapshot.timestampUs, timestampUnit: 'us', timestampBasis: 'source', ...page };
    }),

  applicationTool('log_parameters_export', 'data', 'destructive-idempotent', 'Save a recorded HLG or UGS parameter snapshot as a JSON parameter profile to an absolute path.',
    { ...sessionProperties, snapshotId: identifier, path: pathProperty }, [...sessionRequired, 'snapshotId', 'path'], (args, context) => {
      const target = readSessionTarget(args);
      const snapshot = logSnapshot(target, args);
      const requestedPath = stringArg(args, 'path');
      return context.startTask('Export recorded parameters', task => writeAutomationOutput(context, task, requestedPath, ['json'], async path => {
        currentSessionTarget(target);
        task.setCancellable(false);
        await writeLogParameters(path, snapshot);
        return { path, sessionId: target.sessionId, generation: target.generation, snapshotId: snapshot.snapshotId, written: snapshot.parameters.length };
      }));
    }),
];
