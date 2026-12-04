import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DecodedMessage } from '@src/models/session';
import { RecordBuffer } from '@src/data/RecordBuffer';
import { exportMessages, useMessageExports, type MessageExportSelection } from '@src/services/messageExport';
import { useSessionStore } from '@src/store/useSessionStore';

const bridge = vi.hoisted(() => ({
  beginMessageExport: vi.fn(), appendDocumentWrite: vi.fn(), finishDocumentWrite: vi.fn(),
  abortDocumentWrite: vi.fn(), queryMessageExportPage: vi.fn(),
}));
const dialog = vi.hoisted(() => ({ save: vi.fn() }));
vi.mock('@src/services/SessionBridge', () => bridge);
vi.mock('@tauri-apps/plugin-dialog', () => dialog);

const message = (key: string, peerId: string, value: number): DecodedMessage => ({
  sessionId: 's', peerId, messageKey: key, messageName: key, timestampMs: 1234,
  fields: [{ kind: 'number', key: 'vector.1', unit: 'm', value }],
});
const messages = [message('a', 'p', 1), message('a', 'q', 2), message('b', 'p', 3), message('a', 'p', 4)];
const base = { name: 'Demo', sessionId: 's', generation: 0 };
const selection: MessageExportSelection = { ...base, source: {
  kind: 'history', peerId: 'p', history: RecordBuffer.empty<DecodedMessage>().append(messages),
} };
const output = () => bridge.appendDocumentWrite.mock.calls.map(call => call[1] as string).join('');

beforeEach(() => {
  vi.resetAllMocks();
  useSessionStore.setState(useSessionStore.getInitialState(), true);
  useSessionStore.getState().addSession({ id: 's', name: 'Demo', parser: { id: 'raw' }, transport: { kind: 'serial', port: 'x', baudRate: 1 } });
  bridge.beginMessageExport.mockResolvedValue(7);
  bridge.appendDocumentWrite.mockResolvedValue(undefined);
  bridge.finishDocumentWrite.mockResolvedValue({ path: 'output' });
  bridge.abortDocumentWrite.mockResolvedValue(undefined);
});

describe('decoded message export', () => {
  it.each(['json', 'jsonl'] as const)('keeps repeated records, source, units and array field paths in %s', async format => {
    dialog.save.mockResolvedValue('test.' + format);
    expect((await exportMessages(selection, 'a', format))?.written).toBe(2);
    const records: DecodedMessage[] = format === 'json' ? JSON.parse(output()) : output().trimEnd().split('\n').map(line => JSON.parse(line));
    expect(records.map(item => item.fields[0])).toEqual([1, 4].map(value => ({ key: 'a.vector[0]', kind: 'number', value, unit: 'm' })));
    expect(records.every(item => item.timestampMs === 1234 && item.peerId === 'p')).toBe(true);
  });

  it('escapes text in CSV, distinguishes missing numbers from zero and emits empty messages', async () => {
    dialog.save.mockResolvedValue('data.csv');
    const source = { kind: 'snapshots' as const, messages: [
      { ...messages[0], fields: [
        { kind: 'string' as const, key: 'note', value: '=a,"b"\r\nc' },
        { kind: 'number' as const, key: 'no', value: null },
        { kind: 'number' as const, key: 'x', value: -2 },
      ] },
      { ...messages[0], fields: [] },
    ] };
    expect((await exportMessages({ ...base, source }, null, 'csv'))?.written).toBe(2);
    expect(output()).toContain('"\'=a,""b""\r\nc"');
    expect(output()).toContain('a.no,number,,null,\r\n');
    expect(output()).toContain('a.x,number,,-2,\r\n');
    expect(output()).toMatch(/s,p,,a,a,1234,,,,,,,\r\n$/);
  });

  it('reads log ordinals across pages, preserving equal microsecond timestamps exactly', async () => {
    dialog.save.mockResolvedValue('history.jsonl');
    const record = (recordIndex: number) => ({ message: messages[0], recordIndex, timestampUs: '9007199254740999' });
    bridge.queryMessageExportPage.mockResolvedValueOnce({ recordCount: 3, records: [record(0), record(1)] })
      .mockResolvedValueOnce({ recordCount: 3, records: [record(2)] });
    const result = await exportMessages({ ...base, source: { kind: 'log', keys: ['a'] } }, null, 'jsonl');
    expect(result?.written).toBe(3);
    expect(bridge.queryMessageExportPage.mock.calls.map(([request]) => request.recordIndex)).toEqual([0, 2]);
    expect(output().match(/"timestampUs":"9007199254740999"/g)).toHaveLength(3);
  });

  it('splits long Unicode records into bounded IPC chunks and aborts on a write failure', async () => {
    dialog.save.mockResolvedValue('history.json');
    const value = '🛰'.repeat(90_000);
    const source = { kind: 'snapshots' as const, messages: [{ ...messages[0], fields: [{ kind: 'string' as const, key: 'text', value }] }] };
    await exportMessages({ ...base, source }, null, 'json');
    const chunks = bridge.appendDocumentWrite.mock.calls.map(call => call[1] as string);
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.every(chunk => chunk.length <= 65536 && !/[\uD800-\uDBFF]$/.test(chunk))).toBe(true);
    expect(JSON.parse(chunks.join(''))[0].fields[0].value).toBe(value);
    bridge.finishDocumentWrite.mockClear();
    bridge.appendDocumentWrite.mockRejectedValueOnce(new Error('disk full'));
    await expect(exportMessages(selection, null, 'json')).rejects.toThrow('disk full');
    expect(bridge.abortDocumentWrite).toHaveBeenCalledWith(7);
    expect(bridge.finishDocumentWrite).not.toHaveBeenCalled();
    expect(useMessageExports.getState().s).toBeUndefined();
  });

  it('leaves the destination untouched on cancel or a connection change during file selection', async () => {
    dialog.save.mockResolvedValueOnce(null);
    expect(await exportMessages(selection, null, 'csv')).toBeNull();
    dialog.save.mockImplementationOnce(() => {
      useSessionStore.setState({ sessionGenerationById: { s: 2 } });
      return Promise.resolve('test.csv');
    });
    await expect(exportMessages(selection, null, 'csv')).rejects.toThrow('source session changed');
    expect(bridge.beginMessageExport).not.toHaveBeenCalled();
  });
});

it('aborts the temporary file when a running export is cancelled', async () => {
  dialog.save.mockResolvedValue('export.jsonl');
  bridge.appendDocumentWrite.mockImplementationOnce(() => {
    useMessageExports.getState().s.controller.abort();
    return Promise.resolve();
  });
  expect(await exportMessages(selection, null, 'jsonl')).toBeNull();
  expect(bridge.abortDocumentWrite).toHaveBeenCalledWith(7);
  expect(bridge.finishDocumentWrite).not.toHaveBeenCalled();
});
