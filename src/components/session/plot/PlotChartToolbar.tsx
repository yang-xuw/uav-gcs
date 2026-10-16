import { MAX_SAMPLES_PER_CHANNEL, MIN_SAMPLES_PER_CHANNEL } from '../../../models/bufferLimits';
import { Check, ChevronDown, Move, Pause, Play, Trash2, ZoomIn } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { PlotChartConfig, PlotFieldOption, PlotMessageOption } from '../../../models/plot';

import { MAX_DECIMAL_PLACES } from './constants';

interface Props {
  config: PlotChartConfig;
  messageOptions: PlotMessageOption[];
  selectedMessage: PlotMessageOption | null;
  selectableFields: PlotFieldOption[];
  xAxisChannelKey: string;
  xAxisField: PlotFieldOption | null | undefined;
  selectionError: string | null;
  indexedQueryError: string | null;
  indexedTimeMode: boolean;
  indexedSampleCountTitle: string;
  indexedCountLabel: (key: 'returnedSampleCount' | 'visibleSampleCount' | 'totalSampleCount') => string;
  indexedQueryLoading: boolean;
  sampleCountTitle: string;
  sampleCountLabel: string;
  maxDataPoints: number;
  decimalPlaces: number;
  indexedSource: boolean;
  handleFieldStripWheel: (event: React.WheelEvent<HTMLDivElement>) => void;
  toggleField: (key: string) => void;
  handleXAxisChange: (key: string) => void;
  commitMaxDataPoints: (input: HTMLInputElement) => void;
  handleDecimalPlacesChange: (value: string) => void;
  handleResetZoom: () => void;
  toggleDragMode: () => void;
  toggleYMode: () => void;
  togglePause: () => void;
  onRemove: () => void;
  onMessageChange: (messageName: string) => void;
}

export default function PlotChartToolbar({
  config,
  messageOptions,
  selectedMessage,
  selectableFields,
  xAxisChannelKey,
  xAxisField,
  selectionError,
  indexedQueryError,
  indexedTimeMode,
  indexedSampleCountTitle,
  indexedCountLabel,
  indexedQueryLoading,
  sampleCountTitle,
  sampleCountLabel,
  maxDataPoints,
  decimalPlaces,
  indexedSource,
  handleFieldStripWheel,
  toggleField,
  handleXAxisChange,
  commitMaxDataPoints,
  handleDecimalPlacesChange,
  handleResetZoom,
  toggleDragMode,
  toggleYMode,
  togglePause,
  onRemove,
  onMessageChange,
}: Props) {
  const messageMenuRef = useRef<HTMLDivElement | null>(null);
  const [messageMenuOpen, setMessageMenuOpen] = useState(false);
  const handleMessageChange = (name: string) => {
    setMessageMenuOpen(false);
    onMessageChange(name);
  };
  useEffect(() => {
    if (!messageMenuOpen) return undefined;

    const handlePointerDown = (event: PointerEvent) => {
      if (!messageMenuRef.current?.contains(event.target as Node)) {
        setMessageMenuOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMessageMenuOpen(false);
    };

    window.addEventListener('pointerdown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('pointerdown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [messageMenuOpen]);

  return (
    <div className="flex flex-wrap items-center gap-2 border-b border-slate-800 bg-slate-900 px-3 py-1.5 text-[10px]">
      {config.title && (
        <span
          className="max-w-32 shrink-0 truncate font-semibold text-slate-300"
          title={config.title}
        >
          {config.title}
        </span>
      )}

      <div
        ref={messageMenuRef}
        className={`relative w-40 min-w-0 shrink-0 ${messageMenuOpen ? 'z-40' : ''}`}
      >
        <button
          type="button"
          onClick={() => setMessageMenuOpen((open) => !open)}
          aria-haspopup="listbox"
          aria-expanded={messageMenuOpen}
          title={config.selectedMessageName || 'Select message'}
          className="flex h-7 w-full min-w-0 items-center gap-1 rounded border border-slate-700 bg-slate-800 px-2 font-mono text-[11px] text-slate-200 outline-none transition-colors hover:border-slate-600 focus-visible:border-emerald-500"
        >
          <span className="min-w-0 flex-1 truncate text-left">
            {selectedMessage?.displayName ?? 'Select message...'}
          </span>
          <ChevronDown
            size={12}
            className={`shrink-0 text-slate-500 transition-transform ${messageMenuOpen ? 'rotate-180' : ''
              }`}
          />
        </button>

        {messageMenuOpen && (
          <div
            role="listbox"
            className="absolute left-0 top-8 w-56 overflow-hidden rounded border border-slate-700 bg-slate-950 shadow-xl shadow-black/40"
          >
            <div className="plot-scrollbar max-h-[28rem] overflow-y-auto overscroll-contain">
              <button
                type="button"
                role="option"
                aria-selected={config.selectedMessageName === ''}
                onClick={() => handleMessageChange('')}
                className={`flex w-full items-center gap-1.5 px-2 py-0.5 text-left font-mono text-[11px] transition-colors ${config.selectedMessageName === ''
                  ? 'bg-slate-800 text-slate-100'
                  : 'text-slate-500 hover:bg-slate-900 hover:text-slate-200'
                  }`}
              >
                <span className="min-w-0 flex-1 truncate">Select message...</span>
                {config.selectedMessageName === '' && <Check size={12} />}
              </button>
              {messageOptions.map((message) => {
                const selected = message.messageName === config.selectedMessageName;
                return (
                  <button
                    key={message.messageName}
                    type="button"
                    role="option"
                    aria-selected={selected}
                    onClick={() => handleMessageChange(message.messageName)}
                    title={message.displayName}
                    className={`flex w-full items-center gap-1.5 px-2 py-0.5 text-left font-mono text-[11px] transition-colors ${selected
                      ? 'bg-slate-800 text-slate-100'
                      : 'text-slate-400 hover:bg-slate-900 hover:text-slate-200'
                      }`}
                  >
                    <span className="min-w-0 flex-1 truncate">
                      {message.displayName}
                    </span>
                    {selected && <Check size={12} className="shrink-0 text-cyan-300" />}
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>

      <div
        onWheel={handleFieldStripWheel}
        className="plot-scrollbar-horizontal min-w-64 flex-[1_1_20rem] overflow-x-auto overflow-y-hidden overscroll-x-contain overscroll-y-none whitespace-nowrap"
      >
        <div className="flex min-w-max items-center gap-1">
          {selectedMessage ? (
            selectableFields.map((field) => {
              const checked = config.selectedChannelKeys.includes(field.channelKey);
              return (
                <button
                  key={field.channelKey}
                  type="button"
                  onClick={() => toggleField(field.channelKey)}
                  className={`inline-flex h-7 items-center rounded px-2 text-[10px] transition-colors ${checked
                    ? 'bg-cyan-900/50 text-cyan-200'
                    : 'bg-slate-800 text-slate-400 hover:text-slate-200'
                    }`}
                >
                  {field.displayName}
                  {field.unit && <span className="ml-1 text-slate-500">{field.unit}</span>}
                </button>
              );
            })
          ) : (
            <span className="text-slate-600">Select a message, then add fields.</span>
          )}
        </div>
      </div>

      <select
        value={xAxisChannelKey}
        onChange={(event) => handleXAxisChange(event.target.value)}
        className="h-7 w-28 min-w-0 shrink-0 rounded border border-slate-700 bg-slate-800 px-1.5 font-mono text-[10px] text-slate-300 outline-none"
        title={xAxisField ? `X axis: ${xAxisField.displayName}` : 'X axis: Time'}
      >
        <option value="">X: Time</option>
        {selectableFields.map((field) => (
          <option key={field.channelKey} value={field.channelKey}>
            {field.displayName}{field.unit ? ` (${field.unit})` : ''}
          </option>
        ))}
      </select>

      {selectionError && <span className="text-amber-300">{selectionError}</span>}
      {indexedQueryError && (
        <span className="max-w-40 truncate text-red-300" title={indexedQueryError}>
          Plot query failed
        </span>
      )}

      {indexedTimeMode ? (
        <span
          className="inline-flex h-7 shrink-0 items-center gap-1 rounded bg-slate-800 px-1.5 text-slate-500"
          title={`${indexedSampleCountTitle}\nRendered / visible / total source samples`}
        >
          <span>Pts</span>
          <span className="font-mono tabular-nums text-slate-300">
            {indexedCountLabel('returnedSampleCount')}
          </span>
          <span>/</span>
          <span className="font-mono tabular-nums text-slate-400">
            {indexedCountLabel('visibleSampleCount')}
          </span>
          <span>/</span>
          <span className="font-mono tabular-nums text-slate-500">
            {indexedCountLabel('totalSampleCount')}
          </span>
          {indexedQueryLoading && <span className="text-cyan-300">…</span>}
        </span>
      ) : (
        <label
          className="inline-flex h-7 shrink-0 items-center gap-1 rounded bg-slate-800 px-1.5 text-slate-500"
          title={`${sampleCountTitle}\nMaximum plotted points per field`}
        >
          <span>Pts</span>
          <span className="font-mono tabular-nums text-slate-300">{sampleCountLabel}</span>
          <span>/</span>
          <input
            key={maxDataPoints}
            type="number"
            min={MIN_SAMPLES_PER_CHANNEL}
            max={MAX_SAMPLES_PER_CHANNEL}
            step={100}
            defaultValue={maxDataPoints}
            onBlur={(event) => commitMaxDataPoints(event.currentTarget)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') event.currentTarget.blur();
            }}
            className="h-5 w-20 appearance-none rounded border border-slate-700 bg-slate-950 px-1 text-center font-mono text-[10px] text-slate-200 outline-none [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
            aria-label="Maximum plotted points per field"
          />
        </label>
      )}

      <label
        className="inline-flex h-7 shrink-0 items-center gap-1 rounded bg-slate-800 px-1.5 text-slate-500"
        title="Displayed decimal places"
      >
        <span>Dec</span>
        <input
          type="number"
          min={0}
          max={MAX_DECIMAL_PLACES}
          step={1}
          value={decimalPlaces}
          onChange={(event) => handleDecimalPlacesChange(event.target.value)}
          className="h-5 w-7 appearance-none rounded border border-slate-700 bg-slate-950 px-0.5 text-center font-mono text-[10px] text-slate-200 outline-none [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
        />
      </label>
      <button
        type="button"
        onClick={handleResetZoom}
        className="rounded px-1 text-slate-500 transition-colors hover:text-slate-300"
        title="Reset view"
      >
        ↺
      </button>
      <button
        type="button"
        onClick={toggleDragMode}
        className={`rounded px-1 ${config.dragMode === 'pan' ? 'text-cyan-400' : 'text-slate-500'
          }`}
        title={config.dragMode === 'pan' ? 'Pan mode' : 'Zoom mode'}
      >
        {config.dragMode === 'pan' ? <Move size={12} /> : <ZoomIn size={12} />}
      </button>
      <button
        type="button"
        onClick={toggleYMode}
        className={`w-9 rounded px-1 text-center ${config.yMode === 'auto' ? 'bg-cyan-900/40 text-cyan-300' : 'text-slate-500'
          }`}
        title="Toggle Y axis mode"
      >
        {config.yMode === 'auto' ? 'Auto' : 'Fix'}
      </button>
      <button
        type="button"
        onClick={togglePause}
        disabled={indexedSource}
        className={`rounded px-1 ${indexedSource
          ? 'cursor-not-allowed text-slate-700'
          : config.paused
            ? 'bg-amber-900/40 text-amber-300'
            : 'text-slate-500'
          }`}
        title={
          indexedSource
            ? 'File plots query a fixed indexed source'
            : config.paused
              ? 'Resume live plotting'
              : 'Pause plotting'
        }
      >
        {config.paused ? <Play size={12} /> : <Pause size={12} />}
      </button>
      <button
        type="button"
        onClick={onRemove}
        className="rounded px-1 text-slate-600 transition-colors hover:text-red-400"
        title="Remove chart"
      >
        <Trash2 size={12} />
      </button>
    </div>
  );
}
