import type { PlotChartConfig, PlotDimension, PlotFieldOption } from '../../../models/plot';
import { MAX_DECIMAL_PLACES } from './constants';
import PlotDimensionControl from './PlotDimensionControl';

export interface PlotChartSettingsProps {
  config: PlotChartConfig;
  selectableFields: PlotFieldOption[];
  xAxisChannelKey: string;
  xAxisField: PlotFieldOption | null | undefined;
  sampleCountTitle: string;
  sampleCountLabel: string;
  decimalPlaces: number;
  handleXAxisChange: (key: string) => void;
  handleDecimalPlacesChange: (value: string) => void;
  toggleYMode: () => void;
  onMeasure?: () => void;
  onDerived?: () => void;
  onDimensionChange: (dimension: PlotDimension) => void;
}

const inputClass = 'h-7 min-w-0 rounded-md border border-slate-700 bg-slate-950 px-2 text-xs text-slate-200 outline-none focus:border-emerald-500';
const numberInputClass = `${inputClass} font-mono [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none`;
const optionClass = (selected: boolean) => `flex flex-1 items-center justify-center rounded px-2 py-1 text-xs transition-colors ${selected
  ? 'bg-slate-700 text-slate-100' : 'text-slate-400 hover:bg-slate-800 hover:text-slate-200'}`;

export default function PlotChartSettings({
  config, selectableFields, xAxisChannelKey, xAxisField,
  sampleCountTitle, sampleCountLabel, decimalPlaces,
  handleXAxisChange, handleDecimalPlacesChange,
  toggleYMode, onMeasure, onDerived, onDimensionChange,
}: PlotChartSettingsProps) {
  return (
    <div className="space-y-2 p-2.5 text-xs text-slate-300">
      <div className="font-semibold text-slate-100">Chart settings</div>
      <PlotDimensionControl value="2d" onChange={onDimensionChange} />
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
        <p className="text-2xs text-slate-400" title={sampleCountTitle}>Retained samples: {sampleCountLabel}</p>
      </div>
      <div className="border-t border-slate-800 pt-1.5">
        {onMeasure && <button type="button" onClick={onMeasure} disabled={Boolean(xAxisChannelKey)} title={xAxisChannelKey ? 'Interval measurement requires a time axis' : undefined}
          className="h-7 w-full rounded px-2 text-left hover:bg-slate-800 disabled:opacity-40">Measure interval…</button>}
        {onDerived && <button type="button" onClick={onDerived} className="h-7 w-full rounded px-2 text-left hover:bg-slate-800">Add calculated curve…</button>}
      </div>
    </div>
  );
}
