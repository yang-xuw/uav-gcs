import type { ContextMenuItem } from '../store/useContextMenuStore';
import { copyText } from './contextMenu';

type TextControl = HTMLInputElement | HTMLTextAreaElement;
type Editor = TextControl | HTMLElement;

export function contextMenuEditor(target: Element): Editor | null {
  const element = target.closest<HTMLElement>('input, textarea, [contenteditable]');
  if (element instanceof HTMLTextAreaElement) return element;
  if (element instanceof HTMLInputElement) {
    return ['text', 'search', 'url', 'tel', 'email', 'password', 'number'].includes(element.type) ? element : null;
  }
  return element?.isContentEditable ? element : null;
}

function isControl(editor: Editor): editor is TextControl {
  return editor instanceof HTMLInputElement || editor instanceof HTMLTextAreaElement;
}

function writable(editor: Editor): boolean {
  return editor.isConnected && (isControl(editor) ? !editor.disabled && !editor.readOnly : editor.isContentEditable);
}

/** Native editing commands preserve the browser's undo history and input validation. */
function edit(command: string, value?: string): void {
  if (!document.execCommand(command, false, value)) {
    throw new Error('This editing action is unavailable in the current field.');
  }
}

export function inputContextMenu(editor: Editor): ContextMenuItem[] {
  if (isControl(editor) && editor.disabled) return [];
  editor.focus({ preventScroll: true });
  const value = isControl(editor) ? editor.value : editor.textContent;
  const start = isControl(editor) ? editor.selectionStart : null;
  const end = isControl(editor) ? editor.selectionEnd : null;
  const selection = window.getSelection();
  const ranges = selection ? Array.from({ length: selection.rangeCount }, (_, i) => selection.getRangeAt(i).cloneRange()) : [];
  const text = isControl(editor) && start !== null && end !== null
    ? editor.value.slice(start, end) : selection?.toString() ?? '';
  const password = editor instanceof HTMLInputElement && editor.type === 'password';
  const editable = writable(editor);
  const supported = (command: string) => document.queryCommandEnabled?.(command) ?? false;
  const restore = () => {
    if (!editor.isConnected) return false;
    editor.focus({ preventScroll: true });
    if (isControl(editor) && start !== null && end !== null) editor.setSelectionRange(start, end);
    else if (selection && ranges.length) {
      selection.removeAllRanges();
      ranges.forEach(range => selection.addRange(range));
    }
    return true;
  };
  const unchanged = () => (isControl(editor) ? editor.value : editor.textContent) === value;
  const run = (command: string) => {
    if (writable(editor) && unchanged() && restore()) edit(command);
  };
  return [
    { id: 'undo', label: 'Undo', disabled: !editable || !supported('undo'), action: () => run('undo') },
    { id: 'redo', label: 'Redo', disabled: !editable || !supported('redo'), action: () => run('redo') },
    {
      id: 'cut', label: 'Cut', separatorBefore: true, disabled: !editable || password || !text,
      action: async () => {
        await copyText(text);
        if (document.activeElement === editor) run('delete');
      },
    },
    { id: 'copy', label: 'Copy', disabled: password || !text, action: () => copyText(text) },
    {
      id: 'paste', label: 'Paste', disabled: !editable,
      action: async () => {
        if (!writable(editor) || !restore()) return;
        const text = await navigator.clipboard.readText();
        // A delayed clipboard response must not write into a closed or changed editor.
        if (writable(editor) && unchanged() && document.activeElement === editor && restore()) edit('insertText', text);
      },
    },
    {
      id: 'select-all', label: 'Select all', separatorBefore: true, disabled: !value,
      action: () => {
        if (!restore()) return;
        if (isControl(editor)) editor.select();
        else {
          const range = document.createRange();
          range.selectNodeContents(editor);
          selection?.removeAllRanges();
          selection?.addRange(range);
        }
      },
    },
  ];
}
