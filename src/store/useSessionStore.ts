import { create } from 'zustand';
import type {
  ChannelDescriptor,
  ChannelSample,
  DecodedMessage,
  ParserCapabilities,
  ParserDescriptor,
  RawFrameEvent,
  SessionConfig,
  SessionLogEntry,
  SessionStatus,
  SessionStatusEvent,
} from '../services/SessionBridge';

// ---------------------------------------------------------------------------
// Buffer limits
// ---------------------------------------------------------------------------

const MAX_RAW_FRAMES = 2000;
const MAX_SAMPLES_PER_CHANNEL = 60000;
const MAX_LOGS = 500;

// Decoded constants (Phase 4).
export const RATE_WINDOW_MS = 5000;
export const RATE_DECAY_REFRESH_MS = 250;
const MAX_RATE_TIMESTAMPS_PER_GROUP = 5000;
const MAX_DECODED_GROUPS = 500;

// Stable empty references for Zustand selectors. Returning freshly allocated
// objects/arrays from selectors causes rerender loops with React 19 +
// Zustand 5.
export const EMPTY_RAW_FRAMES: RawFrameEvent[] = [];
export const EMPTY_DECODED_GROUPS: Record<string, DecodedMessageGroup> = {};
export const EMPTY_CHANNEL_DESCRIPTORS: ChannelDescriptor[] = [];
export const EMPTY_CHANNEL_SAMPLES: Record<string, ChannelSample[]> = {};
export const EMPTY_LOGS: SessionLogEntry[] = [];

// ---------------------------------------------------------------------------
// Decoded message group (for rate calculation and detail display)
// ---------------------------------------------------------------------------

export interface DecodedMessageGroup {
  messageKey: string;
  messageName: string;
  count: number;
  lastMessage: DecodedMessage;
  lastSeenMs: number;
  recentTimestamps: number[];
}

// ---------------------------------------------------------------------------
// Session store state
// ---------------------------------------------------------------------------

interface SessionState {
  // Session definitions
  sessionsById: Record<string, SessionConfig>;
  sessionOrder: string[];
  activeSessionId: string | null;

  // Parser registry
  parserDescriptors: ParserDescriptor[];

  // Runtime state
  sessionStatusById: Record<string, SessionStatus>;

  // Data buffers
  rawFramesBySession: Record<string, RawFrameEvent[]>;
  decodedGroupsBySession: Record<string, Record<string, DecodedMessageGroup>>;
  channelDescriptorsBySession: Record<string, ChannelDescriptor[]>;
  channelSamplesBySession: Record<string, Record<string, ChannelSample[]>>;
  logsBySession: Record<string, SessionLogEntry[]>;

  // Session start timestamps (for X-axis offset)
  sessionStartedAtMsById: Record<string, number>;

  // Workspace error (shared across session shell)
  workspaceError: string | null;

  // --- Actions ---

  setParserDescriptors: (descriptors: ParserDescriptor[]) => void;

  // Session CRUD (call only after backend confirmation)
  addSession: (config: SessionConfig) => void;
  replaceSession: (config: SessionConfig) => void;
  removeSessionDef: (sessionId: string) => void;
  setActiveSession: (sessionId: string | null) => void;
  setSessionStatusLocally: (sessionId: string, status: SessionStatus) => void;

  // Error handling
  setWorkspaceError: (msg: string | null) => void;

  // Event appliers
  applySessionStatus: (event: SessionStatusEvent) => void;
  applyRawFrames: (events: RawFrameEvent[]) => void;
  applyDecodedMessages: (events: DecodedMessage[]) => void;
  applyChannelDescriptors: (events: ChannelDescriptor[]) => void;
  applyChannelSamples: (events: ChannelSample[]) => void;
  applyLogs: (events: SessionLogEntry[]) => void;

  // Buffer management
  clearRawFrames: (sessionId: string) => void;
  clearDecodedGroups: (sessionId: string) => void;
  clearChannelSamples: (sessionId: string) => void;
  clearLogs: (sessionId: string) => void;
}

// ---------------------------------------------------------------------------
// Selectors (exported as standalone functions for convenience)
// ---------------------------------------------------------------------------

export const selectActiveConfig = (s: SessionState): SessionConfig | null => {
  if (!s.activeSessionId) return null;
  return s.sessionsById[s.activeSessionId] ?? null;
};

export const selectActiveStatus = (s: SessionState): SessionStatus => {
  if (!s.activeSessionId) return 'idle';
  return s.sessionStatusById[s.activeSessionId] ?? 'idle';
};

export const selectActiveCapabilities = (s: SessionState): ParserCapabilities | null => {
  const config = selectActiveConfig(s);
  if (!config) return null;
  const parserId = config.parser.id;
  const desc = s.parserDescriptors.find((d) => d.id === parserId);
  return desc?.capabilities ?? null;
};

export const selectActiveRawFrames = (s: SessionState): RawFrameEvent[] => {
  if (!s.activeSessionId) return EMPTY_RAW_FRAMES;
  return s.rawFramesBySession[s.activeSessionId] ?? EMPTY_RAW_FRAMES;
};

export const selectActiveDecodedGroups = (
  s: SessionState,
): Record<string, DecodedMessageGroup> => {
  if (!s.activeSessionId) return EMPTY_DECODED_GROUPS;
  return s.decodedGroupsBySession[s.activeSessionId] ?? EMPTY_DECODED_GROUPS;
};

export const selectActiveChannelDescriptors = (s: SessionState): ChannelDescriptor[] => {
  if (!s.activeSessionId) return EMPTY_CHANNEL_DESCRIPTORS;
  return s.channelDescriptorsBySession[s.activeSessionId] ?? EMPTY_CHANNEL_DESCRIPTORS;
};

export const selectActiveChannelSamples = (
  s: SessionState,
): Record<string, ChannelSample[]> => {
  if (!s.activeSessionId) return EMPTY_CHANNEL_SAMPLES;
  return s.channelSamplesBySession[s.activeSessionId] ?? EMPTY_CHANNEL_SAMPLES;
};

export const selectActiveLogs = (s: SessionState): SessionLogEntry[] => {
  if (!s.activeSessionId) return EMPTY_LOGS;
  return s.logsBySession[s.activeSessionId] ?? EMPTY_LOGS;
};

export const selectSessionStartedAtMs = (s: SessionState): number => {
  if (!s.activeSessionId) return 0;
  return s.sessionStartedAtMsById[s.activeSessionId] ?? 0;
};

// ---------------------------------------------------------------------------
// Store
// ---------------------------------------------------------------------------

export const useSessionStore = create<SessionState>((set) => ({
  sessionsById: {},
  sessionOrder: [],
  activeSessionId: null,
  parserDescriptors: [],
  sessionStatusById: {},
  rawFramesBySession: {},
  decodedGroupsBySession: {},
  channelDescriptorsBySession: {},
  channelSamplesBySession: {},
  logsBySession: {},
  sessionStartedAtMsById: {},
  workspaceError: null,

  // --- Parser descriptors ---

  setParserDescriptors: (descriptors) => set({ parserDescriptors: descriptors }),

  // --- Session CRUD ---

  addSession: (config) =>
    set((s) => ({
      sessionsById: { ...s.sessionsById, [config.id]: config },
      sessionOrder: s.sessionOrder.includes(config.id)
        ? s.sessionOrder
        : [...s.sessionOrder, config.id],
    })),

  replaceSession: (config) =>
    set((s) => ({
      sessionsById: { ...s.sessionsById, [config.id]: config },
      sessionOrder: s.sessionOrder.includes(config.id)
        ? s.sessionOrder
        : [...s.sessionOrder, config.id],
    })),

  removeSessionDef: (sessionId) =>
    set((s) => {
      const { [sessionId]: _, ...restById } = s.sessionsById;
      const { [sessionId]: __, ...restRaw } = s.rawFramesBySession;
      const { [sessionId]: ___, ...restDecoded } = s.decodedGroupsBySession;
      const { [sessionId]: ____, ...restChDesc } = s.channelDescriptorsBySession;
      const { [sessionId]: _____, ...restChSamples } = s.channelSamplesBySession;
      const { [sessionId]: ______, ...restLogs } = s.logsBySession;
      const { [sessionId]: _______, ...restStatus } = s.sessionStatusById;
      const { [sessionId]: ________, ...restStartedAt } = s.sessionStartedAtMsById;
      return {
        sessionsById: restById,
        sessionOrder: s.sessionOrder.filter((id) => id !== sessionId),
        activeSessionId: s.activeSessionId === sessionId ? null : s.activeSessionId,
        sessionStatusById: restStatus,
        sessionStartedAtMsById: restStartedAt,
        rawFramesBySession: restRaw,
        decodedGroupsBySession: restDecoded,
        channelDescriptorsBySession: restChDesc,
        channelSamplesBySession: restChSamples,
        logsBySession: restLogs,
      };
    }),

  setActiveSession: (sessionId) => set({ activeSessionId: sessionId }),

  setSessionStatusLocally: (sessionId, status) =>
    set((s) => ({
      sessionStatusById: { ...s.sessionStatusById, [sessionId]: status },
    })),

  setWorkspaceError: (msg) => set({ workspaceError: msg }),

  // --- Event appliers ---

  applySessionStatus: (event) =>
    set((s) => {
      const sid = event.sessionId;

      // On reconnect, clear old channel samples so the new runtime period
      // starts with a clean buffer and a fresh X-axis origin.
      const clearSamples = event.status === 'connecting'
        ? { ...s.channelSamplesBySession, [sid]: {} }
        : s.channelSamplesBySession;

      return {
        sessionStatusById: { ...s.sessionStatusById, [sid]: event.status },
        // Always set a fresh startedAtMs on connected.  Samples were
        // cleared on the preceding 'connecting' transition, so the new
        // runtime period starts at zero.  Never clear on idle/error —
        // the stored value is still needed to correctly render buffered
        // samples from the previous connection period.
        sessionStartedAtMsById:
          event.status === 'connected'
            ? { ...s.sessionStartedAtMsById, [sid]: Date.now() }
            : s.sessionStartedAtMsById,
        channelSamplesBySession: clearSamples,
        workspaceError:
          event.status === 'error'
            ? event.message ?? s.workspaceError
            : event.status === 'connected' || event.status === 'idle'
              ? null
              : s.workspaceError,
      };
    }),

  applyRawFrames: (events) =>
    set((s) => {
      const bySession: Record<string, RawFrameEvent[]> = {};
      for (const e of events) {
        (bySession[e.sessionId] ??= []).push(e);
      }
      const next = { ...s.rawFramesBySession };
      for (const [sid, frames] of Object.entries(bySession)) {
        const cur = next[sid] ?? [];
        const merged = [...cur, ...frames].slice(-MAX_RAW_FRAMES);
        next[sid] = merged;
      }
      return { rawFramesBySession: next };
    }),

  applyDecodedMessages: (events) =>
    set((s) => {
      const next = { ...s.decodedGroupsBySession };
      for (const msg of events) {
        const sid = msg.sessionId;
        const groups = { ...(next[sid] ?? {}) };
        const now = msg.timestampMs;
        const cutoff = now - RATE_WINDOW_MS;

        const existing = groups[msg.messageKey];
        if (existing) {
          const pruned = existing.recentTimestamps
            .filter((t) => t > cutoff);
          pruned.push(now);
          const trimmed = pruned.slice(-MAX_RATE_TIMESTAMPS_PER_GROUP);
          groups[msg.messageKey] = {
            ...existing,
            count: existing.count + 1,
            lastMessage: msg,
            lastSeenMs: now,
            recentTimestamps: trimmed,
          };
        } else {
          groups[msg.messageKey] = {
            messageKey: msg.messageKey,
            messageName: msg.messageName,
            count: 1,
            lastMessage: msg,
            lastSeenMs: now,
            recentTimestamps: [now],
          };
        }

        // Evict oldest groups if over cap.
        const keys = Object.keys(groups);
        if (keys.length > MAX_DECODED_GROUPS) {
          const sorted = [...keys].sort(
            (a, b) => (groups[a].lastSeenMs ?? 0) - (groups[b].lastSeenMs ?? 0),
          );
          for (const k of sorted.slice(0, keys.length - MAX_DECODED_GROUPS)) {
            delete groups[k];
          }
        }

        next[sid] = groups;
      }
      return { decodedGroupsBySession: next };
    }),

  applyChannelDescriptors: (events) =>
    set((s) => {
      const bySession: Record<string, ChannelDescriptor[]> = {};
      for (const e of events) {
        (bySession[e.sessionId] ??= []).push(e);
      }
      const next = { ...s.channelDescriptorsBySession };
      for (const [sid, descs] of Object.entries(bySession)) {
        const cur = next[sid] ?? [];
        const existing = new Set(cur.map((d) => d.channelKey));
        const added = descs.filter((d) => !existing.has(d.channelKey));
        next[sid] = [...cur, ...added];
      }
      return { channelDescriptorsBySession: next };
    }),

  applyChannelSamples: (events) =>
    set((s) => {
      const bySession: Record<string, Record<string, ChannelSample[]>> = {};
      for (const e of events) {
        const chMap = (bySession[e.sessionId] ??= {});
        (chMap[e.channelKey] ??= []).push(e);
      }
      const next = { ...s.channelSamplesBySession };
      for (const [sid, chMap] of Object.entries(bySession)) {
        const cur = { ...(next[sid] ?? {}) };
        for (const [chKey, samples] of Object.entries(chMap)) {
          const merged = [...(cur[chKey] ?? []), ...samples].slice(-MAX_SAMPLES_PER_CHANNEL);
          cur[chKey] = merged;
        }
        next[sid] = cur;
      }
      return { channelSamplesBySession: next };
    }),

  applyLogs: (events) =>
    set((s) => {
      const bySession: Record<string, SessionLogEntry[]> = {};
      for (const e of events) {
        (bySession[e.sessionId] ??= []).push(e);
      }
      const next = { ...s.logsBySession };
      for (const [sid, logs] of Object.entries(bySession)) {
        const cur = next[sid] ?? [];
        next[sid] = [...cur, ...logs].slice(-MAX_LOGS);
      }
      return { logsBySession: next };
    }),

  // --- Buffer management ---

  clearRawFrames: (sessionId) =>
    set((s) => ({
      rawFramesBySession: { ...s.rawFramesBySession, [sessionId]: [] },
    })),

  clearDecodedGroups: (sessionId) =>
    set((s) => ({
      decodedGroupsBySession: { ...s.decodedGroupsBySession, [sessionId]: {} },
    })),

  clearChannelSamples: (sessionId) =>
    set((s) => ({
      channelSamplesBySession: { ...s.channelSamplesBySession, [sessionId]: {} },
    })),

  clearLogs: (sessionId) =>
    set((s) => ({
      logsBySession: { ...s.logsBySession, [sessionId]: [] },
    })),
}));
