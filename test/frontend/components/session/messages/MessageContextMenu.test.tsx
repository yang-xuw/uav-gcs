import DecodedMessageDetail from '@src/components/session/DecodedMessageDetail';
import DecodedMessagesPanel from '@src/components/session/DecodedMessagesPanel';
import GenericDecodedMessagesPanel from '@src/components/session/messages/GenericDecodedMessagesPanel';
import ContextMenuHost from '@src/components/ui/ContextMenuHost';
import type { DecodedMessage } from '@src/models/session';
import { useSessionStore } from '@src/store/useSessionStore';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { sampleBatches } from '../../../fixtures/channelSamples';

const copy = vi.fn().mockResolvedValue(undefined);
const message = (value = 12.5, timestampMs = 5000): DecodedMessage => ({
  sessionId: 's', messageName: 'hlog.imu', messageKey: 'hlog.imu', timestampMs,
  fields: [
    { kind: 'number', key: 'hlog.imu.acc.1', value, unit: 'm/s²' },
    { kind: 'string', key: 'hlog.imu.name', value: 'sensor text' },
    { kind: 'boolean', key: 'hlog.imu.enabled', value: false },
    { kind: 'array', key: 'hlog.imu.bytes', value: [1, 2, 3] },
    { kind: 'number', key: 'hlog.imu.missing', value: null },
  ],
});
const group = (msg: DecodedMessage) => ({
  messageKey: msg.messageKey, messageName: msg.messageName, count: 5,
  lastMessage: msg, lastSeenMs: msg.timestampMs, recentTimestamps: [msg.timestampMs]
});
function Detail({ msg }: { msg: DecodedMessage; }) {
  return <><ContextMenuHost /><DecodedMessageDetail group={group(msg)} displayedRateHz={5} /></>;
}
const field = (name: string) => screen.getByText(name, { selector: 'dt' });
const openField = (name = 'acc[0]') => fireEvent.contextMenu(field(name));

beforeEach(() => {
  useSessionStore.setState(useSessionStore.getInitialState(), true);
  copy.mockReset().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: copy } });
  const state = useSessionStore.getState();
  state.addSession({ id: 's', name: 'Live', transport: { kind: 'tcp-client', host: '127.0.0.1', port: 9000 }, parser: { id: 'line-csv' } });
  state.setParserDescriptors([{
    id: 'line-csv', displayName: 'CSV', sourceKind: 'live', fileExtensions: [],
    capabilities: { decodedView: true, numericChannels: true, txTemplates: false, protocolPanel: null, messageHistory: false }
  }]);
  state.applyChannelDescriptors([{ sessionId: 's', channelKey: 'hlog.imu.acc.1', displayName: 'acc.1', sourceMessageName: 'hlog.imu', sourceFieldKey: 'acc.1' }]);
  state.applyChannelSamples(sampleBatches([1000, 20000].map(timestampMs => ({ sessionId: 's', channelKey: 'hlog.imu.acc.1', timestampMs, value: 1 }))));
});

describe('Messages context menus', () => {
  it.each(['line-csv', 'mavlink'])('copies the right-clicked %s list row from its paused snapshot without selecting it', parser => {
    const state = useSessionStore.getState();
    state.replaceSession({ ...state.sessionsById.s, parser: { id: parser } });
    const first: DecodedMessage = { ...message(), messageName: 'ALPHA', messageKey: 'ALPHA/1/1' };
    const other: DecodedMessage = { ...message(24, 6000), messageName: 'ZETA', messageKey: 'peer:b:ZETA/2/1', peerId: 'b' };
    state.applyDecodedMessages([first, other]);
    render(<><ContextMenuHost /><DecodedMessagesPanel sessionId="s" /></>);
    fireEvent.click(screen.getByRole('button', { name: parser === 'mavlink' ? 'Pause MAVLink inspector' : 'Pause' }));
    act(() => state.applyDecodedMessages([{ ...other, timestampMs: 19000, fields: message(999).fields }]));
    fireEvent.contextMenu(screen.getByRole('button', { name: /^ZETA/ }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Copy message JSON' }));
    expect(JSON.parse(copy.mock.calls.at(-1)![0])).toMatchObject({
      messageKey: other.messageKey, peerId: 'b', timestampMs: 6000, fields: [{ value: 24 }, {}, {}, {}, {}],
    });
    expect(screen.getByRole('heading', { name: 'ALPHA' })).toBeTruthy();
  });

  it('copies only the value, a zero-based full path, or the name with value and unit', async () => {
    render(<Detail msg={message()} />);
    openField(); fireEvent.click(screen.getByRole('menuitem', { name: 'Copy value' }));
    await waitFor(() => expect(copy).toHaveBeenLastCalledWith('12.5'));
    openField(); fireEvent.click(screen.getByRole('menuitem', { name: 'Copy field path' }));
    await waitFor(() => expect(copy).toHaveBeenLastCalledWith('hlog.imu.acc[0]'));
    openField(); fireEvent.click(screen.getByRole('menuitem', { name: 'Copy name and value' }));
    await waitFor(() => expect(copy).toHaveBeenLastCalledWith('acc[0]: 12.5 m/s²'));
  });

  it.each([['name', 'sensor text'], ['enabled', 'false'], ['bytes', '[1,2,3]'], ['missing', 'null']])(
    'copies %s without offering a nonexistent plot channel', async (name, expected) => {
      render(<Detail msg={message()} />);
      openField(name);
      expect(screen.queryByRole('menuitem', { name: 'Add to chart…' })).toBeNull();
      fireEvent.click(screen.getByRole('menuitem', { name: 'Copy value' }));
      await waitFor(() => expect(copy).toHaveBeenLastCalledWith(expected));
    });

  it('captures the displayed frame when opening the menu, even if live data updates before copying', async () => {
    const view = render(<Detail msg={message()} />);
    openField();
    view.rerender(<Detail msg={message(999, 19000)} />);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Copy value' }));
    await waitFor(() => expect(copy).toHaveBeenLastCalledWith('12.5'));
    fireEvent.contextMenu(screen.getByRole('heading', { name: 'imu' }));
    view.rerender(<Detail msg={message(1000, 20000)} />);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Copy current message JSON' }));
    await waitFor(() => expect(copy).toHaveBeenCalledTimes(2));
    expect(JSON.parse(copy.mock.calls.at(-1)![0])).toMatchObject({
      timestampMs: 19000,
      fields: [{ kind: 'number', key: 'hlog.imu.acc[0]', value: 999 }, {}, {}, {}, {}]
    });
  });

  it('uses the paused inspector snapshot for copies and chart navigation', async () => {
    const state = useSessionStore.getState();
    state.applyDecodedMessages([message()]);
    render(<><ContextMenuHost /><GenericDecodedMessagesPanel sessionId="s" /></>);
    fireEvent.click(screen.getByRole('button', { name: 'Pause' }));
    act(() => state.applyDecodedMessages([message(999, 19000)]));
    openField(); fireEvent.click(screen.getByRole('menuitem', { name: 'Copy value' }));
    await waitFor(() => expect(copy).toHaveBeenLastCalledWith('12.5'));
    openField(); fireEvent.click(screen.getByRole('menuitem', { name: 'Add to chart…' }));
    expect(screen.getByRole('dialog').textContent).toContain('hlog.imu.acc[0]');
    fireEvent.click(screen.getByRole('button', { name: 'New chart' }));
    const chart = useSessionStore.getState().plotUiBySession.s.charts[0];
    expect(chart.selectedChannelKeys).toEqual(['hlog.imu.acc.1']);
    expect(chart.viewState.x!.min).toBeLessThan(5);
    expect(chart.viewState.x!.max).toBeLessThan(19);
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
