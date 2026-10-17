import {
  Check,
  ChevronDown,
  LoaderCircle,
  Move,
  Pause,
  Play,
  RotateCcw,
  Settings2,
  ZoomIn,
} from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import type { PlotMessageOption } from '../../../models/plot';
import AnchoredPopover from '../../ui/AnchoredPopover';
import PlotChartSettings, { type PlotChartSettingsProps } from './PlotChartSettings';

interface Props extends PlotChartSettingsProps {
  messageOptions: PlotMessageOption[];
  selectedMessage: PlotMessageOption | null;
  selectionError: string | null;
  indexedQueryError: string | null;
  indexedQueryLoading: boolean;
  indexedSource: boolean;
  handleFieldStripWheel: (event: React.WheelEvent<HTMLDivElement>) => void;
  toggleField: (key: string) => void;
  handleResetZoom: () => void;
  togglePause: () => void;
  toggleDragMode: () => void;
  onMessageChange: (messageName: string) => void;
}

const actionClass = 'inline-flex h-7 w-7 shrink-0 items-center justify-center rounded text-slate-400 transition-colors hover:bg-slate-800 hover:text-slate-100 focus-visible:outline focus-visible:outline-1 focus-visible:outline-emerald-500';
const popoverClass = 'rounded-lg border border-slate-700 bg-slate-950 shadow-xl shadow-black/30';

export default function PlotChartToolbar(props: Props) {
  const {
    config, messageOptions, selectedMessage, selectableFields, selectionError, indexedQueryError,
    indexedQueryLoading, indexedSource, handleFieldStripWheel, toggleField, handleResetZoom,
    togglePause, toggleDragMode, onMessageChange, onRemove,
  } = props;
  const [menu, setMenu] = useState<'message' | 'settings' | null>(null);
  const messageButton = useRef<HTMLButtonElement>(null);
  const settingsButton = useRef<HTMLButtonElement>(null);
  const popover = useRef<HTMLDivElement>(null);
  const settingsId = useId();

  useEffect(() => {
    if (!menu) return;
    const anchor = menu === 'message' ? messageButton.current : settingsButton.current;
    const outside = (event: PointerEvent | FocusEvent) => {
      const target = event.target as Node | null;
      if (!anchor?.contains(target) && !popover.current?.contains(target)) setMenu(null);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      setMenu(null);
      anchor?.focus();
    };
    popover.current?.querySelector<HTMLElement>('select, input, button')?.focus();
    window.addEventListener('pointerdown', outside);
    window.addEventListener('focusin', outside);
    window.addEventListener('keydown', escape);
    return () => {
      window.removeEventListener('pointerdown', outside);
      window.removeEventListener('focusin', outside);
      window.removeEventListener('keydown', escape);
    };
  }, [menu]);

  const chooseMessage = (name: string) => {
    onMessageChange(name);
    setMenu(null);
    messageButton.current?.focus();
  };

  return (
    <div className="border-b border-slate-800 bg-slate-900 px-2 py-1.5">
      <div className="flex items-center gap-1">
        {config.title && <span className="max-w-24 truncate text-xs font-semibold text-slate-200" title={config.title}>{config.title}</span>}
        <button ref={messageButton} type="button" onClick={() => setMenu(current => current === 'message' ? null : 'message')}
          aria-label="Select message" aria-haspopup="listbox" aria-expanded={menu === 'message'}
          title={config.selectedMessageName || 'Select message'}
          className="inline-flex h-7 w-56 min-w-32 items-center gap-1 rounded border border-slate-700 bg-slate-950 px-2 font-mono text-xs text-slate-200 outline-none hover:border-slate-500 focus-visible:border-emerald-500">
          <span className="min-w-0 flex-1 truncate text-left">{selectedMessage?.displayName ?? 'Select message…'}</span>
          <ChevronDown size={13} className="shrink-0 text-slate-400" />
        </button>
        <div onWheel={handleFieldStripWheel} role="group" aria-label="Message fields"
          className="plot-scrollbar-horizontal min-w-20 flex-1 overflow-x-auto overflow-y-hidden overscroll-x-contain whitespace-nowrap">
          <div className="flex min-w-max items-center gap-1">
            {selectedMessage ? selectableFields.map(field => {
              const checked = config.selectedChannelKeys.includes(field.channelKey);
              return <button key={field.channelKey} type="button" onClick={() => toggleField(field.channelKey)} aria-pressed={checked}
                className={`inline-flex h-7 items-center gap-1 rounded px-2 text-xs transition-colors ${checked
                  ? 'bg-cyan-900/50 text-cyan-200' : 'bg-slate-800 text-slate-400 hover:text-slate-100'}`}>
                {field.displayName}{field.unit && <span className="text-2xs text-slate-400">{field.unit}</span>}
              </button>;
            }) : <span className="py-1 text-xs text-slate-400">Select a message, then add fields.</span>}
          </div>
        </div>
        {indexedQueryLoading && <span role="status" aria-label="Loading plot" className="text-cyan-400"><LoaderCircle size={14} className="animate-spin" /></span>}
        <div role="group" aria-label="Mouse drag mode" className="flex shrink-0 rounded border border-slate-700">
          <button type="button" aria-label="Pan" title="Mouse drag: pan (pause to move through time)" aria-pressed={config.dragMode === 'pan'}
            className={`${actionClass} ${config.dragMode === 'pan' ? 'bg-slate-700 text-slate-100' : ''}`}
            onClick={() => { if (config.dragMode !== 'pan') toggleDragMode(); }}><Move size={14} /></button>
          <button type="button" aria-label="Zoom" title="Mouse drag: box zoom" aria-pressed={config.dragMode === 'zoom'}
            className={`${actionClass} ${config.dragMode === 'zoom' ? 'bg-slate-700 text-slate-100' : ''}`}
            onClick={() => { if (config.dragMode !== 'zoom') toggleDragMode(); }}><ZoomIn size={14} /></button>
        </div>
        <button type="button" onClick={handleResetZoom} className={actionClass} title="Reset view" aria-label="Reset view">
          <RotateCcw size={15} />
        </button>
        <button type="button" onClick={togglePause} disabled={indexedSource}
          className={`${actionClass} ${config.paused && !indexedSource ? 'bg-amber-950/50 text-amber-400' : ''} disabled:cursor-not-allowed disabled:opacity-40`}
          title={indexedSource ? 'File plots query a fixed indexed source' : config.paused ? 'Resume live plotting' : 'Pause plotting'}
          aria-label={config.paused ? 'Resume live plotting' : 'Pause plotting'}>
          {config.paused ? <Play size={15} /> : <Pause size={15} />}
        </button>
        <button ref={settingsButton} type="button" onClick={() => setMenu(current => current === 'settings' ? null : 'settings')}
          aria-label="Chart settings" title="Chart settings" aria-haspopup="dialog" aria-expanded={menu === 'settings'}
          aria-controls={menu === 'settings' ? settingsId : undefined}
          className={`${actionClass} ${menu === 'settings' ? 'bg-slate-800 text-slate-100' : ''}`}><Settings2 size={16} /></button>
      </div>

      {(selectionError || indexedQueryError) && <div role="status" className="mt-1 text-xs text-amber-400">
        {selectionError}{indexedQueryError && <span title={indexedQueryError}> Plot query failed</span>}
      </div>}

      <AnchoredPopover open={menu === 'message'} ref={menu === 'message' ? popover : undefined}
        anchorRef={messageButton} width={360} maxHeight={360} className={popoverClass}>
        <div role="listbox" aria-label="Messages" className="p-1">
          <button type="button" role="option" aria-selected={config.selectedMessageName === ''}
            onClick={() => chooseMessage('')} className="w-full rounded px-2 py-1.5 text-left text-xs text-slate-400 hover:bg-slate-800">Select message…</button>
          {messageOptions.map(message => {
            const selected = message.messageName === config.selectedMessageName;
            return <button key={message.messageName} type="button" role="option" aria-selected={selected}
              onClick={() => chooseMessage(message.messageName)} title={message.displayName}
              className={`flex w-full items-center gap-2 rounded px-2 py-1.5 text-left font-mono text-xs ${selected ? 'bg-slate-800 text-slate-100' : 'text-slate-300 hover:bg-slate-900'}`}>
              <span className="min-w-0 flex-1 truncate">{message.displayName}</span>{selected && <Check size={13} className="text-cyan-400" />}
            </button>;
          })}
        </div>
      </AnchoredPopover>
      <AnchoredPopover open={menu === 'settings'} ref={menu === 'settings' ? popover : undefined}
        anchorRef={settingsButton} width={280} maxHeight={360} className={popoverClass}>
        <div role="dialog" aria-label="Chart settings" id={settingsId}>
          <PlotChartSettings {...props} onRemove={() => { setMenu(null); onRemove(); }} />
        </div>
      </AnchoredPopover>
    </div>
  );
}
