import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { copyText, openContextMenu } from '../../services/contextMenu';
import { contextMenuEditor, inputContextMenu } from '../../services/inputContextMenu';
import { useContextMenuStore, type ContextMenu, type ContextMenuItem } from '../../store/useContextMenuStore';
import { showToast } from '../../store/useToastStore';

function MenuPopup({ menu }: { menu: ContextMenu; }) {
  const ref = useRef<HTMLDivElement>(null);
  const [highlighted, setActive] = useState(() => menu.items.findIndex(item => !item.disabled));
  const active = menu.items[highlighted] && !menu.items[highlighted].disabled
    ? highlighted : menu.items.findIndex(item => !item.disabled);
  const [position, setPosition] = useState({ left: menu.x, top: menu.y });
  const close = (restoreFocus = true) => {
    if (useContextMenuStore.getState().menu !== menu) return;
    useContextMenuStore.getState().close();
    if (restoreFocus && menu.returnFocus?.isConnected) menu.returnFocus.focus({ preventScroll: true });
    if (restoreFocus && menu.selection.length && menu.selection.every(range => range.startContainer.isConnected && range.endContainer.isConnected)) {
      const selection = window.getSelection();
      selection?.removeAllRanges();
      menu.selection.forEach(range => selection?.addRange(range));
    }
  };
  const run = (item: ContextMenuItem) => {
    if (item.disabled) return;
    close();
    if (!menu.owner.isConnected) return;
    const failed = (error: unknown) => showToast({
      tone: 'error', title: `Could not ${item.label.toLowerCase()}`,
      message: error instanceof Error ? error.message : String(error),
    });
    try {
      void Promise.resolve(item.action()).catch(failed);
    } catch (error) {
      failed(error);
    }
  };

  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const rect = element.getBoundingClientRect();
    setPosition({
      left: Math.max(8, Math.min(menu.x, window.innerWidth - rect.width - 8)),
      top: Math.max(8, Math.min(menu.y, window.innerHeight - rect.height - 8)),
    });
    if (!menu.preserveFocus) element.focus({ preventScroll: true });
  }, [menu]);

  useEffect(() => {
    const dismiss = () => close(false);
    if (!menu.owner.isConnected) { dismiss(); return; }
    const inside = (target: EventTarget | null) => target instanceof Node && ref.current?.contains(target);
    const pointer = (event: PointerEvent) => { if (!inside(event.target)) dismiss(); };
    const scroll = (event: Event) => { if (!inside(event.target)) dismiss(); };
    const key = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && !event.altKey) {
        const commands: Record<string, string> = { c: 'copy', x: 'cut', v: 'paste', a: 'select-all', z: event.shiftKey ? 'redo' : 'undo', y: 'redo' };
        const command = commands[event.key.toLowerCase()];
        const item = menu.items.find(candidate => candidate.id === command || (command === 'copy' && candidate.id === 'copy-selection'));
        if (item) {
          event.preventDefault(); event.stopPropagation(); run(item); return;
        }
      }
      if (event.key === 'Escape') {
        event.preventDefault(); event.stopPropagation(); close();
      } else if (event.key === 'Tab') {
        close();
      } else if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
        event.preventDefault(); event.stopPropagation();
        const enabled = menu.items.flatMap((item, index) => item.disabled ? [] : [index]);
        if (!enabled.length) return;
        const current = enabled.indexOf(active);
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? enabled.length - 1
          : (current + (event.key === 'ArrowDown' ? 1 : -1) + enabled.length) % enabled.length;
        setActive(enabled[next]);
        ref.current?.querySelector(`[data-menu-index="${enabled[next]}"]`)?.scrollIntoView?.({ block: 'nearest' });
      } else if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault(); event.stopPropagation();
        if (active >= 0) run(menu.items[active]);
      } else if (event.key.length === 1) {
        close();
      }
    };
    const observer = new MutationObserver(() => { if (!menu.owner.isConnected) dismiss(); });
    observer.observe(document.body, { childList: true, subtree: true });
    document.addEventListener('pointerdown', pointer, true);
    window.addEventListener('scroll', scroll, true);
    window.addEventListener('resize', dismiss);
    window.addEventListener('blur', dismiss);
    window.addEventListener('keydown', key, true);
    return () => {
      observer.disconnect();
      document.removeEventListener('pointerdown', pointer, true);
      window.removeEventListener('scroll', scroll, true);
      window.removeEventListener('resize', dismiss);
      window.removeEventListener('blur', dismiss);
      window.removeEventListener('keydown', key, true);
    };
  });

  return createPortal(
    <div ref={ref} role="menu" aria-label="Context menu" tabIndex={-1}
      aria-activedescendant={active < 0 ? undefined : `context-menu-item-${active}`}
      style={position} onMouseDown={event => event.preventDefault()} onContextMenu={event => { event.preventDefault(); event.stopPropagation(); }}
      className="plot-scrollbar fixed z-[12000] min-w-52 max-w-[calc(100vw-16px)] max-h-[calc(100vh-16px)] select-none overflow-y-auto rounded-md border border-slate-700 bg-slate-900 p-1 text-xs text-slate-200 shadow-xl outline-none">
      {menu.items.map((item, index) => <div key={item.id}>
        {item.separatorBefore && <div role="separator" className="my-1 border-t border-slate-700" />}
        <button type="button" role="menuitem" id={`context-menu-item-${index}`} data-menu-index={index}
          tabIndex={-1} disabled={item.disabled} onMouseEnter={() => { if (!item.disabled) setActive(index); }} onClick={() => run(item)}
          className={`block w-full rounded px-3 py-2 text-left disabled:text-slate-600 ${index === active && !item.disabled ? 'bg-slate-700 text-slate-100' : ''}`}>
          {item.label}
        </button>
      </div>)}
    </div>, document.body,
  );
}

export default function ContextMenuHost() {
  const menu = useContextMenuStore(state => state.menu);
  useEffect(() => {
    const handle = (event: MouseEvent) => {
      if (event.defaultPrevented) return;
      event.preventDefault();
      useContextMenuStore.getState().close();
      if (!(event.target instanceof HTMLElement)) return;
      const editor = contextMenuEditor(event.target);
      if (editor) {
        const items = inputContextMenu(editor);
        if (items.length) openContextMenu(event, editor, items, true);
        return;
      }
      const selection = window.getSelection();
      const text = selection?.toString() ?? '';
      if (text && selection?.containsNode(event.target, true)) {
        openContextMenu(event, event.target, [{ id: 'copy', label: 'Copy', action: () => copyText(text) }]);
      }
    };
    document.addEventListener('contextmenu', handle);
    return () => {
      document.removeEventListener('contextmenu', handle);
      useContextMenuStore.getState().close();
    };
  }, []);
  return menu ? <MenuPopup key={menu.id} menu={menu} /> : null;
}
