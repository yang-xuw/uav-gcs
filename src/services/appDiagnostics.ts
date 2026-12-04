import type { AppLogEntry } from '../store/useAppLogStore';
import type { AppLogLevel } from './appPreferences';

export function filterDiagnostics(entries: readonly AppLogEntry[], query: string, level: AppLogLevel | 'all'): AppLogEntry[] {
  const normalized = query.trim().toLowerCase();
  return entries.filter(entry => (level === 'all' || entry.level === level)
    && (!normalized || entry.scope.toLowerCase().includes(normalized) || entry.message.toLowerCase().includes(normalized)));
}

export function formatDiagnostics(entries: readonly AppLogEntry[]): string {
  return entries.map(entry => (
    `${new Date(entry.timestampMs).toISOString()} ${entry.level.toUpperCase().padEnd(5)} [${entry.scope}] ${entry.message}`
  )).join('\n');
}
