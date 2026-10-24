import { Check, Pencil, RotateCcw, X } from 'lucide-react';
import { useState } from 'react';
import type { ParameterActivity, ParameterMetadata, ParameterValue } from '../../../../models/parameters';
import type { MavlinkParameterValue } from '../../../../models/session';
import { formatMavlinkParamValue } from '../../../../store/session/parameterSlice';
import Button from '../../../ui/Button';
import { displayParameterValue, parameterDraft, parameterEditable, parameterType, parameterTypeLabel, parseParameterDraft } from './parameterModel';

export default function ParameterDetail({ param, metadata, disabled, pending, activity, onClose, onSave }: {
  param: MavlinkParameterValue; metadata: ParameterMetadata; disabled: boolean; pending: boolean; activity?: ParameterActivity;
  onClose: () => void; onSave: (value: ParameterValue) => Promise<boolean>;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const edit = () => { setDraft(parameterDraft(param.value)); setEditing(true); setError(null); };
  const save = async () => {
    if (disabled || pending || sending) return;
    try {
      const value = parseParameterDraft(param, metadata, draft);
      setError(null); setSending(true);
      if (await onSave(value)) setEditing(false);
    } catch (error) { setError(error instanceof Error ? error.message : String(error)); }
    finally { setSending(false); }
  };
  const editable = parameterEditable(param, metadata);
  const state = param.protocol === 'hammer' && activity && activity.parameterId === param.parameterId ? activity.state : null;
  const array = Array.isArray(param.value);
  const type = parameterType(param);
  const options = typeof param.value === 'number' ? metadata.values : undefined;
  const selectedOption = draft.trim() ? options?.find(option => option.value === Number(draft)) : undefined;
  const inputDisabled = disabled || sending || pending;
  return <aside className="parameter-detail plot-scrollbar min-h-0 overflow-auto border-t border-slate-800 bg-slate-900/30 p-4" aria-label="Parameter details">
    <div className="mb-3 flex items-start justify-between gap-2">
      <div className="min-w-0"><h3 className="break-all font-mono text-sm font-medium text-slate-200">{param.name}</h3>
        <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-2xs text-slate-500"><span>{parameterTypeLabel(param)}</span>
          {metadata.unit && <span>{metadata.unit}</span>}{param.parameterId !== undefined && <span>ID {param.parameterId}</span>}<span>{param.systemId}/{param.componentId}</span></div></div>
      <button type="button" aria-label="Close parameter details" title="Close details" onClick={onClose} className="rounded p-1 text-slate-500 hover:bg-slate-800 hover:text-slate-200"><X size={14} /></button>
    </div>
    {metadata.summary && <p className="mb-2 text-sm text-slate-300">{metadata.summary}</p>}
    {metadata.description && metadata.description !== metadata.summary && <p className="mb-4 whitespace-pre-wrap text-xs leading-5 text-slate-400">{metadata.description}</p>}
    <div className="mb-4 flex items-start justify-between gap-3">
      <div className="min-w-0"><div className="mb-1 text-2xs text-slate-500">Current value</div><div className="select-text break-all font-mono text-sm text-cyan-300">{displayParameterValue(param, metadata)}</div></div>
      {!editing && editable && <Button size="sm" icon={<Pencil size={12} />} disabled={disabled || pending} onClick={edit}>Edit</Button>}
    </div>
    {(pending || state === 'saved' || state === 'storage-error' || state === 'unconfirmed') && <div role="status" className={`mb-3 text-xs ${state === 'saved' ? 'text-emerald-400' : 'text-amber-400'}`}>
      {pending ? 'Waiting for confirmation…' : state === 'saved' ? 'Saved to device' : state === 'storage-error' ? 'RAM updated · save failed' : 'Save not confirmed'}
    </div>}
    {param.readError && <p className="mb-3 text-xs text-amber-400">{param.readError}</p>}
    {editing && <form onSubmit={event => { event.preventDefault(); void save(); }} className="mb-4 space-y-2">
      {Boolean(options?.length) && <>
        <label className="block text-xs text-slate-400" htmlFor="parameter-option">Option</label>
        <select id="parameter-option" value={selectedOption === undefined ? '' : String(selectedOption.value)}
          onChange={event => setDraft(event.target.value)} disabled={inputDisabled} autoFocus
          className="h-9 w-full rounded-lg border border-emerald-800 bg-slate-950 px-2 text-sm text-slate-200 outline-none focus:border-emerald-500">
          <option value="" disabled>Custom value</option>
          {options?.map(option => <option key={option.value} value={option.value}>{option.label} ({option.value})</option>)}
        </select>
      </>}
      <label className="block text-xs text-slate-400" htmlFor="parameter-draft">{options?.length ? 'Numeric value' : 'New value'}</label>
      {type === 'bool' && !array ? <select id="parameter-draft" value={draft} onChange={event => setDraft(event.target.value)} disabled={inputDisabled}
        className="h-9 w-full rounded-lg border border-emerald-800 bg-slate-950 px-2 font-mono text-sm text-slate-200"><option value="false">false</option><option value="true">true</option></select>
        : <textarea id="parameter-draft" value={draft} rows={array || type === 'string' ? 3 : 1} onChange={event => setDraft(event.target.value)} autoFocus={!options?.length} disabled={inputDisabled}
          onKeyDown={event => { if (event.key === 'Escape') setEditing(false); else if (event.key === 'Enter' && !event.shiftKey && !array && type !== 'string') { event.preventDefault(); void save(); } }}
          className="w-full resize-y rounded-lg border border-emerald-800 bg-slate-950 px-2 py-2 font-mono text-sm text-slate-200 outline-none focus:border-emerald-500" />}
      {error && <p role="alert" className="text-xs text-red-400">{error}</p>}
      <div className="flex flex-wrap gap-2"><Button type="submit" size="sm" variant="primary" icon={<Check size={13} />} disabled={inputDisabled}>{sending ? 'Sending…' : 'Save'}</Button>
        <Button size="sm" disabled={sending} onClick={() => setEditing(false)}>Cancel</Button>
        {metadata.defaultValue !== undefined && metadata.defaultValue !== null && <Button size="sm" variant="ghost" icon={<RotateCcw size={12} />} disabled={sending} onClick={() => setDraft(parameterDraft(metadata.defaultValue!))}>Use default</Button>}</div>
    </form>}
    <dl className="space-y-2 text-xs">
      {([['Default', metadata.defaultValue], ['Minimum', metadata.min], ['Maximum', metadata.max]] as const)
        .filter(([, value]) => value !== undefined && value !== null).map(([label, value]) => <div key={label} className="flex items-start justify-between gap-4"><dt className="text-slate-500">{label}</dt><dd className="break-all text-right font-mono text-slate-300">{formatMavlinkParamValue(value!)}</dd></div>)}
      {metadata.normLimits && <div className="flex justify-between gap-4"><dt className="text-slate-500">Vector norm</dt><dd className="font-mono text-slate-300">{metadata.normLimits.map(value => value ?? '—').join(' – ')}</dd></div>}
    </dl>
    {metadata.rebootRequired && <p className="mt-3 text-xs text-amber-400">Reboot required to apply this parameter.</p>}
  </aside>;
}
