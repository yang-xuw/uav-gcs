import { X } from 'lucide-react';
import { useEffect, useState, useSyncExternalStore } from 'react';
import type { ChannelSampleMap } from '../../../data/ChannelSampleBuffer';
import type { PlotAxisRange, PlotFieldOption } from '../../../models/plot';
import type { RequestResult } from '../../../services/LatestRequestQueue';
import { fmtNumber } from '../plot/format';
import type { SessionAnalysis } from './SessionAnalysis';
import { StatisticsReader, type StatisticsResult } from './StatisticsReader';

export default function IntervalStatistics({ analysis, range: localRange, fields, samples, offsetMs, decimals, onClose, onMeasure }: {
  analysis: SessionAnalysis; range: PlotAxisRange; fields: PlotFieldOption[]; samples: ChannelSampleMap;
  offsetMs: number; decimals: number; onClose: () => void; onMeasure: () => void;
}) {
  const selection = useSyncExternalStore(analysis.subscribe, analysis.getSnapshot);
  const range = selection.linked ? selection.interval ?? localRange : localRange;
  const [reader] = useState(() => new StatisticsReader());
  const [result, setResult] = useState<RequestResult<StatisticsResult> | null>(null);
  useEffect(() => () => reader.dispose(), [reader]);
  useEffect(() => {
    reader.request({ keys: fields.map(field => field.channelKey), samples, range, offsetMs }, outcome => setResult(outcome));
  }, [reader, fields, samples, range, offsetMs]);
  const pending = result?.data?.range.min !== range.min || result?.data?.range.max !== range.max;
  const shown = result?.data?.range ?? range;
  return <section aria-label="Interval statistics" className="border-t border-slate-800 bg-slate-900 px-3 py-2 text-xs text-slate-300">
    <div className="mb-2 flex flex-wrap items-center gap-x-3 gap-y-1">
      <span className="font-medium">Interval statistics</span>
      <span className="font-mono">A {shown.min.toFixed(3)} · B {shown.max.toFixed(3)} s · Δt {(shown.max - shown.min).toFixed(3)} s</span>
      {pending && !result?.error && <span role="status" className="text-slate-500">Calculating…</span>}
      <div className="flex-1" />
      <button type="button" onClick={onMeasure} className="rounded px-2 py-1 hover:bg-slate-800">Select again</button>
      <button type="button" onClick={onClose} aria-label="Close interval statistics" className="rounded p-1 hover:bg-slate-800"><X size={14} /></button>
    </div>
    {result?.error ? <p role="alert" className="text-amber-400">{result.error}</p> : <div className="overflow-x-auto">
      <table className="w-full whitespace-nowrap text-right font-mono tabular-nums">
        <thead className="text-2xs text-slate-500"><tr>{['Curve', 'Samples', 'Min', 'Max', 'Mean', 'Std dev', 'RMS', 'Δ value'].map((name, index) =>
          <th key={name} className={`px-2 pb-1 font-normal ${index === 0 ? 'text-left' : ''}`}>{name}</th>)}</tr></thead>
        <tbody>{result?.data?.rows.map(row => {
          const field = fields.find(field => field.channelKey === row.key);
          return <tr key={row.key}><td className="px-2 py-0.5 text-left">{field?.displayName ?? row.key}{field?.unit ? ` (${field.unit})` : ''}</td>
            <td className="px-2" title={`${row.missing} missing values excluded`}>{row.count.toLocaleString()}</td>
            {[row.min, row.max, row.mean, row.stdDev, row.rms, row.delta].map((value, index) => <td key={index} className="px-2">{value === null ? '—' : fmtNumber(value, decimals)}</td>)}
          </tr>;
        })}</tbody>
      </table>
    </div>}
  </section>;
}
