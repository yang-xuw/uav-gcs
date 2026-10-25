import type { ReactNode } from 'react';
import { RADIO_KEYS, radioField, type RadioKey, type RadioSnapshot } from '../../../../../models/mavlink/hammer/radio';
import type { ParameterValue } from '../../../../../models/parameters';
import type { ParameterValues } from '../../../../../models/mavlink/hammer/parameterConfiguration';
import { channelOptions, normalizeRadioChannel, radioEnumOptions } from '../../../../../services/mavlink/hammer/radio/configuration';
import { configurationBound, configurationValue } from '../../../../../services/mavlink/hammer/parameters/numericConfiguration';
import ConfigurationNumberInput from '../../common/parameters/ConfigurationNumberInput';

export interface RadioControls {
  snapshot: RadioSnapshot; values: ParameterValues; disabled: boolean; edit: (key: RadioKey, value: ParameterValue) => void;
}
export function RadioSection({ children }: { children: ReactNode }) {
  return <div className="radio-section-label"><span>{children}</span><span className="flex-1 border-t border-slate-800/70" /></div>;
}
export function InputBar({ value, label }: { value: number | null; label: string }) {
  const position = value === null ? null : 50 + normalizeRadioChannel(value) * 50;
  return <div className="radio-readout" aria-label={label} title={value === null ? 'No current channel value' : `${value} μs`}>
    <div className="radio-input-bar">{position !== null && <><span className="radio-input-fill" style={{ left: `${Math.min(position, 50)}%`, width: `${Math.abs(position - 50)}%` }} /><span className="radio-input-tick" style={{ left: `${position}%` }} /></>}</div>
    <span className="radio-input-value">{value ?? '—'}</span>
  </div>;
}
export function ChannelRow({ fieldKey, channels, ...controls }: RadioControls & { fieldKey: RadioKey; channels: Array<number | null> }) {
  const field = radioField(fieldKey), { param, error } = controls.snapshot.bindings[fieldKey];
  const value = configurationValue(controls.snapshot, controls.values, fieldKey), options = channelOptions(controls.snapshot, fieldKey);
  const channel = typeof value === 'number' ? value : null;
  const shared = channel !== null && channel > 0 ? RADIO_KEYS.filter(key => key !== fieldKey && radioField(key).channel && configurationValue(controls.snapshot, controls.values, key) === channel).map(key => radioField(key).label) : [];
  return <div className="radio-mapping-row">
    <label htmlFor={`radio-${fieldKey}`} className="min-w-0 text-xs text-slate-200" title={field.name}>{field.label}
      {shared.length > 0 && <span className="ml-1.5 text-amber-400" title={`Shared with ${shared.join(', ')}. Shared channels are allowed.`} aria-label={`${field.label} shares its channel`}>·</span>}</label>
    <select id={`radio-${fieldKey}`} aria-label={`${field.label} channel`} className="radio-select" disabled={controls.disabled || Boolean(error) || param?.metadata?.readOnly}
      value={channel ?? ''} title={error ?? (param?.metadata?.readOnly ? 'Read-only parameter' : field.name)} onChange={event => controls.edit(fieldKey, Number(event.target.value))}>
      {channel === null && <option value="">{error ? 'Unavailable' : 'Select…'}</option>}
      {channel !== null && !options.includes(channel) && <option value={channel}>CH{channel} · invalid</option>}
      {options.map(value => <option key={value} value={value}>{value === 0 ? 'Disabled' : `CH${value}`}</option>)}
    </select>
    {error ? <span className="text-2xs text-slate-500">{error}</span> : channel === 0 ? <span className="text-2xs text-slate-500">{fieldKey === 'actuation' ? 'Fixed underactuated' : 'Disabled'}</span>
      : <InputBar value={channel !== null ? channels[channel - 1] ?? null : null} label={`${field.label} input`} />}
  </div>;
}
export function RadioNumber({ fieldKey, label, index, unit, scale = 1, ...controls }: RadioControls & {
  fieldKey: RadioKey; label: string; index?: number; unit: string; scale?: number;
}) {
  const { param, error } = controls.snapshot.bindings[fieldKey], raw = configurationValue(controls.snapshot, controls.values, fieldKey);
  const value = index === undefined ? raw : Array.isArray(raw) ? raw[index] : undefined;
  const minimum = configurationBound(param, 'min', index), maximum = configurationBound(param, 'max', index);
  const title = error ?? `${radioField(fieldKey).name}${minimum !== undefined ? ` · Min ${minimum * scale} ${unit}` : ''}${maximum !== undefined ? ` · Max ${maximum * scale} ${unit}` : ''}`;
  return <div className="min-w-0"><ConfigurationNumberInput label={label} value={value} unit={unit} scale={scale} title={title}
    disabled={controls.disabled || Boolean(error) || param?.metadata?.readOnly} onChange={value => {
      if (index === undefined) controls.edit(fieldKey, value);
      else if (Array.isArray(raw)) controls.edit(fieldKey, raw.map((old, slot) => slot === index ? value : old));
    }} />{error && <p className="mt-1 text-2xs text-slate-500">{error}</p>}</div>;
}
export function ReceiverSettings(controls: RadioControls) {
  const { param, error } = controls.snapshot.bindings.port, value = configurationValue(controls.snapshot, controls.values, 'port');
  const enums = radioEnumOptions(param), min = configurationBound(param, 'min'), max = configurationBound(param, 'max');
  const options = enums.length ? enums : min !== undefined && max !== undefined && min >= 0 && max <= 256 && max >= min
    ? Array.from({ length: Math.floor(max) - Math.ceil(min) + 1 }, (_, i) => ({ value: i + Math.ceil(min), label: i + Math.ceil(min) === 0 ? 'Disabled' : `Port ${i + Math.ceil(min)}` })) : [];
  return <div className="space-y-4 text-xs"><p className="font-medium text-slate-200">Receiver settings</p>
    <div><label className="radio-field-label" htmlFor="radio-port">Receiver port</label>
      {options.length ? <select id="radio-port" aria-label="Receiver port" className="radio-select w-full" value={typeof value === 'number' ? value : ''} disabled={controls.disabled || Boolean(error) || param?.metadata?.readOnly} onChange={event => controls.edit('port', Number(event.target.value))}>
        {!options.some(option => option.value === value) && <option value={typeof value === 'number' ? value : ''}>{value === undefined ? 'Unavailable' : `Port ${String(value)}`}</option>}
        {options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
      </select> : <RadioNumber {...controls} fieldKey="port" label="Receiver port" unit="" />}
    </div>
    <div><span className="radio-field-label">Signal timeout</span><RadioNumber {...controls} fieldKey="timeout" label="Signal timeout" unit="ms" /></div>
    <div><span className="radio-field-label">Centered input deadband</span><RadioNumber {...controls} fieldKey="deadband" label="Centered input deadband" unit="%" scale={100} /></div>
    <p className="text-2xs text-slate-500">Receiver port changes require a restart.</p>
  </div>;
}
