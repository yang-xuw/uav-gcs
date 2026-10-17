import RawFrameList from '@src/components/session/RawFrameList';
import ContextMenuHost from '@src/components/ui/ContextMenuHost';
import type { RawFrameEvent } from '@src/models/session';
import { useContextMenuStore } from '@src/store/useContextMenuStore';
import { useToastStore } from '@src/store/useToastStore';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const copy = vi.fn().mockResolvedValue(undefined);
const frame = (id: number, text: string, direction: 'rx' | 'tx' = 'rx'): RawFrameEvent => ({
  sessionId: 's', frameId: `1:${id}`, timestampMs: 1000 + id, direction,
  sizeBytes: text.length, textPreview: text, hexPreview: id === 1 ? '41 42' : '43 44',
  peerId: 'device-source', truncated: false,
});
function Console({ frames, mode = 'text' }: { frames: RawFrameEvent[]; mode?: 'text' | 'hex'; }) {
  return <RawFrameList frames={frames} displayMode={mode} paused autoScroll={false} emptyLabel="No data" />;
}
function select(from: Element, to: Element, start = 0, end = to.textContent!.length) {
  const first = document.createTreeWalker(from, NodeFilter.SHOW_TEXT).nextNode()!;
  const last = document.createTreeWalker(to, NodeFilter.SHOW_TEXT).nextNode()!;
  const range = document.createRange();
  range.setStart(first, start); range.setEnd(last, end);
  window.getSelection()!.removeAllRanges(); window.getSelection()!.addRange(range);
}

beforeEach(() => {
  copy.mockReset().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: copy } });
  vi.stubGlobal('ResizeObserver', class { observe() { } disconnect() { } });
  useContextMenuStore.setState({ menu: null });
  useToastStore.setState({ messages: [] });
  window.getSelection()?.removeAllRanges();
});

describe('Console context menu copying', () => {
  it('copies selected payload across rows without metadata or visual wrap breaks', async () => {
    const { container } = render(<><ContextMenuHost /><Console frames={[frame(1, 'abcdef012345\nnext')]} /></>);
    const cells = container.querySelectorAll('[data-console-payload]');
    expect(cells).toHaveLength(3); // The fallback narrow viewport wraps after eight characters.
    select(cells[0], cells[2], 2, 2);
    fireEvent.contextMenu(cells[0], { clientX: 30, clientY: 40 });
    fireEvent.click(screen.getByRole('menuitem', { name: 'Copy selected data' }));
    await waitFor(() => expect(copy).toHaveBeenCalledWith('cdef012345\nne'));
    const setData = vi.fn();
    fireEvent.copy(cells[0], { clipboardData: { setData } });
    expect(setData).toHaveBeenCalledWith('text/plain', 'cdef012345\nne');
  });

  it('copies the clicked transport frame when a text row combines multiple frames', async () => {
    const { container } = render(<><ContextMenuHost /><Console frames={[frame(1, 'abc'), frame(2, 'DEF\t\r\ntail')]} /></>);
    const part = [...container.querySelectorAll('[data-console-payload] > span')].find(node => node.textContent?.startsWith('DEF'))!;
    fireEvent.contextMenu(part);
    expect((screen.getByRole('menuitem', { name: 'Copy selected data' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Copy current frame' }));
    await waitFor(() => expect(copy).toHaveBeenCalledWith('DEF\t\r\ntail'));
  });

  it('copies the complete pane snapshot including off-screen frames and keeps RX and TX separate', async () => {
    const frames = Array.from({ length: 100 }, (_, index) => frame(index, `row-${index}\r\n`));
    const { container } = render(<><ContextMenuHost /><Console frames={frames} /><Console frames={[frame(200, 'TX only', 'tx')]} /></>);
    const lists = container.querySelectorAll('[tabindex="0"]');
    expect(lists[0].querySelectorAll('[data-console-payload]').length).toBeLessThan(100);
    fireEvent.contextMenu(lists[0]);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Copy all buffered data' }));
    await waitFor(() => expect(copy).toHaveBeenCalledWith(frames.map(item => item.textPreview).join('')));
    fireEvent.contextMenu(lists[1]);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Copy all buffered data' }));
    await waitFor(() => expect(copy).toHaveBeenLastCalledWith('TX only'));
  });

  it('copies hex data and reports clipboard failures without altering the frames', async () => {
    const { container } = render(<><ContextMenuHost /><Console mode="hex" frames={[frame(1, 'AB'), frame(2, 'CD')]} /></>);
    const cells = container.querySelectorAll('[data-console-payload]');
    select(cells[0], cells[1]);
    fireEvent.contextMenu(cells[0]);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Copy selected data' }));
    await waitFor(() => expect(copy).toHaveBeenCalledWith('41 42\n43 44'));
    copy.mockRejectedValueOnce(new Error('Clipboard unavailable'));
    fireEvent.contextMenu(cells[0]);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Copy current frame' }));
    await waitFor(() => expect(useToastStore.getState().messages.at(-1)?.message).toBe('Clipboard unavailable'));
    expect(container.querySelectorAll('[data-console-payload]')).toHaveLength(2);
  });

  it('closes the menu when its Console is removed', async () => {
    const { container, rerender } = render(<><ContextMenuHost /><Console frames={[frame(1, 'AB')]} /></>);
    fireEvent.contextMenu(container.querySelector('[data-console-payload]')!);
    expect(screen.getByRole('menu')).toBeTruthy();
    await act(async () => rerender(<ContextMenuHost />));
    expect(screen.queryByRole('menu')).toBeNull();
  });
});
