import type { StateCreator } from 'zustand';
import type { MavlinkShellOutput } from '../../models/session';
import { appendBounded } from './buffers';
import type { SessionState } from './types';

// Interactive scrollback; unrelated to file/telemetry retention.
const MAX_SHELL_CHUNKS = 4096;

type Actions = Pick<SessionState,
  'applyMavlinkShellOutput'
>;

export const createShellSlice: StateCreator<SessionState, [], [], Actions> = set => ({
  applyMavlinkShellOutput: events => set(state => {
    const batches = new Map<string, MavlinkShellOutput[]>();
    for (const event of events) {
      if (!state.sessionsById[event.sessionId]) continue;
      const batch = batches.get(event.sessionId) ?? [];
      batch.push(event);
      batches.set(event.sessionId, batch);
    }
    if (!batches.size) return state;
    const next = { ...state.mavlinkShellOutputBySession };
    for (const [id, batch] of batches) next[id] = appendBounded(next[id] ?? [], batch, MAX_SHELL_CHUNKS);
    return { mavlinkShellOutputBySession: next };
  }),
});
