import { save } from '@tauri-apps/plugin-dialog';
import { create } from 'zustand';
import type { RecordBuffer } from '../data/RecordBuffer';
import { displayFieldPath } from '../models/fieldNames';
import type { DecodedMessage } from '../models/session';
import { sessionSourceKind } from '../models/sessionSource';
import { EMPTY_MESSAGE_HISTORY } from '../store/session/defaults';
import { matchesPeerFilter } from '../store/session/peerFilters';
import type { DecodedMessageGroup, SessionState } from '../store/session/types';
import { useSessionStore } from '../store/useSessionStore';
import {
  abortDocumentWrite, appendDocumentWrite, beginMessageExport, finishDocumentWrite, queryMessageExportPage,
} from './SessionBridge';

export type MessageExportFormat = 'json' | 'jsonl' | 'csv';
export type MessageExportSource =
  | { kind: 'history'; history: RecordBuffer<DecodedMessage>; peerId: string | null; }
  | { kind: 'snapshots'; messages: DecodedMessage[]; }
  | { kind: 'log'; keys: string[]; };
export interface MessageExportSelection {
  sessionId: string;
  generation: number;
  source: MessageExportSource;
  name: string;
}
interface ExportRecord { message: DecodedMessage; timestampUs?: string; recordIndex?: number; }
interface Job { controller: AbortController; written: number; }
export const useMessageExports = create<Record<string, Job>>(() => ({}));

export function captureMessageExportSelection(
  state: SessionState,
  sessionId: string,
  groups: readonly DecodedMessageGroup[],
  peerId: string | null,
  fileHistory: boolean,
  pausedHistory?: RecordBuffer<DecodedMessage> | null,
): MessageExportSelection {
  const config = state.sessionsById[sessionId];
  if (!config) throw new Error('The session no longer exists.');
  const history = pausedHistory ?? state.messageHistoryBySession[sessionId];
  let source: MessageExportSource;
  if (fileHistory) source = { kind: 'log', keys: groups.map(group => group.messageKey) };
  else if (history || sessionSourceKind(config) === 'live') source = { kind: 'history', history: history ?? EMPTY_MESSAGE_HISTORY, peerId };
  else source = { kind: 'snapshots', messages: groups.map(group => group.lastMessage) };
  return { sessionId, name: config.name, generation: state.sessionGenerationById[sessionId] ?? 0, source };
}

async function* readRecords(selection: MessageExportSelection, key: string | null, signal: AbortSignal): AsyncGenerator<ExportRecord> {
  const { source, sessionId, generation } = selection;
  if (source.kind === 'log') {
    for (const messageKey of key ? [key] : source.keys) {
      let index = 0;
      let count: number;
      do {
        signal.throwIfAborted();
        const page = await queryMessageExportPage({ sessionId, generation, messageKey, recordIndex: index });
        if (!page.records.length || page.records[0].recordIndex !== index) throw new Error('Missing log records');
        yield* page.records;
        count = page.recordCount;
        index += page.records.length;
      } while (index < count);
    }
    return;
  }

  const records = source.kind === 'history' ? source.history : source.messages;
  let sliceStarted = performance.now();
  for (const message of records) {
    // Also yield when scanning a large history for a rare type or peer.
    if (performance.now() - sliceStarted >= 12) {
      await new Promise<void>(resolve => setTimeout(resolve, 0));
      signal.throwIfAborted();
      sliceStarted = performance.now();
    }
    if (key !== null && message.messageKey !== key) continue;
    if (source.kind === 'history' && !matchesPeerFilter(message.peerId, source.peerId)) continue;
    yield { message };
  }
}

const CSV_HEADER = 'sessionId,peerId,peerAddr,messageKey,messageName,timestampMs,timestampUs,recordIndex,field,kind,unit,value,meta\r\n';

function csvCell(value: string | number | undefined): string {
  if (value === undefined) return '';
  let text = String(value);
  // Spreadsheet programs can execute text beginning with a formula introducer.
  if (typeof value === 'string' && /^\s*[=+@-]|^[\t\r\n]/.test(text)) text = "'" + text;
  return /[",\r\n]/.test(text) ? '"' + text.replaceAll('"', '""') + '"' : text;
}

function formatRecord({ message, timestampUs, recordIndex }: ExportRecord, format: MessageExportFormat): string {
  const fields = message.fields.map(field => ({ ...field, key: displayFieldPath(message, field.key) }));
  if (format !== 'csv') return JSON.stringify({ ...message, fields, timestampUs, recordIndex });
  const identity = [message.sessionId, message.peerId, message.peerAddr, message.messageKey, message.messageName,
    message.timestampMs, timestampUs, recordIndex].map(csvCell).join(',');
  const meta = csvCell(message.meta && JSON.stringify(message.meta));
  if (!fields.length) return `${identity},,,,,${meta}\r\n`;
  return fields.map(field => {
    const unit = field.kind === 'number' ? field.unit : undefined;
    const value = field.value === null ? 'null' : typeof field.value === 'object'
      ? JSON.stringify(field.value) : typeof field.value === 'boolean' ? String(field.value) : field.value;
    return `${identity},${[field.key, field.kind, unit, value].map(csvCell).join(',')},${meta}\r\n`;
  }).join('');
}

interface MessageExportOptions {
  path?: string;
  signal?: AbortSignal;
  onProgress?: (written: number) => void;
  beforeCommit?: () => void;
}

export async function exportMessages(selection: MessageExportSelection, key: string | null, format: MessageExportFormat, options: MessageExportOptions = {}) {
  const { sessionId } = selection;
  if (useMessageExports.getState()[sessionId]) throw new Error('A message export is already running');
  const controller = new AbortController();
  const signal = controller.signal;
  const cancel = () => controller.abort(options.signal?.reason);
  if (options.signal?.aborted) cancel();
  options.signal?.addEventListener('abort', cancel, { once: true });
  useMessageExports.setState({ [sessionId]: { controller, written: 0 } });
  let writeId: number | undefined;
  try {
    const basename = (key ?? selection.name).replace(/[\\/:*?"<>|\p{Cc}]/gu, '_').slice(0, 100) || 'session';
    const path = options.path ?? await save({ title: 'Export decoded messages', defaultPath: `${basename}-messages.${format}`,
      filters: [{ name: format.toUpperCase(), extensions: [format] }] });
    if (!path || signal.aborted) return null;
    if (!path.toLowerCase().endsWith('.' + format)) throw new Error(`Choose a filename ending in .${format}`);
    const state = useSessionStore.getState();
    if (!state.sessionsById[sessionId] || (state.sessionGenerationById[sessionId] ?? 0) !== selection.generation) {
      throw new Error('The source session changed. Open Export again.');
    }
    writeId = await beginMessageExport(path);
    let written = 0;
    let pending = format === 'json' ? '[\n' : format === 'csv' ? CSV_HEADER : '';
    let updated = performance.now();
    for await (const record of readRecords(selection, key, signal)) {
      signal.throwIfAborted();
      if (format === 'json' && written > 0) pending += ',\n';
      pending += formatRecord(record, format);
      if (format === 'jsonl') pending += '\n';
      written++;
      while (pending.length >= 65536) {
        // Keep surrogate pairs together across UTF-8 IPC calls.
        const last = pending.charCodeAt(65535);
        const size = last >= 0xd800 && last <= 0xdbff ? 65535 : 65536;
        await appendDocumentWrite(writeId, pending.slice(0, size));
        pending = pending.slice(size);
        signal.throwIfAborted();
      }
      if (performance.now() - updated >= 200) {
        useMessageExports.setState({ [sessionId]: { controller, written } });
        options.onProgress?.(written);
        updated = performance.now();
      }
    }
    signal.throwIfAborted();
    if (!written) throw new Error('No decoded records are retained for this selection.');
    if (format === 'json') pending += '\n]\n';
    if (pending) await appendDocumentWrite(writeId, pending);
    signal.throwIfAborted();
    options.beforeCommit?.();
    const result = await finishDocumentWrite(writeId);
    writeId = undefined;
    return { path: result.path, written };
  } catch (error) {
    if (signal.aborted) return null;
    throw error;
  } finally {
    options.signal?.removeEventListener('abort', cancel);
    if (writeId !== undefined) await abortDocumentWrite(writeId).catch(() => {});
    useMessageExports.setState(state => {
      const next = { ...state };
      delete next[sessionId];
      return next;
    }, true);
  }
}
