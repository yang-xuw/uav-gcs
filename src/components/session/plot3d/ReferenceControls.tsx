import type { PlotFieldOption } from '../../../models/plot';

const selectClass = 'h-7 min-w-0 w-full rounded-md border border-slate-700 bg-slate-950 px-1.5 text-xs text-slate-200 outline-none focus:border-emerald-500';

export function Choice({ label, value, choices, onChange, title, ariaLabel = label }: {
  label: string; value: string; choices: readonly (readonly [string, string])[]; onChange: (value: string) => void; title?: string; ariaLabel?: string;
}) {
  return <label className="grid grid-cols-[4.5rem_minmax(0,1fr)] items-center gap-2">
    <span>{label}</span><select aria-label={ariaLabel} title={title} className={selectClass} value={value} onChange={event => onChange(event.target.value)}>
      {choices.map(([key, name]) => <option key={key} value={key}>{name}</option>)}
    </select>
  </label>;
}

export function Fields({ fields, bindings, onChange, prefix = '' }: {
  prefix?: string; fields: PlotFieldOption[]; bindings: [string, string, string][]; onChange: (key: string, value: string) => void;
}) {
  return <div className="grid grid-cols-2 gap-x-2 gap-y-1.5">
    {bindings.map(([key, label, value]) => <label key={key} className="flex min-w-0 items-center gap-1.5">
      <span className="w-7 shrink-0 text-slate-400">{label}</span>
      <select aria-label={`${prefix ? `${prefix} ` : ''}${label} field`} className={selectClass} value={value} onChange={event => onChange(key, event.target.value)}>
        <option value="">Select field…</option>
        {value && !fields.some(field => field.channelKey === value) && <option value={value}>Unavailable: {value}</option>}
        {fields.map(field => <option key={field.channelKey} value={field.channelKey}>{field.displayName}{field.unit ? ` (${field.unit})` : ''}</option>)}
      </select>
    </label>)}
  </div>;
}
