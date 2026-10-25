import type { ParameterMetadata } from '../../../../../models/parameters';

type Options = NonNullable<ParameterMetadata['values']>;
const selectClass = 'parameter-enum-select h-9 min-w-0 w-full rounded-lg border border-emerald-800 bg-slate-950 px-2 text-sm text-slate-200 outline-none focus:border-emerald-500 disabled:opacity-40';

function arrayDraft(draft: string, count: number, integer64: boolean): Array<number | string> | null {
  try {
    const values: unknown = JSON.parse(draft);
    return Array.isArray(values) && values.length === count && values.every(value => typeof value === 'string'
      || !integer64 && typeof value === 'number' && Number.isSafeInteger(value)) ? values : null;
  } catch { return null; }
}
function selectedValue(value: number | string | undefined, options: Options) {
  if (value === undefined || typeof value === 'string' && !value.trim()) return '';
  const option = options.find(option => typeof option.value === 'string' ? option.value === String(value).trim() : option.value === Number(value));
  return option ? String(option.value) : '';
}

export default function ParameterEnumEditor({ options, array, count, integer64, draft, onChange, disabled }: {
  options: Options; array: boolean; count: number; integer64: boolean; draft: string; onChange: (draft: string) => void; disabled: boolean;
}) {
  const choices = <><option value="" disabled>Custom value</option>{options.map(option => <option key={option.value} value={option.value}>{option.label} ({option.value})</option>)}</>;
  if (!array) return <>
    <label className="block text-xs text-slate-400" htmlFor="parameter-option">Option</label>
    <select id="parameter-option" value={selectedValue(draft, options)} onChange={event => onChange(event.target.value)} disabled={disabled} autoFocus className={selectClass}>{choices}</select>
  </>;

  const values = arrayDraft(draft, count, integer64);
  return <div className="space-y-2" aria-label="Array enum options">
    {Array.from({ length: count }, (_, index) => <label key={index} className="grid grid-cols-[32px_minmax(0,1fr)] items-center gap-2">
      <span className="font-mono text-xs text-slate-500">[{index}]</span>
      <select aria-label={`Option [${index}]`} value={selectedValue(values?.[index], options)} disabled={disabled || !values} autoFocus={index === 0}
        title={!values ? 'Enter a complete numeric array to choose individual options.' : undefined} className={selectClass}
        onChange={event => {
          const option = options.find(option => String(option.value) === event.target.value);
          if (values && option) onChange(JSON.stringify(values.map((value, slot) => slot === index ? option.value : value)));
        }}>{choices}</select>
    </label>)}
  </div>;
}
