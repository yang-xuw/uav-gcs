import { RecordBuffer } from '../../data/RecordBuffer';
import { RawFrameBuffer } from '../../data/RawFrameBuffer';
import type { StateCreator } from 'zustand';
import { ChannelSampleBuffer } from '../../data/ChannelSampleBuffer';
import {
  normalizeBufferLimits,
  sessionBufferLimits,
} from '../../models/bufferLimits';
import type {
  ChannelDescriptor,
  DecodedMessage,
  RawFrameEvent,
  SessionLogEntry,
} from '../../models/session';
import { appendBounded, appendRecentTimestamps, decodedMessageCountDelta } from './buffers';
import { EMPTY_MAVLINK_PROTOCOL_STATS, EMPTY_MESSAGE_HISTORY, RATE_WINDOW_MS } from './defaults';
import { clearMavlinkProtocolStats, updateMavlinkProtocolStatsBatch } from './mavlinkStats';
import { matchesPeerFilter } from './peerFilters';
import type { SessionState } from './types';
import { appendTuningTelemetry, clearTuningTelemetry } from '../../services/mavlink/hammer/tuning/telemetry';

type Actions = Pick<SessionState,
  'applyRawFrames'
  | 'applyDecodedMessages'
  | 'applyChannelDescriptors'
  | 'applyChannelSamples'
  | 'applyLogs'
  | 'clearRawFrames'
  | 'clearDecodedGroups'
  | 'clearChannelSamples'
  | 'setRawFrameLimit'
  | 'clearLogs'
>;

export const createTelemetrySlice: StateCreator<SessionState, [], [], Actions> = (set) => ({
  applyRawFrames: (events) =>
    set((s) => {
      const bySession: Record<string, RawFrameEvent[]> = {};
      for (const e of events) {
        if (!s.sessionsById[e.sessionId]) continue;
        (bySession[e.sessionId] ??= []).push(e);
      }
      const next = { ...s.rawFramesBySession };
      for (const [sid, frames] of Object.entries(bySession)) {
        const limit = sessionBufferLimits(s.sessionsById[sid]).rawFrames;
        const history = (next[sid] ?? RawFrameBuffer.empty).append(frames);
        next[sid] = limit === null ? history : history.retainLast(limit);
      }
      return { rawFramesBySession: next };
    }),
  applyDecodedMessages: (events) =>
    set((s) => {
      const bySession: Record<string, DecodedMessage[]> = {};
      for (const msg of events) {
        if (!s.sessionsById[msg.sessionId]) continue;
        (bySession[msg.sessionId] ??= []).push(msg);
      }

      const next = { ...s.decodedGroupsBySession };
      let history = s.messageHistoryBySession;
      let nextMavlinkStats = s.mavlinkProtocolStatsBySession;
      let tuningTelemetry = s.tuningTelemetryBySession;
      let mavlinkStatsChanged = false;
      for (const [sid, messages] of Object.entries(bySession)) {
        if (s.sessionsById[sid].transport.kind !== 'file') {
          if (history === s.messageHistoryBySession) history = { ...history };
          history[sid] = (history[sid] ?? EMPTY_MESSAGE_HISTORY).append(messages);
        }
        const groups = { ...(next[sid] ?? {}) };
        const groupedMessages: Record<
          string,
          { countDelta: number; lastMessage: DecodedMessage; timestamps: number[]; }
        > = {};

        for (const msg of messages) {
          const group = groupedMessages[msg.messageKey] ?? {
            countDelta: 0,
            lastMessage: msg,
            timestamps: [],
          };
          group.countDelta += decodedMessageCountDelta(msg);
          group.lastMessage = msg;
          group.timestamps.push(msg.timestampMs);
          groupedMessages[msg.messageKey] = group;
        }

        for (const [messageKey, update] of Object.entries(groupedMessages)) {
          const existing = groups[messageKey];
          const now = update.lastMessage.timestampMs;
          const cutoff = now - RATE_WINDOW_MS;
          const recentTimestamps = appendRecentTimestamps(
            existing?.recentTimestamps ?? [],
            update.timestamps,
            cutoff,
          );

          groups[messageKey] = {
            messageKey,
            messageName: update.lastMessage.messageName,
            count: (existing?.count ?? 0) + update.countDelta,
            lastMessage: update.lastMessage,
            lastSeenMs: now,
            recentTimestamps,
          };
        }

        const keys = Object.keys(groups);
        if (keys.length > sessionBufferLimits(s.sessionsById[sid]).decodedMessages) {
          const sorted = [...keys].sort(
            (a, b) => (groups[a].lastSeenMs ?? 0) - (groups[b].lastSeenMs ?? 0),
          );
          for (const k of sorted.slice(0, keys.length - sessionBufferLimits(s.sessionsById[sid]).decodedMessages)) {
            delete groups[k];
          }
        }

        next[sid] = groups;

        if (s.sessionsById[sid].parser.id === 'mavlink' && s.sessionsById[sid].transport.kind !== 'file') {
          const response = appendTuningTelemetry(tuningTelemetry[sid], messages);
          if (response && response !== tuningTelemetry[sid]) tuningTelemetry = { ...tuningTelemetry, [sid]: response };
        }

        const currentStats = nextMavlinkStats[sid] ?? EMPTY_MAVLINK_PROTOCOL_STATS;
        const updatedStats = updateMavlinkProtocolStatsBatch(currentStats, messages);
        if (updatedStats !== currentStats) {
          if (!mavlinkStatsChanged) {
            nextMavlinkStats = { ...nextMavlinkStats };
            mavlinkStatsChanged = true;
          }
          nextMavlinkStats[sid] = updatedStats;
        }
      }
      return {
        messageHistoryBySession: history,
        decodedGroupsBySession: next,
        tuningTelemetryBySession: tuningTelemetry,
        ...(mavlinkStatsChanged
          ? { mavlinkProtocolStatsBySession: nextMavlinkStats }
          : {}),
      };
    }),
  applyChannelDescriptors: (events) =>
    set((s) => {
      const bySession: Record<string, ChannelDescriptor[]> = {};
      for (const e of events) {
        if (!s.sessionsById[e.sessionId]) continue;
        (bySession[e.sessionId] ??= []).push(e);
      }
      const next = { ...s.channelDescriptorsBySession };
      for (const [sid, descs] of Object.entries(bySession)) {
        const cur = next[sid] ?? [];
        const existing = new Set(cur.map((d) => d.channelKey));
        const added: ChannelDescriptor[] = [];
        for (const desc of descs) {
          if (existing.has(desc.channelKey)) continue;
          existing.add(desc.channelKey);
          added.push(desc);
        }
        next[sid] = [...cur, ...added];
      }
      return { channelDescriptorsBySession: next };
    }),
  applyChannelSamples: (batches) =>
    set((s) => {
      // Rust drops non-finite samples before encoding a frame.
      let next: SessionState['channelSamplesBySession'] | null = null;
      const copiedSessions = new Set<string>();
      for (const batch of batches) {
        if (!s.sessionsById[batch.sessionId] || batch.numbers.length === 0) continue;
        next ??= { ...s.channelSamplesBySession };
        if (!copiedSessions.has(batch.sessionId)) {
          next[batch.sessionId] = { ...(next[batch.sessionId] ?? {}) };
          copiedSessions.add(batch.sessionId);
        }
        const channels = next[batch.sessionId];
        const identity = {
          sessionId: batch.sessionId,
          channelKey: batch.channelKey,
          ...(batch.peerId === undefined ? {} : { peerId: batch.peerId }),
          ...(batch.peerAddr === undefined ? {} : { peerAddr: batch.peerAddr }),
        };
        channels[batch.channelKey] = (channels[batch.channelKey] ?? ChannelSampleBuffer.empty)
          .appendNumeric(identity, batch.numbers);
      }
      return next ? { channelSamplesBySession: next } : {};
    }),
  applyLogs: (events) =>
    set((s) => {
      const bySession: Record<string, SessionLogEntry[]> = {};
      for (const e of events) {
        if (!s.sessionsById[e.sessionId]) continue;
        (bySession[e.sessionId] ??= []).push(e);
      }
      const next = { ...s.logsBySession };
      for (const [sid, logs] of Object.entries(bySession)) {
        const cur = next[sid] ?? [];
        next[sid] = appendBounded(cur, logs, sessionBufferLimits(s.sessionsById[sid]).logs);
      }
      return { logsBySession: next };
    }),
  clearRawFrames: (sessionId, peerId = null, direction) =>
    set((s) => {
      const current = s.rawFramesBySession[sessionId] ?? RawFrameBuffer.empty;
      const nextFrames = peerId || direction
        ? RawFrameBuffer.select(frame =>
          !matchesPeerFilter(frame.peerId, peerId) || (direction !== undefined && frame.direction !== direction),
        )(current)
        : RawFrameBuffer.empty;
      return {
        rawFramesBySession: { ...s.rawFramesBySession, [sessionId]: nextFrames },
      };
    }),
  clearDecodedGroups: (sessionId, peerId = null) =>
    set((s) => {
      const current = s.decodedGroupsBySession[sessionId] ?? {};
      const nextGroups = peerId
        ? Object.fromEntries(
          Object.entries(current).filter(([, group]) =>
            !matchesPeerFilter(group.lastMessage.peerId, peerId),
          ),
        )
        : {};
      const history = s.messageHistoryBySession[sessionId];
      const retained = history && peerId
        ? RecordBuffer.select<DecodedMessage>(message => !matchesPeerFilter(message.peerId, peerId))(history)
        : EMPTY_MESSAGE_HISTORY;
      const nextStats = clearMavlinkProtocolStats(
        s.mavlinkProtocolStatsBySession[sessionId],
        peerId,
      );
      return {
        messageHistoryBySession: history ? { ...s.messageHistoryBySession, [sessionId]: retained } : s.messageHistoryBySession,
        decodedGroupsBySession: { ...s.decodedGroupsBySession, [sessionId]: nextGroups },
        mavlinkProtocolStatsBySession: {
          ...s.mavlinkProtocolStatsBySession,
          [sessionId]: nextStats,
        },
      };
    }),
  clearChannelSamples: (sessionId, peerId = null) =>
    set((s) => {
      const current = s.channelSamplesBySession[sessionId] ?? {};
      if (!peerId) {
        return {
          channelSamplesBySession: { ...s.channelSamplesBySession, [sessionId]: {} },
          tuningTelemetryBySession: { ...s.tuningTelemetryBySession, [sessionId]: clearTuningTelemetry(s.tuningTelemetryBySession[sessionId], null) },
        };
      }

      const nextSamples: Record<string, ChannelSampleBuffer> = {};
      for (const [channelKey, samples] of Object.entries(current)) {
        if (samples.length > 0 && !matchesPeerFilter(samples.at(0)?.peerId, peerId)) {
          nextSamples[channelKey] = samples;
        }
      }

      return {
        channelSamplesBySession: {
          ...s.channelSamplesBySession,
          [sessionId]: nextSamples,
        },
        tuningTelemetryBySession: { ...s.tuningTelemetryBySession, [sessionId]: clearTuningTelemetry(s.tuningTelemetryBySession[sessionId], peerId) },
      };
    }),
  setRawFrameLimit: (sessionId, maxFrames) =>
    set((s) => {
      if (!s.sessionsById[sessionId]) return s;
      const limit = normalizeBufferLimits({ rawFrames: maxFrames }).rawFrames;
      const currentLimit = sessionBufferLimits(s.sessionsById[sessionId]).rawFrames;
      if (limit === currentLimit) return {};

      return {
        sessionsById: {
          ...s.sessionsById, [sessionId]: {
            ...s.sessionsById[sessionId], limits: { ...sessionBufferLimits(s.sessionsById[sessionId]), rawFrames: limit },
          }
        },
      };
    }),
  clearLogs: (sessionId, peerId = null) =>
    set((s) => {
      const current = s.logsBySession[sessionId] ?? [];
      const nextLogs = peerId
        ? current.filter((entry) => !matchesPeerFilter(entry.peerId, peerId))
        : [];
      return {
        logsBySession: { ...s.logsBySession, [sessionId]: nextLogs },
      };
    })
});
