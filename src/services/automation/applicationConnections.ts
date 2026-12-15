import { deriveMavlinkFlightState } from '../../components/session/mavlink/common/useMavlinkSelectors';
import { RawFrameBuffer } from '../../data/RawFrameBuffer';
import type { SessionConfig, SessionStatus, TransportConfig } from '../../models/session';
import { sessionSourceKind } from '../../models/sessionSource';
import { EMPTY_CHANNEL_SAMPLES, EMPTY_DECODED_GROUPS } from '../../store/session/defaults';
import { filterChannelSamplesByPeer, filterDecodedGroupsByPeer } from '../../store/session/peerFilters';
import { useSessionStore } from '../../store/useSessionStore';
import { validateNetworkPort } from '../connectionValidation';
import { availableDocumentParsers } from '../openDocument';
import { closeSession, connectSession, createSession, disconnectSession, updateSession } from '../sessionActions';
import { summarizeLinkHealth } from '../sessionHealth';
import { listSerialPorts } from '../SessionBridge';
import {
  type ApplicationTarget, applicationTool, arrayPage, boundedPage, currentSessionTarget, enumArg, identifier, numberArg,
  objectArg, pageProperties, peerArg, peerProperty, readSessionTarget, sessionProperties, sessionRequired, stringArg,
} from './applicationArguments';
import { waitForState } from './jobs';
import { selectPassiveSessionPanel } from './applicationWorkspace';
import type { AutomationArguments, AutomationTool } from './types';

type LiveTransport = Exclude<TransportConfig, { kind: 'file' }>;

const cleanText = { type: 'string', minLength: 1, maxLength: 255, pattern: '^[^\\u0000-\\u001f\\u007f\\u202a-\\u202e\\u2066-\\u2069]+$' };
const portProperty = { type: 'integer', minimum: 1, maximum: 65535 };

const transportProperty = {
  oneOf: [
    { type: 'object', additionalProperties: false, required: ['kind', 'port', 'baudRate'], properties: {
      kind: { const: 'serial' }, port: cleanText, baudRate: { type: 'integer', minimum: 1, maximum: 0xffffffff },
    } },
    { type: 'object', additionalProperties: false, required: ['kind', 'host', 'port'], properties: {
      kind: { enum: ['tcp-client', 'tcp-server'] }, host: cleanText, port: portProperty,
    } },
    { type: 'object', additionalProperties: false, required: ['kind', 'localHost', 'localPort'], properties: {
      kind: { const: 'udp' }, localHost: cleanText, localPort: portProperty, remoteHost: cleanText, remotePort: portProperty,
    }, dependencies: { remoteHost: ['remotePort'], remotePort: ['remoteHost'] } },
  ],
};
const connectionProperties = { name: cleanText, parserId: identifier, transport: transportProperty };

export function sessionSummary(state: ApplicationTarget['state'], config: SessionConfig) {
  const { id, name, transport, parser, limits } = config;
  return {
    sessionId: id, name: name.slice(0, 1024), source: sessionSourceKind(config), parserId: parser.id.slice(0, 512), transport, limits,
    generation: state.sessionGenerationById[id] ?? 0,
    status: state.sessionStatusById[id] ?? 'idle',
    statusMessage: state.sessionStatusMessageById[id]?.slice(0, 4096) ?? null,
    startedAtMs: state.sessionStartedAtMsById[id] ?? null,
    selectedPeerId: state.selectedPeerBySession[id] ?? null,
    peerCount: state.peersBySession[id]?.length ?? 0,
  };
}

function textValue(args: AutomationArguments, key: string): string {
  const value = stringArg(args, key).trim();
  if (!value) throw new Error(`${key} cannot be empty.`);
  return value;
}

function portValue(args: AutomationArguments, key: string): number {
  const port = numberArg(args, key);
  const error = validateNetworkPort(String(port), key);
  if (error) throw new Error(error);
  return port;
}

function liveTransport(value: unknown): LiveTransport {
  const args = objectArg(value, 'transport');
  const kind = enumArg(args, 'kind', ['serial', 'tcp-client', 'tcp-server', 'udp']);
  switch (kind) {
    case 'serial':
      return { kind, port: textValue(args, 'port'), baudRate: numberArg(args, 'baudRate') };
    case 'tcp-client':
    case 'tcp-server':
      return { kind, host: textValue(args, 'host'), port: portValue(args, 'port') };
    case 'udp':
      return {
        kind, localHost: textValue(args, 'localHost'), localPort: portValue(args, 'localPort'),
        ...(args.remoteHost === undefined ? {} : { remoteHost: textValue(args, 'remoteHost'), remotePort: portValue(args, 'remotePort') }),
      };
  }
}

function readLiveTarget(args: AutomationArguments) {
  const target = readSessionTarget(args);
  const { transport } = target.config;
  if (transport.kind === 'file') throw new Error('Choose a live session.');
  return { ...target, transport, status: target.state.sessionStatusById[target.sessionId] ?? 'idle' };
}

function assertConnectionUnchanged(target: ReturnType<typeof readLiveTarget>) {
  const current = currentSessionTarget(target);
  if ((current.state.sessionStatusById[target.sessionId] ?? 'idle') !== target.status) {
    throw new Error('The connection status changed. Refresh the session and try again.');
  }
}

function requireDisconnected(status: SessionStatus): void {
  if (status !== 'idle' && status !== 'error') throw new Error('Disconnect the session before changing or starting this connection.');
}

async function requireLiveParser(id: string): Promise<void> {
  const parsers = await availableDocumentParsers();
  if (!parsers.some(parser => parser.id === id && parser.sourceKind === 'live')) {
    throw new Error(`Live parser ${JSON.stringify(id)} is unavailable. List parsers for supported choices.`);
  }
}

export const applicationConnections: AutomationTool[] = [
  applicationTool('session_list', 'data', 'read', 'List live connections and open documents with IDs, connection generations and status.',
    { ...pageProperties, source: { enum: ['live', 'log-file', 'archive'] } }, [], args => {
      const state = useSessionStore.getState();
      const configs = state.sessionOrder.map(id => state.sessionsById[id]).filter(config =>
        config && (args.source === undefined || sessionSourceKind(config) === args.source));
      return { activeSessionId: state.activeSessionId, ...boundedPage(configs, args, config => sessionSummary(state, config)) };
    }),

  applicationTool('session_peers', 'data', 'read', 'List the retained peer IDs and connection state in a session.',
    { ...sessionProperties, ...pageProperties }, sessionRequired, args => {
      const { sessionId, generation, state } = readSessionTarget(args);
      return { sessionId, generation, selectedPeerId: state.selectedPeerBySession[sessionId] ?? null,
        ...arrayPage(state.peersBySession[sessionId] ?? [], args) };
    }),

  applicationTool('session_link_health', 'data', 'read', 'Read RX rate, MAVLink packet and sequence counters, and optionally the flight Overview telemetry for the selected session or peer.',
    { ...sessionProperties, peerId: peerProperty, includeOverview: { type: 'boolean' }, ...pageProperties }, sessionRequired, args => {
      const { sessionId, generation, state, config } = readLiveTarget(args);
      const peerId = peerArg(args);
      const received = RawFrameBuffer.select(frame => frame.direction === 'rx' && (peerId === null || frame.peerId === peerId))(
        state.rawFramesBySession[sessionId] ?? RawFrameBuffer.empty,
      );
      const now = Date.now();
      const { sources, ...health } = summarizeLinkHealth(received, state.mavlinkProtocolStatsBySession[sessionId], peerId, now);
      const sourcePage = boundedPage(sources, args, source => {
        const { sourceKey, systemId, componentId, peerId, packetCount, missingPackets, sequenceGaps, sequenceResets, lastSeenMs } = source;
        return { sourceKey, systemId, componentId, peerId: peerId ?? null, packetCount, missingPackets, sequenceGaps, sequenceResets, lastSeenMs };
      });
      const overview = args.includeOverview === true && config.parser.id === 'mavlink' ? deriveMavlinkFlightState(
        filterChannelSamplesByPeer(state.channelSamplesBySession[sessionId] ?? EMPTY_CHANNEL_SAMPLES, peerId),
        filterDecodedGroupsByPeer(state.decodedGroupsBySession[sessionId] ?? EMPTY_DECODED_GROUPS, peerId),
      ) : null;
      return { sessionId, generation, peerId, ...health, latestRxMs: health.latestRxMs || null,
        lastRxAgeMs: health.latestRxMs > 0 ? Math.max(0, now - health.latestRxMs) : null, sources: sourcePage,
        ...(args.includeOverview === true ? { overview, overviewUnits: { roll: 'deg', pitch: 'deg', heading: 'deg',
          lat: 'deg', lon: 'deg', batteryVoltage: 'V', batteryCurrent: 'A', batteryPercent: '%', heartbeatLastSeenMs: 'unix-ms' } } : {}) };
    }),

  applicationTool('session_select_peer', 'workspace', 'idempotent', 'Set the peer filter used by the session UI. Use null to show all peers.',
    { ...sessionProperties, peerId: peerProperty }, [...sessionRequired, 'peerId'], args => {
      const { sessionId, generation, state } = readSessionTarget(args);
      const peerId = peerArg(args);
      if (peerId !== null && !state.peersBySession[sessionId]?.some(peer => peer.peerId === peerId)) {
        throw new Error('The peer is unavailable in this connection generation.');
      }
      if ((state.selectedPeerBySession[sessionId] ?? null) !== peerId) {
        selectPassiveSessionPanel(state, sessionId);
        state.setSelectedPeer(sessionId, peerId);
      }
      return { sessionId, generation, peerId };
    }),

  applicationTool('parser_list', 'data', 'read', 'List supported parsers, file extensions and parser capabilities.', {}, [], () => availableDocumentParsers()),
  applicationTool('serial_port_list', 'connection', 'read', 'List serial ports detected by the application.', pageProperties, [], async args =>
    boundedPage(await listSerialPorts(), args, port => port)),

  applicationTool('session_create', 'connection', 'additive', 'Create a disconnected live profile with the specified transport and parser.',
    connectionProperties, ['name', 'parserId', 'transport'], (args, context) => {
      const name = textValue(args, 'name');
      const transport = liveTransport(args.transport);
      const parserId = stringArg(args, 'parserId');
      return context.startTask(`Create connection ${name}`, async task => {
        await requireLiveParser(parserId);
        task.setCancellable(false);
        const config = { id: crypto.randomUUID(), name, transport, parser: { id: parserId } };
        await createSession(config);
        const state = useSessionStore.getState();
        return sessionSummary(state, state.sessionsById[config.id]);
      });
    }),

  applicationTool('session_update', 'connection', 'destructive-idempotent', 'Update the transport, name, or parser of a disconnected live profile.',
    { ...sessionProperties, ...connectionProperties }, sessionRequired, (args, context) => {
      const target = readLiveTarget(args);
      requireDisconnected(target.status);
      if (args.name === undefined && args.transport === undefined && args.parserId === undefined) throw new Error('Supply a profile field to change.');
      const name = args.name === undefined ? target.config.name : textValue(args, 'name');
      const transport = args.transport === undefined ? target.transport : liveTransport(args.transport);
      const parserId = args.parserId === undefined ? target.config.parser.id : stringArg(args, 'parserId');
      return context.startTask(`Update connection ${target.config.name}`, async task => {
        await requireLiveParser(parserId);
        assertConnectionUnchanged(target);
        task.setCancellable(false);
        await updateSession({ ...target.config, name, transport, parser: { id: parserId } });
        const state = useSessionStore.getState();
        if (!state.sessionsById[target.sessionId]) throw new Error('The session was closed while updating it.');
        return sessionSummary(state, state.sessionsById[target.sessionId]);
      });
    }),

  applicationTool('session_connect', 'connection', 'additive', 'Connect a saved live profile and wait for its new connection generation.',
    sessionProperties, sessionRequired, (args, context) => {
      const target = readLiveTarget(args);
      requireDisconnected(target.status);
      return context.startTask(`Connect ${target.config.name}`, async task => {
        assertConnectionUnchanged(target);
        task.setCancellable(false);
        selectPassiveSessionPanel(useSessionStore.getState(), target.sessionId);
        await connectSession(target.sessionId);
        return waitForState(useSessionStore, state => {
          const id = target.sessionId;
          if (!state.sessionsById[id]) throw new Error('The session was closed while connecting.');
          const status = state.sessionStatusById[id];
          if (status === 'error' || status === 'idle' || status === 'disconnecting') {
            throw new Error(state.sessionStatusMessageById[id] ?? 'The connection stopped during startup.');
          }
          if (status === 'connected' && (state.sessionGenerationById[id] ?? 0) > target.generation) {
            return sessionSummary(state, state.sessionsById[id]);
          }
        }, task.signal, 10_000);
      });
    }),

  applicationTool('session_disconnect', 'connection', 'destructive-idempotent', 'Disconnect a live session and keep its saved profile.',
    sessionProperties, sessionRequired, (args, context) => {
      const target = readLiveTarget(args);
      if (target.status === 'idle') return sessionSummary(target.state, target.config);
      if (target.status === 'disconnecting') throw new Error('The session is already disconnecting.');
      return context.startTask(`Disconnect ${target.config.name}`, async task => {
        assertConnectionUnchanged(target);
        task.setCancellable(false);
        await disconnectSession(target.sessionId);
        const state = useSessionStore.getState();
        if (!state.sessionsById[target.sessionId]) throw new Error('The session was closed while disconnecting.');
        return sessionSummary(state, state.sessionsById[target.sessionId]);
      });
    }),

  applicationTool('session_close', 'connection', 'destructive-idempotent', 'Close and remove a live profile and its retained session data.',
    sessionProperties, sessionRequired, (args, context) => {
      const target = readLiveTarget(args);
      return context.startTask(`Remove connection ${target.config.name}`, async task => {
        assertConnectionUnchanged(target);
        task.setCancellable(false);
        await closeSession(target.sessionId);
        return { sessionId: target.sessionId, generation: target.generation, closed: true };
      });
    }),
];
