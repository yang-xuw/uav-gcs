import ContextMenuHost from '@src/components/ui/ContextMenuHost';
import { openContextMenu } from '@src/services/contextMenu';
import { useContextMenuStore } from '@src/store/useContextMenuStore';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const copy = vi.fn().mockResolvedValue(undefined);
const paste = vi.fn().mockResolvedValue('pasted');
const edit = vi.fn().mockReturnValue(true);
beforeEach(() => {
  useContextMenuStore.setState({ menu: null });
  copy.mockClear(); paste.mockReset().mockResolvedValue('pasted'); edit.mockClear();
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: copy, readText: paste } });
  Object.defineProperty(document, 'execCommand', { configurable: true, value: edit });
  Object.defineProperty(document, 'queryCommandEnabled', { configurable: true, value: () => true });
  window.getSelection()?.removeAllRanges();
});

describe('application context menu', () => {
  it('suppresses the browser menu on blank space and disabled controls', () => {
    render(<><ContextMenuHost /><div>Blank area</div><input disabled aria-label="Disabled" /></>);
    expect(fireEvent.contextMenu(screen.getByText('Blank area'))).toBe(false);
    expect(screen.queryByRole('menu')).toBeNull();
    expect(fireEvent.contextMenu(screen.getByLabelText('Disabled'))).toBe(false);
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('keeps input focus and selection while exposing editing actions', async () => {
    const blur = vi.fn();
    render(<><ContextMenuHost /><textarea aria-label="Editor" defaultValue="hello world" onBlur={blur} /></>);
    const input = screen.getByLabelText('Editor') as HTMLTextAreaElement;
    input.focus(); input.setSelectionRange(0, 5);
    fireEvent.contextMenu(input, { clientX: 50, clientY: 60 });
    expect(blur).not.toHaveBeenCalled();
    expect(screen.getAllByRole('menuitem').map(item => item.textContent)).toEqual(['Undo', 'Redo', 'Cut', 'Copy', 'Paste', 'Select all']);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Copy' }));
    await waitFor(() => expect(copy).toHaveBeenCalledWith('hello'));
    fireEvent.contextMenu(input);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Paste' }));
    await waitFor(() => expect(edit).toHaveBeenCalledWith('insertText', false, 'pasted'));
    expect(input.selectionStart).toBe(0); expect(input.selectionEnd).toBe(5);
    fireEvent.contextMenu(input);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Undo' }));
    expect(edit).toHaveBeenLastCalledWith('undo', false, undefined);
    fireEvent.contextMenu(input);
    fireEvent.keyDown(input, { key: 'a', ctrlKey: true });
    expect(input.selectionEnd).toBe(input.value.length);
  });

  it('allows copying read-only text while disabling edits', async () => {
    render(<><ContextMenuHost /><input aria-label="Read only" value="keep" readOnly /></>);
    const input = screen.getByLabelText('Read only') as HTMLInputElement;
    input.focus(); input.select(); fireEvent.contextMenu(input);
    for (const name of ['Undo', 'Redo', 'Cut', 'Paste']) expect((screen.getByRole('menuitem', { name }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Copy' }));
    await waitFor(() => expect(copy).toHaveBeenCalledWith('keep'));
    expect(edit).not.toHaveBeenCalled();
  });

  it('does not paste a delayed clipboard result into an input changed since opening the menu', async () => {
    let finish!: (value: string) => void;
    paste.mockReturnValueOnce(new Promise<string>(resolve => { finish = resolve; }));
    render(<><ContextMenuHost /><textarea aria-label="Editor" defaultValue="original" /></>);
    const input = screen.getByLabelText('Editor') as HTMLTextAreaElement;
    input.focus(); fireEvent.contextMenu(input);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Paste' }));
    input.value = 'new draft';
    await act(async () => finish('late value'));
    expect(edit).not.toHaveBeenCalled();
  });

  it('supports keyboard navigation, skips disabled actions and dismisses without closing the parent', () => {
    const action = vi.fn();
    const escape = vi.fn();
    render(<><ContextMenuHost /><div onKeyDown={escape}><button onContextMenu={event => openContextMenu(event, event.currentTarget, [
      { id: 'disabled', label: 'Unavailable', disabled: true, action },
      { id: 'first', label: 'First', action }, { id: 'last', label: 'Last', action },
    ])}>Open</button></div></>);
    const button = screen.getByRole('button', { name: 'Open' });
    button.focus(); fireEvent.contextMenu(button);
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'End' });
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Enter' });
    expect(action).toHaveBeenCalledOnce();
    expect(document.activeElement).toBe(button);
    fireEvent.contextMenu(button);
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
    expect(escape).not.toHaveBeenCalled();
    fireEvent.contextMenu(button);
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole('menu')).toBeNull();
    fireEvent.contextMenu(button);
    fireEvent.scroll(window);
    expect(screen.queryByRole('menu')).toBeNull();
  });
});
