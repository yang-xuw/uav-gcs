import Px4ShellPanel from '@src/components/session/mavlink/px4/Px4ShellPanel';
import OverviewToolActions from '@src/components/session/mavlink/common/flight/OverviewToolActions';
import type { MavlinkShellOutput } from '@src/models/session';
import { initialSessionState } from '@src/store/session/initialState';
import { useSessionStore } from '@src/store/useSessionStore';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { StrictMode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { px4Heartbeat } from '../../../../fixtures/sessionContracts.generated';

const send = vi.hoisted(() => vi.fn());
vi.mock('@src/services/SessionBridge', () => ({ sendSessionProtocolCommand: send }));
vi.mock('@src/components/session/terminal/TerminalView', () => ({
  default: ({ enabled, items, onInput, onError }: {
    enabled: boolean; items: MavlinkShellOutput[]; onInput: (bytes: number[]) => Promise<void>; onError: (error: unknown) => void;
  }) => <div>
      <button disabled={!enabled} onClick={() => { void onInput([13]).catch(onError); }}>Type Enter</button>
      <pre data-testid="shell-output">{new TextDecoder().decode(Uint8Array.from(items.flatMap(item => item.data)))}</pre>
    </div>,
}));

function heartbeat(systemId = 7, peerId?: string, autopilot: string | null = 'MAV_AUTOPILOT_PX4') {
  useSessionStore.getState().applyDecodedMessages([{
    sessionId: 's', peerId, messageKey: `heartbeat:${peerId}:${systemId}`, messageName: 'HEARTBEAT', timestampMs: 100,
    fields: autopilot === null ? [] : [{ kind: 'string', key: 'autopilot', value: autopilot }],
    meta: { systemId, componentId: 1, messageId: 0, packetSequence: 1 },
  }]);
}
const peers = ['p1', 'p2'].map(peerId => ({ peerId, peerAddr: peerId, connected: true, connectedAtMs: 0, rxBytes: 1, txBytes: 0 }));
const commands = () => send.mock.calls.map(([request]) => request);
const opened = () => commands().filter(request => request.commandId === 'mavlink.shell.open');
const output = (shellId: string, text: string, sequence = 1) => useSessionStore.getState().applyMavlinkShellOutput([
  { sessionId: 's', shellId, sequence, data: Array.from(new TextEncoder().encode(text)) },
]);

beforeEach(() => {
  send.mockReset().mockResolvedValue(undefined);
  useSessionStore.setState({ ...initialSessionState });
  useSessionStore.getState().addSession({
    id: 's',
    name: 'PX4',
    parser: { id: 'mavlink' },
    transport: { kind: 'serial', port: 'USB', baudRate: 115200 },
  });
  useSessionStore.setState({ sessionStatusById: { s: 'connected' }, sessionGenerationById: { s: 1 } });
});

describe('PX4 Shell panel', () => {
  it('opens NSH when the Rust-decoded PX4 heartbeat replaces an unidentified heartbeat', async () => {
    heartbeat(7, undefined, null);
    render(<Px4ShellPanel sessionId="s" />);
    expect(send).not.toHaveBeenCalled();
    await act(async () => useSessionStore.getState().applyDecodedMessages([px4Heartbeat]));
    expect(opened()).toHaveLength(1);
    expect(opened()[0]).toMatchObject({ sessionId: 's', generation: 1, payload: { systemId: 7, componentId: 1 } });
    expect(useSessionStore.getState().mavlinkProtocolStatsBySession.s.sources['local:7/1'].heartbeat).toMatchObject({
      autopilot: 'MAV_AUTOPILOT_PX4', vehicleType: 'MAV_TYPE_QUADROTOR', systemStatus: 'MAV_STATE_STANDBY',
    });
    act(() => output(opened()[0].payload.shellId, 'nsh> '));
    expect(screen.getByTestId('shell-output').textContent).toBe('nsh> ');
    expect((screen.getByRole('button', { name: 'Type Enter' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it.each([null, 'MAV_AUTOPILOT_INVALID', '8'])('waits instead of rejecting PX4 when autopilot identification is %s', autopilot => {
    heartbeat(7, undefined, autopilot);
    render(<Px4ShellPanel sessionId="s" />);
    expect(screen.getByText('Waiting for a PX4 heartbeat…')).toBeTruthy();
    expect(send).not.toHaveBeenCalled();
  });

  it.each(['MAV_AUTOPILOT_ARDUPILOTMEGA', '3'])('keeps NSH unavailable for an identified non-PX4 autopilot: %s', autopilot => {
    heartbeat(7, undefined, autopilot);
    render(<Px4ShellPanel sessionId="s" />);
    expect(screen.getByText('NSH is available for PX4 flight controllers.')).toBeTruthy();
    expect(send).not.toHaveBeenCalled();
  });
  it('holds early output until terminal input is ready to answer device control requests', async () => {
    heartbeat();
    let finish!: () => void;
    send.mockReturnValueOnce(new Promise<void>(resolve => { finish = resolve; }));
    render(<Px4ShellPanel sessionId="s" />);
    await act(async () => {});
    act(() => output(opened()[0].payload.shellId, 'nsh> '));
    expect(screen.getByTestId('shell-output').textContent).toBe('');
    await act(async () => finish());
    expect(screen.getByTestId('shell-output').textContent).toBe('nsh> ');
    expect((screen.getByRole('button', { name: 'Type Enter' }) as HTMLButtonElement).disabled).toBe(false);
  });
  it('opens from Overview and hides the live-only entry for files', () => {
    const open = vi.fn();
    heartbeat();
    render(<OverviewToolActions sessionId="s" onOpenPanel={open} />);
    fireEvent.click(screen.getByRole('button', { name: 'Parameters' }));
    expect(open).toHaveBeenCalledWith('mavlink-params');
    expect(screen.queryByRole('button', { name: 'Actuator' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Shell' }));
    expect(open).toHaveBeenCalledWith('mavlink-shell');
    act(() => useSessionStore.setState(state => ({ sessionsById: {
      ...state.sessionsById, s: { ...state.sessionsById.s, transport: { kind: 'file', path: '/tmp/recording.ugs', readOnly: true } },
    } })));
    expect(screen.queryByRole('button', { name: 'Shell' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Actuator' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Parameters' })).toBeTruthy();
  });

  it('waits for PX4, opens once under StrictMode, renders every output chunk and sends Enter as LF', async () => {
    const { unmount } = render(<StrictMode><Px4ShellPanel sessionId="s" /></StrictMode>);
    expect(screen.getByText('Waiting for a PX4 heartbeat…')).toBeTruthy();
    expect(send).not.toHaveBeenCalled();
    await act(async () => heartbeat());
    expect(opened()).toHaveLength(1);
    expect(opened()[0]).toMatchObject({ sessionId: 's', generation: 1, payload: { systemId: 7, componentId: 1 } });
    const id = opened()[0].payload.shellId;
    act(() => { output(id, 'nsh'); output(id, '> ', 2); output('old-shell', 'wrong'); });
    expect(screen.getByTestId('shell-output').textContent).toBe('nsh> ');
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Type Enter' })));
    expect(commands().at(-1)).toMatchObject({ commandId: 'mavlink.shell.write', payload: { shellId: id, bytes: [10] } });
    unmount();
    await act(async () => { });
    expect(commands().at(-1)).toMatchObject({ commandId: 'mavlink.shell.close', payload: { shellId: id } });
  });

  it('requires one selected client and closes the old shell before switching to another', async () => {
    useSessionStore.getState().applySessionPeers('s', peers);
    heartbeat(7, 'p1'); heartbeat(9, 'p2');
    render(<Px4ShellPanel sessionId="s" />);
    expect(screen.getByText('Select a client above to open its shell.')).toBeTruthy();
    expect(send).not.toHaveBeenCalled();
    await act(async () => useSessionStore.getState().setSelectedPeer('s', 'p1'));
    const oldId = opened()[0].payload.shellId;
    act(() => output(oldId, 'first> '));
    await act(async () => useSessionStore.getState().setSelectedPeer('s', 'p2'));
    expect(commands().map(request => [request.commandId, request.peerId])).toEqual([
      ['mavlink.shell.open', 'p1'], ['mavlink.shell.close', 'p1'], ['mavlink.shell.open', 'p2'],
    ]);
    expect(opened()[1].payload.systemId).toBe(9);
    act(() => output(oldId, 'late', 2));
    expect(screen.getByTestId('shell-output').textContent).toBe('');
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Type Enter' })));
    expect(commands().at(-1).peerId).toBe('p2');
  });

  it('keeps an opening failure visible and supports a fresh retry', async () => {
    heartbeat();
    send.mockRejectedValueOnce(new Error('Transport closed'));
    render(<Px4ShellPanel sessionId="s" />);
    await act(async () => { });
    expect(screen.getByRole('alert').textContent).toBe('Transport closed');
    expect((screen.getByRole('button', { name: 'Type Enter' }) as HTMLButtonElement).disabled).toBe(true);
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Restart shell' })));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(opened()).toHaveLength(2);
    expect(opened()[0].payload.shellId).not.toBe(opened()[1].payload.shellId);
  });

  it('starts a new shell after reconnecting and never renders the previous connection output', async () => {
    heartbeat();
    render(<Px4ShellPanel sessionId="s" />);
    await act(async () => { });
    const oldId = opened()[0].payload.shellId;
    act(() => output(oldId, 'old> '));
    await act(async () => useSessionStore.getState().applySessionStatus({ sessionId: 's', status: 'idle' }));
    expect(screen.getByText('Connect a MAVLink device to open PX4 NSH.')).toBeTruthy();
    await act(async () => {
      useSessionStore.setState({ sessionGenerationById: { s: 2 } });
      useSessionStore.getState().applySessionStatus({ sessionId: 's', status: 'connecting' });
      useSessionStore.getState().applySessionStatus({ sessionId: 's', status: 'connected' });
      heartbeat();
    });
    expect(opened()).toHaveLength(2);
    expect(opened()[1].generation).toBe(2);
    expect(screen.getByTestId('shell-output').textContent).toBe('');
    expect(commands().some(request => request.commandId === 'mavlink.shell.close')).toBe(false);
  });
});
