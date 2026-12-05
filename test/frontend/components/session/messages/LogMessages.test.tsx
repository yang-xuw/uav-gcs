import DecodedMessagesPanel from '@src/components/session/DecodedMessagesPanel';
import ContextMenuHost from '@src/components/ui/ContextMenuHost';
import { getSessionAnalysis } from '@src/services/sessionAnalysis';
import type { DecodedMessage, SessionMessageQueryRequest, SessionMessageQueryResponse } from '@src/models/session';
import { initialSessionState } from '@src/store/session/initialState';
import { useSessionStore } from '@src/store/useSessionStore';
import { useToastStore } from '@src/store/useToastStore';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sampleBatches } from '../../../fixtures/channelSamples';

const query = vi.hoisted(() => vi.fn());
const copy = vi.fn();
vi.mock('@src/services/SessionBridge', () => ({ querySessionMessage: query }));

function message(key: string, value: number, count = 3): DecodedMessage {
  return {
    sessionId: 'log', messageKey: key, messageName: key, timestampMs: 3000,
    fields: [{ kind: 'number', key: `${key}.value`, value }], meta: { recordCount: count }
  };
}
function response(request: SessionMessageQueryRequest): SessionMessageQueryResponse {
  const times = [1_000_001, 1_000_002, 3_000_000];
  const index = request.recordIndex ?? Math.max(0, times.findLastIndex(time => time <= (request.timestampUs ?? 0)));
  return {
    message: message(request.messageKey, index + 1), recordIndex: index, recordCount: 3,
    timestampUs: times[index], firstTimestampUs: times[0], lastTimestampUs: times[2]
  };
}
function setup(parser: string) {
  const key = parser === 'ulg' ? 'sensor' : `${parser}.sensor`;
  useSessionStore.getState().addSession({ id: 'log', name: 'Log', transport: { kind: 'file', path: `/flight.${parser}`, readOnly: true }, parser: { id: parser } });
  useSessionStore.getState().setParserDescriptors([{
    id: parser, displayName: parser, sourceKind: 'file', fileExtensions: [parser],
    capabilities: { decodedView: true, numericChannels: true, txTemplates: false, protocolPanel: null, messageHistory: true },
  }]);
  useSessionStore.setState({ sessionGenerationById: { log: 7 }, sessionStatusById: { log: 'ready' } });
  useSessionStore.getState().applyDecodedMessages([message(key, 999)]);
  return key;
}
const flushRead = () => act(async () => { await vi.advanceTimersByTimeAsync(70); });

beforeEach(() => {
  vi.useFakeTimers();
  query.mockReset().mockImplementation(async (request: SessionMessageQueryRequest) => response(request));
  useSessionStore.setState({ ...initialSessionState });
  useToastStore.setState({ messages: [] });
  copy.mockReset().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: copy } });
});
afterEach(() => vi.useRealTimers());

describe('unified log message inspector', () => {
  it('links incoming cursor changes, slider gestures and record stepping without a query feedback loop', async () => {
    const key = setup('hlog');
    useSessionStore.getState().applyChannelSamples(sampleBatches([1000.001, 1000.002, 3000].map((timestampMs, index) => ({
      sessionId: 'log', channelKey: `${key}.value`, timestampMs, value: index + 1,
    }))));
    const analysis = getSessionAnalysis('log'); analysis.setLinked(true); analysis.seek(2);
    const view = render(<DecodedMessagesPanel sessionId="log" />); await flushRead();
    expect(screen.getByLabelText('Record position').textContent).toBe('2 / 3');
    const before = query.mock.calls.length;
    act(() => analysis.seek(3)); await flushRead();
    expect(query.mock.calls.length).toBe(before + 1);
    expect(screen.getByLabelText('Record position').textContent).toBe('3 / 3');
    fireEvent.click(screen.getByRole('button', { name: 'Previous record' })); await flushRead();
    expect(analysis.playback.getSnapshot().timeSeconds).toBe(1.000002);
    expect(query.mock.calls.length).toBe(before + 2);
    fireEvent.change(screen.getByRole('slider'), { target: { value: '2500000' } });
    expect(analysis.playback.getSnapshot().timeSeconds).toBe(2.5);
    fireEvent.pointerUp(screen.getByRole('slider')); await flushRead();
    view.unmount();
    render(<DecodedMessagesPanel sessionId="log" />); await flushRead();
    expect((screen.getByRole('slider') as HTMLInputElement).value).toBe('2500000');
  });
  it('copies the timeline record and opens its retained field in Plot', async () => {
    const key = setup('hlog');
    useSessionStore.getState().applyChannelDescriptors([{
      sessionId: 'log', channelKey: `${key}.value`, displayName: 'value',
      sourceMessageName: key, sourceFieldKey: 'value'
    }]);
    useSessionStore.getState().applyChannelSamples(sampleBatches([1000.001, 1000.002, 3000].map((timestampMs, index) => ({
      sessionId: 'log', channelKey: `${key}.value`, timestampMs, value: index + 1,
    }))));
    render(<><ContextMenuHost /><DecodedMessagesPanel sessionId="log" /></>); await flushRead();
    fireEvent.change(screen.getByRole('slider'), { target: { value: '2000000' } }); await flushRead();
    fireEvent.contextMenu(screen.getByText('value', { selector: 'dt' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Copy value' }));
    expect(copy).toHaveBeenLastCalledWith('2');
    fireEvent.contextMenu(screen.getByText('value', { selector: 'dt' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Add to chart…' }));
    fireEvent.click(screen.getByRole('button', { name: 'New chart' }));
    const x = useSessionStore.getState().plotUiBySession.log.charts[0].viewState.x!;
    expect(x.min).toBeLessThanOrEqual(1.000002);
    expect(x.max).toBeGreaterThanOrEqual(1.000002);
    expect(useSessionStore.getState().plotUiBySession.log.charts[0].selectedChannelKeys).toEqual([`${key}.value`]);
  });

  it.each(['ulg', 'hlog', 'hlg'])('copies the displayed %s record from its list row while a newer query is pending', async parser => {
    setup(parser);
    render(<><ContextMenuHost /><DecodedMessagesPanel sessionId="log" /></>); await flushRead();
    fireEvent.click(screen.getByRole('button', { name: 'Next record' })); await flushRead();
    query.mockImplementationOnce(() => new Promise(() => { }));
    fireEvent.change(screen.getByRole('slider'), { target: { value: '3000000' } }); await flushRead();
    const reads = query.mock.calls.length;
    fireEvent.contextMenu(screen.getByRole('button', { name: 'sensor, 3 messages' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Copy message JSON' }));
    expect(JSON.parse(copy.mock.calls.at(-1)![0]).fields[0].value).toBe(2);
    expect(query).toHaveBeenCalledTimes(reads);
    expect(screen.getByLabelText('Record position').textContent).toBe('2 / 3');
  });

  it('reads an unselected message at the displayed record time without changing selection, and supports keyboard copy after loading', async () => {
    setup('hlog');
    useSessionStore.getState().applyDecodedMessages([message('hlog.voltage', 999)]);
    render(<><ContextMenuHost /><DecodedMessagesPanel sessionId="log" /></>); await flushRead();
    fireEvent.change(screen.getByRole('slider'), { target: { value: '2000000' } }); await flushRead();
    const savedView = useSessionStore.getState().messageInspectorBySession.log;
    fireEvent.contextMenu(screen.getByRole('button', { name: 'voltage, 3 messages' }));
    expect((screen.getByRole('menuitem', { name: 'Loading message…' }) as HTMLButtonElement).disabled).toBe(true);
    await flushRead();
    expect(query.mock.calls.at(-1)![0]).toEqual({ sessionId: 'log', generation: 7, messageKey: 'hlog.voltage', timestampUs: 1_000_002 });
    fireEvent.keyDown(window, { key: 'Enter' });
    expect(JSON.parse(copy.mock.calls.at(-1)![0])).toMatchObject({ messageKey: 'hlog.voltage', fields: [{ value: 2 }] });
    expect(useSessionStore.getState().messageInspectorBySession.log).toEqual(savedView);
    expect(screen.getByRole('button', { name: 'sensor, 3 messages' }).getAttribute('aria-pressed')).toBe('true');
  });

  it('ignores a late list read after another menu opens', async () => {
    setup('hlog'); useSessionStore.getState().applyDecodedMessages([message('hlog.voltage', 999)]);
    render(<><ContextMenuHost /><DecodedMessagesPanel sessionId="log" /></>); await flushRead();
    let complete!: (value: SessionMessageQueryResponse) => void;
    query.mockImplementationOnce(() => new Promise(resolve => { complete = resolve; }));
    fireEvent.contextMenu(screen.getByRole('button', { name: 'voltage, 3 messages' }));
    const request = query.mock.calls.at(-1)![0];
    fireEvent.contextMenu(screen.getByRole('button', { name: 'sensor, 3 messages' }));
    await act(async () => complete(response(request)));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Copy message JSON' }));
    expect(JSON.parse(copy.mock.calls.at(-1)![0]).messageKey).toBe('hlog.sensor');
    expect(useToastStore.getState().messages).toHaveLength(0);
  });

  it('reports a failed list read without copying the last-frame summary', async () => {
    setup('hlog'); useSessionStore.getState().applyDecodedMessages([message('hlog.voltage', 999)]);
    render(<><ContextMenuHost /><DecodedMessagesPanel sessionId="log" /></>); await flushRead();
    query.mockRejectedValueOnce(new Error('Source log changed. Reopen the log.'));
    fireEvent.contextMenu(screen.getByRole('button', { name: 'voltage, 3 messages' })); await flushRead();
    expect((screen.getByRole('menuitem', { name: 'Message unavailable' }) as HTMLButtonElement).disabled).toBe(true);
    expect(useToastStore.getState().messages.at(-1)?.message).toBe('Source log changed. Reopen the log.');
    expect(copy).not.toHaveBeenCalled();
  });

  it('rejects a list read from a previous session generation', async () => {
    setup('hlog'); useSessionStore.getState().applyDecodedMessages([message('hlog.voltage', 999)]);
    render(<><ContextMenuHost /><DecodedMessagesPanel sessionId="log" /></>); await flushRead();
    let complete!: (value: SessionMessageQueryResponse) => void;
    query.mockImplementationOnce(() => new Promise(resolve => { complete = resolve; }));
    fireEvent.contextMenu(screen.getByRole('button', { name: 'voltage, 3 messages' }));
    const request = query.mock.calls.at(-1)![0];
    act(() => useSessionStore.setState({ sessionGenerationById: { log: 8 } }));
    await act(async () => complete(response(request)));
    expect((screen.getByRole('menuitem', { name: 'Message unavailable' }) as HTMLButtonElement).disabled).toBe(true);
    expect(useToastStore.getState().messages.at(-1)?.message).toContain('session has changed');
    expect(copy).not.toHaveBeenCalled();
  });

  it.each(['ulg', 'hlog', 'hlg'])('uses the same timeline and field detail for %s', async parser => {
    const key = setup(parser);
    render(<DecodedMessagesPanel sessionId="log" />);
    await flushRead();
    const item = screen.getByRole('button', { name: 'sensor, 3 messages' });
    expect(within(item).getAllByText('sensor')).toHaveLength(1);
    expect(screen.queryByText(key, { selector: 'p' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Clear' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Pause' })).toBeNull();
    const stats = within(screen.getByRole('group', { name: 'Message statistics' }));
    expect(stats.getByText('Count')).toBeTruthy();
    expect(stats.getByText('3')).toBeTruthy();
    expect(stats.getByText('Avg. rate')).toBeTruthy();
    expect(stats.getByText('1.0 Hz')).toBeTruthy();
    expect(screen.getByText('1 types · 3 messages')).toBeTruthy();
    expect(screen.getByText('value', { selector: 'dt' })).toBeTruthy();
    expect(screen.getByText('1', { selector: 'dd' })).toBeTruthy();
    expect(screen.queryByText('999', { selector: 'dd' })).toBeNull();
    expect(query.mock.calls[0][0]).toMatchObject({ sessionId: 'log', generation: 7, messageKey: key, recordIndex: 0 });
    expect((screen.getByRole('slider', { name: 'Message timeline' }) as HTMLInputElement).min).toBe('1000001');
    expect(screen.getByLabelText('Record position').textContent).toBe('1 / 3');
    expect(screen.getByLabelText('Record timestamp').textContent).toBe('1.000001 s');
    expect((screen.getByText('Metadata').parentElement as HTMLDetailsElement).open).toBe(false);
  });

  it('selects a source time by dragging and steps through individual records with buttons or keys', async () => {
    setup('ulg'); render(<DecodedMessagesPanel sessionId="log" />); await flushRead();
    fireEvent.change(screen.getByRole('slider'), { target: { value: '2000000' } });
    await flushRead();
    expect(query.mock.calls.at(-1)?.[0]).toMatchObject({ timestampUs: 2_000_000 });
    expect(screen.getByText('2', { selector: 'dd' })).toBeTruthy();
    expect(screen.getByLabelText('Record timestamp').textContent).toBe('1.000002 s');
    fireEvent.click(screen.getByRole('button', { name: 'Next record' })); await flushRead();
    expect(screen.getByLabelText('Record position').textContent).toBe('3 / 3');
    fireEvent.keyDown(screen.getByRole('slider'), { key: 'Home' }); await flushRead();
    expect(screen.getByLabelText('Record position').textContent).toBe('1 / 3');
    fireEvent.keyDown(screen.getByRole('slider'), { key: 'ArrowRight' }); await flushRead();
    expect(screen.getByLabelText('Record position').textContent).toBe('2 / 3');
  });

  it('keeps the requested time when changing message types and restores the viewed record on return', async () => {
    setup('ulg'); useSessionStore.getState().applyDecodedMessages([message('voltage', 999)]);
    const first = render(<DecodedMessagesPanel sessionId="log" />); await flushRead();
    fireEvent.change(screen.getByRole('slider'), { target: { value: '2000000' } }); await flushRead();
    fireEvent.click(screen.getByRole('button', { name: 'voltage, 3 messages' })); await flushRead();
    expect(query.mock.calls.at(-1)?.[0]).toMatchObject({ messageKey: 'voltage', timestampUs: 2_000_000 });
    fireEvent.click(screen.getByRole('button', { name: 'Previous record' })); await flushRead();
    first.unmount();
    render(<DecodedMessagesPanel sessionId="log" />); await flushRead();
    expect(query.mock.calls.at(-1)?.[0]).toMatchObject({ messageKey: 'voltage', recordIndex: 0 });
  });

  it('reports source errors and can retry without clearing the message catalog', async () => {
    setup('ulg'); query.mockRejectedValueOnce(new Error('Source log changed. Reopen the log.'));
    render(<DecodedMessagesPanel sessionId="log" />); await flushRead();
    expect(screen.getByRole('alert').textContent).toContain('Source log changed');
    expect(screen.getByRole('button', { name: 'sensor, 3 messages' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Retry message query' })); await flushRead();
    expect(screen.queryByRole('alert')).toBeNull(); expect(screen.getByRole('slider')).toBeTruthy();
  });

  it('does not claim an archive snapshot contains full message history', async () => {
    setup('ulg');
    useSessionStore.getState().replaceSession({ ...useSessionStore.getState().sessionsById.log, transport: { kind: 'file', path: '/saved.ugs', readOnly: true } });
    render(<><ContextMenuHost /><DecodedMessagesPanel sessionId="log" /></>); await flushRead();
    expect(query).not.toHaveBeenCalled();
    expect(screen.queryByRole('slider')).toBeNull();
    expect(screen.getByText('Snapshot · latest recorded value')).toBeTruthy();
    fireEvent.contextMenu(screen.getByRole('button', { name: 'sensor, 3 messages' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Copy message JSON' }));
    expect(JSON.parse(copy.mock.calls.at(-1)![0]).fields[0].value).toBe(999);
    expect(query).not.toHaveBeenCalled();
  });
});
