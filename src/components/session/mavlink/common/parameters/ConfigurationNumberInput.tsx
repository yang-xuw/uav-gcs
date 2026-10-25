import { useState } from 'react';
import type { ParameterValue } from '../../../../../models/parameters';
import { formatMavlinkParamValue } from '../../../../../store/session/parameterSlice';
import './ConfigurationControls.css';

export default function ConfigurationNumberInput({ label, value, unit, onChange, disabled, title, scale = 1 }: {
  label: string; value: ParameterValue | undefined; unit?: string; onChange: (value: number | string) => void;
  disabled?: boolean; title?: string; scale?: number;
}) {
  const [local, setLocal] = useState<{ value: number | string; text: string } | null>(null);
  const text = local && local.value === value ? local.text : typeof value === 'number' ? formatMavlinkParamValue(value * scale) : typeof value === 'string' ? value : '';
  return <label className="configuration-input" title={title}><input aria-label={label} inputMode="decimal" disabled={disabled} value={text} onBlur={() => setLocal(null)}
    onChange={event => { const text = event.target.value, value = text.trim() && Number.isFinite(Number(text)) ? Number(text) / scale : text;
      setLocal({ value, text }); onChange(value); }} /><span>{unit}</span></label>;
}
