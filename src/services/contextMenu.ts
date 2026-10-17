import { useContextMenuStore, type ContextMenuItem } from '../store/useContextMenuStore';

interface MenuEvent {
  clientX: number;
  clientY: number;
  preventDefault: () => void;
  stopPropagation: () => void;
}

export function openContextMenu(
  event: MenuEvent, owner: HTMLElement, items: ContextMenuItem[], preserveFocus = false,
): string {
  event.preventDefault();
  event.stopPropagation();
  const rect = owner.getBoundingClientRect();
  const keyboard = event.clientX === 0 && event.clientY === 0;
  const selection = preserveFocus ? null : window.getSelection();
  const id = crypto.randomUUID();
  useContextMenuStore.getState().open({
    id,
    x: keyboard ? rect.left + 12 : event.clientX,
    y: keyboard ? rect.top + Math.min(rect.height, 24) : event.clientY,
    owner,
    returnFocus: document.activeElement instanceof HTMLElement ? document.activeElement : null,
    preserveFocus,
    selection: selection ? Array.from({ length: selection.rangeCount }, (_, index) => selection.getRangeAt(index).cloneRange()) : [],
    items,
  });
  return id;
}

export function copyText(text: string): Promise<void> {
  return navigator.clipboard.writeText(text);
}
