import { useState } from 'react';
import { normalizeRadioChannel, nominalModeBin, radioEnumOptions, setModeBins, THREE_POSITION_BINS } from '../../../../../services/mavlink/hammer/radio/configuration';
import { configurationValue } from '../../../../../services/mavlink/hammer/parameters/numericConfiguration';
import ConfigurationNumberInput from '../../common/parameters/ConfigurationNumberInput';
import type { RadioControls } from './RadioFields';

export default function RadioModes({ channels, editor, setEditor, ...controls }: RadioControls & {
  channels: Array<number | null>; editor: 'three' | 'six'; setEditor: (editor: 'three' | 'six') => void;
}) {
  const [preview, setPreview] = useState<number | null>(null);
  const { param, error } = controls.snapshot.bindings.modeMap;
  const raw = configurationValue(controls.snapshot, controls.values, 'modeMap'), modes = Array.isArray(raw) && raw.length === 6 ? raw : null;
  const channel = configurationValue(controls.snapshot, controls.values, 'mode');
  const live = typeof channel === 'number' ? channels[channel - 1] ?? null : null;
  const position = preview ?? (live !== null ? normalizeRadioChannel(live) : null), bin = position !== null ? nominalModeBin(position) : null;
  const rows = editor === 'three' ? THREE_POSITION_BINS : Array.from({ length: 6 }, (_, i) => [i]);
  const label = (index: number) => param?.metadata?.values?.find(option => option.value === modes?.[index])?.label ?? (modes ? String(modes[index]) : '—');
  return <div>
    <div className="mt-7 flex flex-wrap items-center justify-between gap-3 text-xs"><span>Mode switch <span className="ml-1 text-slate-500">{typeof channel === 'number' ? `· CH${channel}` : '· unavailable'}</span></span>
      <div className="radio-segments" aria-label="Mode editing">{(['three', 'six'] as const).map(value => <button type="button" key={value} aria-pressed={editor === value} onClick={() => setEditor(value)}>{value === 'three' ? '3 positions' : '6 bins'}</button>)}</div>
    </div>
    <div className="radio-mode-track" aria-label="Nominal switch bins">{Array.from({ length: 6 }, (_, index) => <div key={index} className="radio-mode-bin" data-active={bin === index} title={`${index === 0 ? '−1' : ((index - 3) / 3).toFixed(3)} ≤ x ${index === 5 ? '≤ 1' : `< ${((index - 2) / 3).toFixed(3)}`}`}><span>{index + 1}</span><span className="mt-1 block truncate text-2xs" title={label(index)}>{label(index)}</span></div>)}</div>
    {error && <p className="mt-4 text-xs text-amber-400">{error}</p>}
    {rows.map((indices, row) => {
      const options = radioEnumOptions(param, indices), value = modes?.[indices[0]], mixed = modes && indices.some(index => modes[index] !== value);
      const rowLabel = editor === 'three' ? ['Low', 'Center', 'High'][row] : `Bin ${row + 1}`;
      const update = (value: number | string) => { const next = typeof value === 'number' ? setModeBins(raw, indices, value) : Array.isArray(raw) ? raw.map((old, i) => indices.includes(i) ? value : old) : undefined; if (next) controls.edit('modeMap', next); };
      return <div key={`${editor}-${row}`} className="radio-mode-row"><label htmlFor={`radio-bin-${row}`} className="text-xs">{rowLabel}<span className="mt-1 block text-2xs text-slate-500">{indices.length > 1 ? `Bins ${indices[0] + 1} – ${indices.at(-1)! + 1}` : `Bin ${indices[0] + 1}`}</span></label>
        {options.length ? <select id={`radio-bin-${row}`} aria-label={`${rowLabel} mode`} className="radio-select w-full" value={mixed || value === undefined ? '' : String(value)}
          disabled={controls.disabled || Boolean(error) || !modes || param?.metadata?.readOnly} onChange={event => update(Number(event.target.value))}>
          {(mixed || value === undefined) && <option value="" disabled>{mixed ? 'Mixed — choose to update these bins' : 'Unavailable'}</option>}
          {!mixed && value !== undefined && !options.some(option => option.value === value) && <option value={String(value)}>{String(value)} · current</option>}
          {options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
        </select> : <ConfigurationNumberInput label={`${rowLabel} mode`} title={param?.metadata?.enumError ?? 'Device enum options unavailable; enter a numeric mode value.'} value={mixed ? '' : value} disabled={controls.disabled || Boolean(error) || !modes || param?.metadata?.readOnly} onChange={update} />}
      </div>;
    })}
    <div className="radio-mode-preview"><span className="whitespace-nowrap text-2xs text-slate-500">{preview !== null ? 'Preview position' : live !== null ? 'Live input' : 'Preview switch'}</span>
      <input type="range" aria-label="Preview mode switch" min={-1} max={1} step={.001} value={position ?? 0} onChange={event => setPreview(Number(event.target.value))} />
      <span className="w-10 text-right font-mono text-2xs text-slate-400">{position?.toFixed(2) ?? '—'}</span>
      {preview !== null && <button type="button" className="whitespace-nowrap text-2xs text-emerald-400" onClick={() => setPreview(null)}>Follow input</button>}
    </div>
    <p className="mt-3 text-2xs text-slate-500">Nominal switch selection · not the active flight mode</p>
  </div>;
}
