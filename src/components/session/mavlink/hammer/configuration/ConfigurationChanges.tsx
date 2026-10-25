import { formatMavlinkParamValue } from '../../../../../store/session/parameterSlice';
import type { ConfigurationEditor } from './useConfigurationEditor';

type ChangesModel = Pick<ConfigurationEditor, 'draft' | 'edits' | 'issues' | 'conflicts' | 'batch' | 'snapshot' | 'device' | 'schema' | 'disabled' | 'readReady' | 'reset' | 'resolveConflict'>;
export default function ConfigurationChanges({ configuration, close }: { configuration: ChangesModel; close: () => void }) {
  const { draft, edits, issues, conflicts, batch, snapshot, device, schema } = configuration;
  return <div className="space-y-4 text-xs">
    {issues.length > 0 && <div className="space-y-2"><p className="font-medium text-amber-400">Resolve before saving</p>{issues.map((issue, i) => <p key={i} className="text-2xs text-amber-300">{issue.message}</p>)}</div>}
    {Object.keys(edits).length > 0 && <div className="space-y-3"><p className="font-medium text-slate-300">Local changes</p>{Object.entries(edits).map(([key, value]) => {
      const id = Number(key), field = draft?.fields[id], conflict = conflicts.includes(id);
      return <div key={key} className="space-y-1.5"><p className="break-all font-mono text-2xs text-slate-300">{field?.name ?? key}</p>
        <p className="break-all font-mono text-2xs text-slate-500">{formatMavlinkParamValue(draft?.base[id] ?? null)} → <span className="text-emerald-300">{formatMavlinkParamValue(value)}</span></p>
        {conflict && <><p className="text-2xs text-amber-400">Device now: {formatMavlinkParamValue(snapshot.values[id])}</p><div className="flex gap-3">
          {[false, true].map(keep => <button key={String(keep)} type="button" disabled={configuration.disabled} className={`text-2xs disabled:opacity-40 ${keep ? 'text-emerald-400' : 'text-slate-300'}`}
            onClick={() => configuration.resolveConflict(id, snapshot.values[id], keep)}>{keep ? 'Keep my edit' : 'Use device value'}</button>)}
        </div></>}
      </div>;
    })}<button type="button" className="text-xs text-slate-400 hover:text-slate-200 disabled:opacity-40" disabled={device.busy || !configuration.readReady} onClick={() => { configuration.reset(); close(); }}>Discard local changes</button></div>}
    {batch && <div className="space-y-2"><p className="font-medium text-slate-300">Last save</p>{batch.message && <p className="text-2xs text-amber-400">{batch.message}</p>}{batch.items.map(item => <div key={item.parameterId}>
      <div className="flex items-start justify-between gap-3 text-2xs"><span className="min-w-0 break-all font-mono text-slate-400">{item.name}</span><span className={['saved', 'verified'].includes(item.state) ? 'text-emerald-400' : ['pending', 'writing'].includes(item.state) ? 'text-slate-500' : 'text-amber-400'}>{item.state}</span></div>
      {item.message && <p className="mt-1 text-2xs text-amber-400">{item.message}</p>}
    </div>)}</div>}
    {!Object.keys(edits).length && !batch && !issues.length && <p className="text-slate-500">No local changes.</p>}
    {Object.entries(snapshot.bindings).some(([, binding]) => binding.param?.metadata?.readOnly) && <p className="text-2xs text-slate-500">Some settings are read-only.</p>}
    {Object.entries(snapshot.bindings).filter(([, binding]) => binding.error).map(([key, binding]) => <p key={key} className="text-2xs text-slate-500">{schema[key].label}: {binding.error}</p>)}
  </div>;
}
