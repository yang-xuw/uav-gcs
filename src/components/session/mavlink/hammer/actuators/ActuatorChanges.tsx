import { ACTUATOR_FIELD_BY_ID, type ActuatorDraft, type ActuatorIssue, type ActuatorSelection, type ActuatorValues } from '../../../../../models/mavlink/hammer/actuators';
import type { ParameterBatchProgress } from '../../../../../models/parameters';
import { formatMavlinkParamValue } from '../../../../../store/session/parameterSlice';
import { useSessionStore } from '../../../../../store/useSessionStore';

export default function ActuatorChanges({ sessionId, target, draft, current, conflicts, issues, batch, onSelect, close, disabled }: {
  sessionId: string; target: string; draft: ActuatorDraft; current: ActuatorValues; conflicts: number[]; issues: ActuatorIssue[];
  batch?: ParameterBatchProgress; onSelect: (owner: ActuatorSelection) => void; close: () => void; disabled: boolean;
}) {
  return <div className="space-y-4 text-xs">
    {issues.length > 0 && <div className="space-y-2"><p className="font-medium text-amber-400">Resolve before saving</p>{issues.map((issue, index) => <button key={index} type="button" className="block w-full text-left leading-5 text-amber-300/80" onClick={() => { if (issue.owner) onSelect(issue.owner); close(); }}>{issue.message}</button>)}</div>}
    {Object.keys(draft.edits).length > 0 && <div className="space-y-3"><p className="font-medium text-slate-300">Local changes</p>{Object.entries(draft.edits).map(([key, value]) => {
      const id = Number(key), field = ACTUATOR_FIELD_BY_ID.get(id), conflict = conflicts.includes(id);
      return <div key={key} className="space-y-1.5"><button type="button" className="break-all text-left font-mono text-2xs text-slate-300" onClick={() => { if (field?.owner) onSelect(field.owner); close(); }}>{field?.name ?? key}</button>
        <p className="break-all font-mono text-2xs text-slate-500">{formatMavlinkParamValue(draft.base[id])} → <span className="text-emerald-300">{formatMavlinkParamValue(value)}</span></p>
        {conflict && <><p className="break-all text-2xs text-amber-400">Device now: {formatMavlinkParamValue(current[id])}</p><div className="flex gap-3">
          <button type="button" disabled={disabled} className="text-2xs text-slate-300" onClick={() => useSessionStore.getState().resolveActuatorConflict(sessionId, target, id, current[id], false)}>Use device value</button>
          <button type="button" disabled={disabled} className="text-2xs text-emerald-400" onClick={() => useSessionStore.getState().resolveActuatorConflict(sessionId, target, id, current[id], true)}>Keep my edit</button>
        </div></>}
      </div>;
    })}</div>}
    {batch && <div className="space-y-2"><p className="font-medium text-slate-300">Last save</p>{batch.message && <p className="text-amber-400">{batch.message}</p>}{batch.items.map(item => <div key={item.parameterId} className="flex items-start justify-between gap-4 text-2xs">
      <span className="min-w-0 break-all font-mono text-slate-400" title={item.message ?? ''}>{item.name}</span><span className={`shrink-0 ${['saved', 'verified'].includes(item.state) ? 'text-emerald-400' : ['pending', 'writing'].includes(item.state) ? 'text-slate-500' : 'text-amber-400'}`}>{item.state}</span>
    </div>)}</div>}
    {!Object.keys(draft.edits).length && !issues.length && !batch && <p className="text-slate-500">No local changes.</p>}
  </div>;
}
