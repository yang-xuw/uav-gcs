import { parameterBatchActive, type ParameterBatchProgress } from '../../../../../models/parameters';
import { formatMavlinkParamValue } from '../../../../../store/session/parameterSlice';
import Button from '../../../../ui/Button';

function progressLabel(batch: ParameterBatchProgress, completed: number) {
  switch (batch.state) {
    case 'checking': return 'Checking current device values…';
    case 'writing': return `Saving ${completed} / ${batch.items.length}…`;
    case 'verifying': return 'Verifying saved values…';
    case 'complete': return `Saved and verified ${batch.items.length} parameters.`;
    default: return `Apply ${batch.state} · ${completed} / ${batch.items.length} acknowledged.`;
  }
}

export default function ParameterProfileProgress({ batch, onStop }: {
  batch: ParameterBatchProgress;
  onStop: () => void;
}) {
  const active = parameterBatchActive(batch);
  const completed = batch.items.filter(item => ['saved', 'verified'].includes(item.state)).length;
  return <div className="space-y-1 text-xs" aria-label="Parameter file application">
    <div role="status" className="flex flex-wrap items-center gap-3">
      <span className={batch.state === 'complete' ? 'text-emerald-400' : 'text-amber-400'}>{progressLabel(batch, completed)}</span>
      {active && <Button size="sm" onClick={onStop}>Stop applying</Button>}
    </div>
    {batch.message && <p className="break-words text-amber-400">{batch.message}</p>}
    {!active && batch.state !== 'complete' && <p className="text-2xs text-slate-500">Already saved values remain on the device.</p>}
    <details className="text-2xs text-slate-400">
      <summary className="cursor-pointer">Application results</summary>
      <ul className="plot-scrollbar mt-1 max-h-24 space-y-1 overflow-auto">{batch.items.map(item => <li key={item.parameterId} className="break-words">
        <span className="font-mono">{item.name} = {formatMavlinkParamValue(item.value)}</span> · {item.state}{item.message ? ` · ${item.message}` : ''}
      </li>)}</ul>
    </details>
  </div>;
}
