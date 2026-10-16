import type { ParserCapabilities, ParserDescriptor, SessionConfig, SessionStatus } from './session';

export function parserForDocument(path: string, parsers: readonly ParserDescriptor[]): ParserDescriptor | undefined {
  const lower = path.toLowerCase();
  return parsers.find(parser => parser.sourceKind === 'file'
    && parser.fileExtensions.some(extension => lower.endsWith(`.${extension.toLowerCase()}`)));
}

export function documentExtensions(parsers: readonly ParserDescriptor[]): string[] {
  return ['ugs', ...new Set(parsers.filter(parser => parser.sourceKind === 'file').flatMap(parser => parser.fileExtensions))];
}

export type SessionSourceKind = 'live' | 'log-file' | 'archive';

/** UGS is an in-memory snapshot and never owns a backend transport/worker. */
export function sessionSourceKind(config: SessionConfig): SessionSourceKind {
  if (config.transport.kind !== 'file') return 'live';
  return isSessionArchivePath(config.transport.path) ? 'archive' : 'log-file';
}

export function isSessionArchivePath(path: string): boolean {
  return path.toLowerCase().endsWith('.ugs');
}

export function isSessionArchiveConfig(config: SessionConfig): boolean {
  return sessionSourceKind(config) === 'archive';
}

export function canQueryIndexedPlot(
  config: SessionConfig | undefined,
  status: SessionStatus,
  capabilities: ParserCapabilities | null,
): boolean {
  return Boolean(config && sessionSourceKind(config) === 'log-file'
    && status === 'ready' && capabilities?.indexedPlot);
}
