import { useState } from 'react';
import type { ProfileParameter } from '../../../../../models/mavlink/hammer/parameterProfile';
import type { ParameterValue } from '../../../../../models/parameters';
import { formatMavlinkParamValue } from '../../../../../store/session/parameterSlice';

const PAGE_SIZE = 100;

export interface ParameterProfileRow {
  entry: ProfileParameter;
  reference?: ParameterValue;
  issue?: string;
  applicable?: boolean;
}

interface Props {
  rows: ParameterProfileRow[];
  referenceLabel: string;
  valueLabel: string;
  selection?: {
    names: ReadonlySet<string>;
    onChange: (names: Set<string>) => void;
    disabled: boolean;
  };
}

function PreviewValue({ value }: { value: ParameterValue | undefined }) {
  const text = formatMavlinkParamValue(value ?? null);
  if (text.length <= 60 && !text.includes('\n')) return <span className="break-all">{text}</span>;
  return <details>
    <summary className="cursor-pointer truncate" title={text}>{text.replace(/\n/g, ' ').slice(0, 60)}…</summary>
    <div className="plot-scrollbar mt-2 max-h-48 overflow-auto whitespace-pre-wrap break-all rounded bg-slate-950 p-2">{text}</div>
  </details>;
}

export default function ParameterProfileTable({ rows, referenceLabel, valueLabel, selection }: Props) {
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(0);
  const filtered = rows.filter(row => row.entry.name.toLowerCase().includes(query.trim().toLowerCase()));
  const pages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const currentPage = Math.min(page, pages - 1);
  const shown = filtered.slice(currentPage * PAGE_SIZE, (currentPage + 1) * PAGE_SIZE);
  const applicable = rows.filter(row => row.applicable);
  const allSelected = applicable.length > 0 && selection?.names.size === applicable.length
    && applicable.every(row => selection.names.has(row.entry.name));
  const partiallySelected = Boolean(selection?.names.size) && !allSelected;

  const toggle = (name: string) => {
    if (!selection) return;
    const next = new Set(selection.names);
    if (next.has(name)) next.delete(name);
    else next.add(name);
    selection.onChange(next);
  };

  return <div className="flex min-h-0 flex-1 flex-col">
    <div className="flex shrink-0 flex-wrap items-center gap-3 border-b border-slate-800 px-5 py-3 text-xs">
      <input aria-label="Filter file parameters" placeholder="Filter parameters…" value={query}
        onChange={event => { setQuery(event.target.value); setPage(0); }}
        className="h-8 min-w-40 max-w-sm flex-1 rounded-md border border-slate-700 bg-slate-950 px-3 text-slate-300 outline-none focus:border-emerald-600" />
      <span className="text-slate-500">{filtered.length} / {rows.length} parameters</span>
    </div>
    <div className="plot-scrollbar min-h-0 flex-1 overflow-auto" data-parameter-file-scroll>
      <table className="w-full min-w-[620px] table-fixed text-left text-xs" aria-label={selection ? 'Parameters to apply' : 'Parameters to save'}>
        <colgroup>{selection && <col className="w-10" />}<col className="w-[40%]" /><col /><col /></colgroup>
        <thead className="sticky top-0 z-10 bg-slate-900 text-slate-500">
          <tr>
            {selection && <th className="py-2 pl-5">
              <label className="flex h-6 w-6 items-center" title={allSelected ? 'Clear selection across all pages' : 'Select compatible parameters across all pages'}>
                <input type="checkbox" aria-label="Select all compatible parameters"
                  ref={element => { if (element) element.indeterminate = partiallySelected; }}
                  checked={allSelected} disabled={selection.disabled || !applicable.length && !selection.names.size}
                  onChange={event => selection.onChange(new Set(event.currentTarget.checked ? applicable.map(row => row.entry.name) : []))}
                  className="accent-emerald-500" />
              </label>
            </th>}
            <th className="px-5 py-3 font-medium">Parameter</th>
            <th className="px-3 py-3 font-medium">{referenceLabel}</th>
            <th className="px-3 py-3 font-medium">{valueLabel}</th>
          </tr>
        </thead>
        <tbody>{shown.map(row => <tr key={row.entry.name} className="border-t border-slate-800/60 align-top hover:bg-slate-800/30">
          {selection && <td className="py-3 pl-5">
            <input type="checkbox" aria-label={`Apply ${row.entry.name}`} checked={selection.names.has(row.entry.name)}
              disabled={selection.disabled || !row.applicable && !selection.names.has(row.entry.name)}
              onChange={() => toggle(row.entry.name)} className="accent-emerald-500" />
          </td>}
          <td className="break-all px-5 py-2.5">
            <span className="font-mono text-slate-200">{row.entry.name}</span>
            <span className="mt-0.5 block text-2xs text-slate-500">{row.entry.type}{row.entry.elementCount > 1 ? `[${row.entry.elementCount}]` : ''}</span>
            {row.issue && <span className="mt-1 block text-2xs text-amber-400">{row.issue}</span>}
          </td>
          <td className="px-3 py-2.5 font-mono text-slate-400"><PreviewValue value={row.reference} /></td>
          <td className="px-3 py-2.5 font-mono text-cyan-300"><PreviewValue value={row.entry.value} /></td>
        </tr>)}</tbody>
      </table>
      {!shown.length && <p className="p-8 text-center text-sm text-slate-500">{rows.length ? 'No matching parameters.' : 'No parameters to display.'}</p>}
    </div>
    {pages > 1 && <div className="flex shrink-0 items-center justify-end gap-4 border-t border-slate-800 px-5 py-2 text-xs text-slate-400">
      <button type="button" disabled={currentPage === 0} onClick={() => setPage(currentPage - 1)} className="disabled:opacity-40">Previous</button>
      <span>{currentPage + 1} / {pages}</span>
      <button type="button" disabled={currentPage + 1 === pages} onClick={() => setPage(currentPage + 1)} className="disabled:opacity-40">Next</button>
    </div>}
  </div>;
}
