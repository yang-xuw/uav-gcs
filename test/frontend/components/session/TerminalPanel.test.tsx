import TerminalPanel from '@src/components/session/TerminalPanel';
import ContextMenuHost from '@src/components/ui/ContextMenuHost';
import type { RawFrameEvent } from '@src/models/session';
import { initialSessionState } from '@src/store/session/initialState';
import { useSessionStore } from '@src/store/useSessionStore';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
  class MockTerminal {
    options: { disableStdin?: boolean; };
    input: (data: string) => void = () => { };
    write = vi.fn();
    dispose = vi.fn();
    clear = vi.fn();
    reset = vi.fn();
    focus = vi.fn();
    loadAddon = vi.fn();
    open = vi.fn();
    getSelection = vi.fn(() => 'terminal output');
    paste = vi.fn((data: string) => this.input(data));
    selectAll = vi.fn();
    constructor(options: { disableStdin?: boolean; }) { this.options = options; instances.push(this); }
    onData(callback: (data: string) => void) { this.input = callback; return { dispose: vi.fn() }; }
  }
  const instances: MockTerminal[] = [];
  return { instances, Terminal: MockTerminal, send: vi.fn() };
});
vi.mock('@xterm/xterm', () => ({ Terminal: mocks.Terminal }));
vi.mock('@xterm/addon-fit', () => ({ FitAddon: class { fit = vi.fn(); dispose = vi.fn(); } }));
vi.mock('@src/services/SessionBridge', () => ({ sendSessionBytes: mocks.send }));

const frame = (frameId: string, hexPreview: string): RawFrameEvent => ({
  sessionId: 'a', frameId, hexPreview, timestampMs: 100, direction: 'rx',
  sizeBytes: hexPreview.split(' ').length, textPreview: null, truncated: false,
});
const current = () => mocks.instances.at(-1)!;

describe('TerminalPanel stream lifetime', () => {
  beforeEach(() => {
    mocks.instances.length = 0;
    mocks.send.mockReset().mockResolvedValue(undefined);
    vi.stubGlobal('ResizeObserver', class { observe() { } disconnect() { } });
    useSessionStore.setState({ ...initialSessionState });
    for (const id of ['a', 'b']) {
      useSessionStore.getState().addSession({ id, name: id, parser: { id: 'raw' }, transport: { kind: 'serial', port: id, baudRate: 115200 } });
      useSessionStore.getState().applySessionStatus({ sessionId: id, status: 'connected' });
    }
  });

  it('renders every generation:sequence frame once, including fragmented UTF-8 and ANSI bytes', () => {
    useSessionStore.setState({ rawFramesBySession: { a: [frame('42:1', '1b 5b 32 4a')] } });
    render(<TerminalPanel sessionId="a" />);
    act(() => useSessionStore.setState({ rawFramesBySession: { a: [frame('42:1', '1b 5b 32 4a'), frame('42:2', 'e4 bd'), frame('42:3', 'a0 3e 20')] } }));
    expect(current().write.mock.calls.map(([bytes]) => [...bytes])).toEqual([[27, 91, 50, 74], [228, 189], [160, 62, 32]]);
  });

  it('keeps input enabled when switching between two connected sessions', async () => {
    const { rerender } = render(<TerminalPanel sessionId="a" />);
    const first = current();
    rerender(<TerminalPanel sessionId="b" />);
    expect(first.dispose).toHaveBeenCalledOnce();
    expect(current().options.disableStdin).toBe(false);
    await act(async () => current().input('\r'));
    expect(mocks.send).toHaveBeenCalledWith('b', [13]);
  });

  it('drops queued keystrokes and late errors from the old connection', async () => {
    let reject!: (error: Error) => void;
    mocks.send.mockReturnValueOnce(new Promise<void>((_, fail) => { reject = fail; }));
    const { rerender } = render(<TerminalPanel sessionId="a" />);
    await act(async () => current().input('a'));
    act(() => current().input('\r'));
    rerender(<TerminalPanel sessionId="b" />);
    await act(async () => { reject(new Error('old port closed')); });
    expect(mocks.send).toHaveBeenCalledTimes(1);
    expect(useSessionStore.getState().workspaceErrorsBySession).toEqual({});
    await act(async () => current().input('b'));
    expect(mocks.send).toHaveBeenLastCalledWith('b', [98]);
  });

  it('reenables input after reconnecting without replaying old generation data', async () => {
    const { unmount } = render(<TerminalPanel sessionId="a" />);
    act(() => useSessionStore.getState().applySessionStatus({ sessionId: 'a', status: 'idle' }));
    await act(async () => current().input('x'));
    expect(mocks.send).not.toHaveBeenCalled();
    act(() => {
      useSessionStore.setState({ sessionGenerationById: { a: 99 } });
      useSessionStore.getState().applySessionStatus({ sessionId: 'a', status: 'connecting' });
      useSessionStore.getState().applySessionStatus({ sessionId: 'a', status: 'connected' });
    });
    expect(current().options.disableStdin).toBe(false);
    await act(async () => current().input('\r'));
    expect(mocks.send).toHaveBeenCalledWith('a', [13]);
    const terminal = current();
    unmount();
    expect(terminal.dispose).toHaveBeenCalledOnce();
  });

  it('keeps terminal copy and paste available and discards a paste from an old session', async () => {
    let finish!: (value: string) => void;
    const writeText = vi.fn().mockResolvedValue(undefined);
    const readText = vi.fn().mockResolvedValueOnce('help\r')
      .mockReturnValueOnce(new Promise<string>(resolve => { finish = resolve; }));
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText, readText } });
    const { rerender } = render(<><ContextMenuHost /><TerminalPanel sessionId="a" /></>);
    fireEvent.contextMenu(screen.getByLabelText('Terminal'));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Copy' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('terminal output'));
    fireEvent.contextMenu(screen.getByLabelText('Terminal'));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Paste' }));
    await waitFor(() => expect(mocks.send).toHaveBeenCalledWith('a', [104, 101, 108, 112, 13]));
    const oldTerminal = current();
    fireEvent.contextMenu(screen.getByLabelText('Terminal'));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Paste' }));
    rerender(<><ContextMenuHost /><TerminalPanel sessionId="b" /></>);
    await act(async () => finish('late command\r'));
    expect(oldTerminal.paste).toHaveBeenCalledTimes(1);
    expect(current().paste).not.toHaveBeenCalled();
  });
});
