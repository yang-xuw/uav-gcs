import { Trash2 } from 'lucide-react';
import type { PlotChartConfig, PlotFieldOption } from '../../../models/plot';
import { MAX_DECIMAL_PLACES } from './constants';

export interface PlotChartSettingsProps {
  config: PlotChartConfig;
  selectableFields: PlotFieldOption[];
  xAxisChannelKey: string;
  xAxisField: PlotFieldOption | null | undefined;
  indexedTimeMode: boolean;
  indexedSampleCountTitle: string;
  indexedCountLabel: (key: 'returnedSampleCount' | 'visibleSampleCount' | 'totalSampleCount') => string;
  sampleCountTitle: string;
  sampleCountLabel: string;
  decimalPlaces: number;
  handleXAxisChange: (key: string) => void;
  handleDecimalPlacesChange: (value: string) => void;
  toggleYMode: () => void;
  onRemove: () => void;
}

const inputClass = 'h-7 min-w-0 rounded-md border border-slate-700 bg-slate-950 px-2 text-xs text-slate-200 outline-none focus:border-emerald-500';
const numberInputClass = `${inputClass} font-mono [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none`;
const optionClass = (selected: boolean) => `flex flex-1 items-center justify-center rounded px-2 py-1 text-xs transition-colors ${selected
  ? 'bg-slate-700 text-slate-100' : 'text-slate-400 hover:bg-slate-800 hover:text-slate-200'}`;

export default function PlotChartSettings({
  config, selectableFields, xAxisChannelKey, xAxisField,
  indexedTimeMode, indexedSampleCountTitle, indexedCountLabel,
  sampleCountTitle, sampleCountLabel, decimalPlaces,
  handleXAxisChange, handleDecimalPlacesChange,
  toggleYMode, onRemove,
}: PlotChartSettingsProps) {
  return (
    <div className="space-y-2 p-2.5 text-xs text-slate-300">
      <div className="font-semibold text-slate-100">Chart settings</div>
      <label className="grid grid-cols-[4rem_minmax(0,1fr)] items-center gap-2">
        <span>X axis</span>
        <select value={xAxisChannelKey} onChange={event => handleXAxisChange(event.target.value)}
          className={inputClass} title={xAxisField?.displayName ?? 'Time'}>
          <option value="">Time</option>
          {selectableFields.map(field => <option key={field.channelKey} value={field.channelKey}>
            {field.displayName}{field.unit ? ` (${field.unit})` : ''}
          </option>)}
        </select>
      </label>
      <div className="grid grid-cols-[4rem_minmax(0,1fr)] items-center gap-2">
        <span>Y axis</span>
        <div className="flex rounded-md border border-slate-700 p-0.5" role="group" aria-label="Y axis mode">
          <button type="button" aria-pressed={config.yMode === 'auto'} className={optionClass(config.yMode === 'auto')}
            onClick={() => { if (config.yMode !== 'auto') toggleYMode(); }}>Auto</button>
          <button type="button" aria-pressed={config.yMode === 'fixed'} className={optionClass(config.yMode === 'fixed')}
            onClick={() => { if (config.yMode !== 'fixed') toggleYMode(); }}>Fixed</button>
        </div>
      </div>
      <label className="grid grid-cols-[4rem_minmax(0,1fr)] items-center gap-2">
        <span>Decimals</span>
        <input type="number" min={0} max={MAX_DECIMAL_PLACES} step={1} value={decimalPlaces}
          onChange={event => handleDecimalPlacesChange(event.target.value)} className={numberInputClass} />
      </label>
      <div className="border-t border-slate-800 pt-2">
        {indexedTimeMode ? (
          <dl className="grid grid-cols-[1fr_auto] gap-x-3 gap-y-1 text-slate-400" title={indexedSampleCountTitle}>
            <dt>Rendered points</dt><dd className="font-mono text-slate-200">{indexedCountLabel('returnedSampleCount')}</dd>
            <dt>Visible samples</dt><dd className="font-mono text-slate-200">{indexedCountLabel('visibleSampleCount')}</dd>
            <dt>Total source samples</dt><dd className="font-mono text-slate-200">{indexedCountLabel('totalSampleCount')}</dd>
          </dl>
        ) : (
          <p className="text-2xs text-slate-400" title={sampleCountTitle}>Retained samples: {sampleCountLabel}</p>
        )}
      </div>
      <div className="border-t border-slate-800 pt-1.5">
        <button type="button" onClick={onRemove} className="flex h-7 w-full items-center gap-2 rounded-md px-2 text-red-400 transition-colors hover:bg-red-950/40">
          <Trash2 size={14} />Remove chart
        </button>
      </div>
    </div>
  );
}
