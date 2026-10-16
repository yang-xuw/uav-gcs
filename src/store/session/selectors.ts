import type { SessionConfig } from '../../models/session';
import type { SessionState } from './types';

export const selectActiveConfig = (s: SessionState): SessionConfig | null => {
  if (!s.activeSessionId) return null;
  return s.sessionsById[s.activeSessionId] ?? null;
};
