import { useState } from 'react';
import type { ProfileRestoreRow } from '../../../../../services/mavlink/hammer/parameters/profile';
import { formatMavlinkParamValue } from '../../../../../store/session/parameterSlice';

const PAGE_SIZE = 50;

export default function ParameterProfileSelection({ rows, selected, onSelection, disabled }: {
  rows: ProfileRestoreRow[];
  selected: ReadonlySet<string>;
  onSelection: (selected: Set<string>) => void;
  disabled: boolean;
}) {
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(0);
  const filtered = rows.filter(row => row.entry.name.toLowerCase().includes(query.trim().toLowerCase()));
  const pages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const currentPage = Math.min(page, pages - 1);
  const shown = filtered.slice(currentPage * PAGE_SIZE, (currentPage + 1) * PAGE_SIZE);
  const unavailable = rows.filter(row => !row.write).length;
  const toggle = (name: string) => {
    const next = new Set(selected);
    if (next.has(name)) next.delete(name); else next.add(name);
    onSelection(next);
  };
  return <div className="space-y-2">
    <div className="flex flex-wrap items-center gap-3">
      <input aria-label="Filter file parameters" placeholder="Filter file parameters…" value={query} onChange={event => { setQuery(event.target.value); setPage(0); }}
        className="h-7 min-w-32 flex-1 rounded border border-slate-700 bg-slate-950 px-2 text-xs text-slate-300 outline-none focus:border-emerald-600" />
      <button type="button" disabled={disabled} onClick={() => onSelection(new Set(rows.filter(row => row.write).map(row => row.entry.name)))} className="text-emerald-400 disabled:opacity-40">Select all compatible</button>
      <button type="button" disabled={disabled || !selected.size} onClick={() => onSelection(new Set())} className="text-slate-400 disabled:opacity-40">Select none</button>
    </div>
    {unavailable > 0 && <p className="text-2xs text-amber-400">{unavailable} parameters cannot be applied; reasons are shown below.</p>}
    <div className="max-h-48 overflow-auto rounded border border-slate-800">
      <table className="w-full table-fixed text-left text-2xs" aria-label="Parameters to apply">
        <thead className="sticky top-0 bg-slate-900 text-slate-500"><tr><th className="w-9"><span className="sr-only">Apply</span></th><th className="w-2/5 py-2 font-medium">Parameter</th><th className="px-2 py-2 font-medium">Device value</th><th className="px-2 py-2 font-medium">File value</th></tr></thead>
        <tbody>{shown.map(row => <tr key={row.entry.name} className="border-t border-slate-800 align-top">
          <td className="p-2"><input type="checkbox" aria-label={`Apply ${row.entry.name}`} checked={selected.has(row.entry.name)}
            disabled={disabled || !row.write && !selected.has(row.entry.name)} onChange={() => toggle(row.entry.name)} className="accent-emerald-500" /></td>
          <td className="break-all py-2 pr-2"><span className="font-mono text-slate-300">{row.entry.name}</span><span className="mt-0.5 block text-slate-500">{row.entry.type}{row.entry.elementCount > 1 ? `[${row.entry.elementCount}]` : ''}</span>
            {(row.issue || !row.write) && <span className="mt-0.5 block text-amber-400">{row.issue ?? 'Read-only · already matches'}</span>}</td>
          <td className="break-all px-2 py-2 font-mono text-slate-400">{formatMavlinkParamValue(row.current ?? null)}</td>
          <td className="break-all px-2 py-2 font-mono text-cyan-300">{formatMavlinkParamValue(row.entry.value)}</td>
        </tr>)}</tbody>
      </table>
      {!shown.length && <p className="p-3 text-slate-500">No matching parameters.</p>}
    </div>
    {pages > 1 && <div className="flex items-center justify-end gap-3 text-2xs text-slate-400">
      <button type="button" disabled={currentPage === 0} onClick={() => setPage(currentPage - 1)} className="disabled:opacity-40">Previous</button>
      <span>{currentPage + 1} / {pages}</span>
      <button type="button" disabled={currentPage + 1 === pages} onClick={() => setPage(currentPage + 1)} className="disabled:opacity-40">Next</button>
    </div>}
  </div>;
}
