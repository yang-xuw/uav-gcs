import { FitAddon } from '@xterm/addon-fit';
import { Terminal } from '@xterm/xterm';
import '@xterm/xterm/css/xterm.css';
import { Trash2 } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef } from 'react';
import { copyText, openContextMenu } from '../../../services/contextMenu';
import { readMonoFontFamily } from '../../../services/theme';

interface Props<T> {
  streamKey: string;
  enabled: boolean;
  items: { readonly length: number; at(index: number): T | undefined; };
  itemId: (item: T) => string;
  itemBytes: (item: T) => Uint8Array;
  onInput: (bytes: number[]) => Promise<void>;
  onError: (error: unknown) => void;
  convertEol?: boolean;
}

/** Each source owns its terminal, output cursor and input queue. */
export default function TerminalView<T>({ streamKey, enabled, items, itemId, itemBytes, onInput, onError, convertEol = false }: Props<T>) {
  const containerRef = useRef<HTMLDivElement>(null);
  const instanceRef = useRef<{ terminal: Terminal; lastId: string | null; setEnabled: (enabled: boolean) => void; } | null>(null);
  const inputRef = useRef({ streamKey, enabled, onInput, onError, epoch: 0 });
  useLayoutEffect(() => {
    const previous = inputRef.current;
    const changed = previous.streamKey !== streamKey || previous.enabled !== enabled;
    inputRef.current = { streamKey, enabled, onInput, onError, epoch: previous.epoch + Number(changed) };
  }, [streamKey, enabled, onInput, onError]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const terminal = new Terminal({
      allowProposedApi: false, convertEol, cursorBlink: true, cursorStyle: 'block',
      disableStdin: !inputRef.current.enabled, drawBoldTextInBrightColors: true,
      fontFamily: readMonoFontFamily(), fontSize: 13, lineHeight: 1.15, scrollback: 10_000,
      theme: {
        background: '#020617', foreground: '#cbd5e1', cursor: '#34d399', cursorAccent: '#020617',
        selectionBackground: '#164e63aa', black: '#0f172a', red: '#fb7185', green: '#34d399',
        yellow: '#fbbf24', blue: '#38bdf8', magenta: '#c084fc', cyan: '#22d3ee', white: '#e2e8f0',
        brightBlack: '#64748b', brightRed: '#fda4af', brightGreen: '#6ee7b7', brightYellow: '#fde68a',
        brightBlue: '#7dd3fc', brightMagenta: '#d8b4fe', brightCyan: '#67e8f9', brightWhite: '#f8fafc',
      },
    });
    const fitAddon = new FitAddon();
    terminal.loadAddon(fitAddon);
    terminal.open(container);
    instanceRef.current = {
      terminal, lastId: null, setEnabled: active => {
        terminal.options.disableStdin = !active;
        if (active) terminal.focus();
      }
    };
    let disposed = false;
    let queue = Promise.resolve();
    let animationFrame = 0;
    const scheduleFit = () => {
      window.cancelAnimationFrame(animationFrame);
      animationFrame = window.requestAnimationFrame(() => {
        if (disposed || !container.clientWidth || !container.clientHeight) return;
        fitAddon.fit();
      });
    };
    scheduleFit();
    const resizeObserver = new ResizeObserver(scheduleFit);
    resizeObserver.observe(container);
    const inputDisposable = terminal.onData(data => {
      const input = inputRef.current;
      if (disposed || !input.enabled || input.streamKey !== streamKey || !data.length) return;
      const bytes = Array.from(new TextEncoder().encode(data));
      const isCurrent = () => !disposed && inputRef.current.enabled && inputRef.current.epoch === input.epoch;
      queue = queue.then(async () => {
        if (isCurrent()) await input.onInput(bytes);
      }).catch((error: unknown) => { if (isCurrent()) input.onError(error); });
    });
    return () => {
      disposed = true;
      window.cancelAnimationFrame(animationFrame);
      resizeObserver.disconnect();
      inputDisposable.dispose();
      terminal.dispose();
      instanceRef.current = null;
    };
  }, [streamKey, convertEol]);

  useEffect(() => {
    instanceRef.current?.setEnabled(enabled);
  }, [enabled, streamKey, convertEol]);

  useEffect(() => {
    const instance = instanceRef.current;
    if (!instance) return;
    // IDs are opaque (for example "generation:sequence"), not decimal counters.
    // If the cursor was evicted, render all remaining items in their original order.
    let previous = -1;
    if (instance.lastId !== null) {
      previous = items.length - 1;
      while (previous >= 0 && itemId(items.at(previous)!) !== instance.lastId) previous--;
    }
    for (let index = previous + 1; index < items.length; index++) {
      const item = items.at(index)!;
      instance.terminal.write(itemBytes(item));
      instance.lastId = itemId(item);
    }
  }, [items, itemId, itemBytes, streamKey, convertEol]);

  return <div className="relative h-full min-h-0 bg-slate-950">
    <div ref={containerRef} className="h-full w-full px-3 py-2" aria-label="Terminal"
      onContextMenuCapture={event => {
        const instance = instanceRef.current;
        if (!instance) return;
        const text = instance.terminal.getSelection();
        openContextMenu(event, event.currentTarget, [
          { id: 'copy', label: 'Copy', disabled: !text, action: () => copyText(text) },
          {
            id: 'paste', label: 'Paste', disabled: !enabled,
            action: async () => {
              const text = await navigator.clipboard.readText();
              if (instanceRef.current === instance && inputRef.current.enabled) {
                instance.terminal.paste(text);
                instance.terminal.focus();
              }
            },
          },
          { id: 'select-all', label: 'Select all', action: () => { if (instanceRef.current === instance) instance.terminal.selectAll(); } },
        ], true);
      }} />
    <button type="button" aria-label="Clear terminal" title="Clear terminal"
      onClick={() => { instanceRef.current?.terminal.clear(); instanceRef.current?.terminal.focus(); }}
      className="absolute right-4 top-3 z-10 flex h-7 w-7 items-center justify-center rounded border border-slate-700/80 bg-slate-900/90 text-slate-500 shadow transition-colors hover:border-slate-600 hover:text-slate-200">
      <Trash2 size={13} />
    </button>
  </div>;
}
