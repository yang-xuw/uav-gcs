import { Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import type { DerivedChannel, PlotMessageOption } from '../../../models/plot';
import Modal from '../../ui/Modal';
import { compileExpression } from './expression';

const inputClass = 'h-8 min-w-0 rounded border border-slate-700 bg-slate-950 px-2 text-xs text-slate-200 outline-none focus:border-emerald-500';
const blank = (): DerivedChannel => ({ id: crypto.randomUUID(), name: '', unit: '', expression: 'A - B',
  inputs: [{ alias: 'A', channelKey: '' }, { alias: 'B', channelKey: '' }], interpolation: 'linear' });

export default function DerivedChannelsDialog({ definitions, messages, onSave, onDelete, onClose }: {
  definitions: DerivedChannel[]; messages: PlotMessageOption[];
  onSave: (definition: DerivedChannel) => void; onDelete: (id: string) => void; onClose: () => void;
}) {
  const [draft, setDraft] = useState(blank);
  const [error, setError] = useState('');
  const [filter, setFilter] = useState('');
  const editing = definitions.some(definition => definition.id === draft.id);
  const save = () => {
    try {
      if (!draft.name.trim()) throw new Error('Enter a name for the curve.');
      if (draft.inputs.some(input => !input.channelKey || !messages.some(message => message.fields.some(field => field.channelKey === input.channelKey)))) {
        throw new Error('Select an available field for every input.');
      }
      compileExpression(draft.expression, draft.inputs.map(input => input.alias));
      onSave({ ...draft, name: draft.name.trim(), unit: draft.unit.trim() });
      setDraft(blank()); setError('');
    } catch (error) { setError(error instanceof Error ? error.message : String(error)); }
  };
  return <Modal open title="Calculated curves" onClose={onClose} widthClassName="w-[680px]">
    <div className="space-y-4 p-4 text-xs text-slate-300">
      {definitions.length > 0 && <div className="max-h-32 space-y-1 overflow-y-auto rounded border border-slate-800 p-1">
        {definitions.map(definition => <div key={definition.id} className="flex items-center gap-2 rounded px-2 hover:bg-slate-800">
          <button type="button" className="flex min-w-0 flex-1 items-center gap-3 py-2 text-left" onClick={() => { setDraft(definition); setError(''); }}>
            <span className="truncate font-medium">{definition.name}</span><span className="truncate font-mono text-slate-500">{definition.expression}</span>
          </button>
          <button type="button" aria-label={`Delete calculated curve ${definition.name}`} className="p-1 text-slate-500 hover:text-red-400"
            onClick={() => { onDelete(definition.id); if (draft.id === definition.id) setDraft(blank()); }}><Trash2 size={14} /></button>
        </div>)}
      </div>}
      <div className="flex items-center gap-3">
        <label className="flex min-w-0 flex-1 items-center gap-2">Name<input aria-label="Calculated curve name" value={draft.name} className={`${inputClass} flex-1`}
          onChange={event => setDraft({ ...draft, name: event.target.value })} placeholder="e.g. Rate error" /></label>
        <label className="flex items-center gap-2">Unit<input aria-label="Calculated curve unit" value={draft.unit} className={`${inputClass} w-20`}
          onChange={event => setDraft({ ...draft, unit: event.target.value })} placeholder="rad/s" /></label>
      </div>
      <div className="space-y-2">
        <input aria-label="Filter calculation fields" value={filter} onChange={event => setFilter(event.target.value)} placeholder="Filter messages or fields…" className={`${inputClass} w-full`} />
        {draft.inputs.map((input, index) => <div key={input.alias} className="flex items-center gap-2">
          <span className="w-5 font-mono text-emerald-400">{input.alias}</span>
          <select aria-label={`Input ${input.alias}`} value={input.channelKey} className={`${inputClass} flex-1`}
            onChange={event => setDraft({ ...draft, inputs: draft.inputs.map((entry, slot) => slot === index ? { ...entry, channelKey: event.target.value } : entry) })}>
            <option value="">Select field…</option>
            {input.channelKey && !messages.some(message => message.fields.some(field => field.channelKey === input.channelKey)) && <option value={input.channelKey}>Unavailable: {input.channelKey}</option>}
            {messages.map(message => {
              const fields = message.fields.filter(field => field.channelKey === input.channelKey || `${message.displayName} ${field.displayName}`.toLowerCase().includes(filter.toLowerCase()));
              return fields.length ? <optgroup key={message.messageName} label={message.displayName}>{fields.map(field =>
                <option key={field.channelKey} value={field.channelKey}>{message.displayName} · {field.displayName}{field.unit ? ` (${field.unit})` : ''}</option>)}</optgroup> : null;
            })}
          </select>
          <button type="button" aria-label={`Remove input ${input.alias}`} disabled={draft.inputs.length <= 1} className="p-1 text-slate-500 hover:text-red-400 disabled:opacity-30"
            onClick={() => setDraft({ ...draft, inputs: draft.inputs.filter((_, slot) => slot !== index) })}><Trash2 size={13} /></button>
        </div>)}
        <button type="button" disabled={draft.inputs.length >= 26} className="flex items-center gap-1 text-emerald-400 disabled:opacity-40" onClick={() => {
          const alias = [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'].find(alias => !draft.inputs.some(input => input.alias === alias))!;
          setDraft({ ...draft, inputs: [...draft.inputs, { alias, channelKey: '' }] });
        }}><Plus size={13} />Add input</button>
      </div>
      <label className="block space-y-1"><span>Formula</span><input aria-label="Calculation formula" value={draft.expression} className={`${inputClass} w-full font-mono`}
        title="+ − * / % ^ · abs, sqrt, min, max, hypot, sin, cos, tan, atan2, pow · pi · Angles in radians"
        onChange={event => setDraft({ ...draft, expression: event.target.value })} /></label>
      <label className="flex items-center gap-3">Align other inputs
        <select aria-label="Calculation alignment" value={draft.interpolation} className={inputClass}
          onChange={event => setDraft({ ...draft, interpolation: event.target.value as DerivedChannel['interpolation'] })}>
          <option value="linear">Linear interpolation</option><option value="previous">Previous sample</option>
        </select>
      </label>
      {error && <p role="alert" className="text-amber-400">{error}</p>}
      <div className="flex justify-end gap-2 border-t border-slate-800 pt-3">
        {editing && <button type="button" onClick={() => { setDraft(blank()); setError(''); }} className="rounded px-3 py-1.5 hover:bg-slate-800">New curve</button>}
        <button type="button" onClick={onClose} className="rounded px-3 py-1.5 hover:bg-slate-800">Done</button>
        <button type="button" onClick={save} className="rounded bg-emerald-700 px-3 py-1.5 text-white hover:bg-emerald-600">{editing ? 'Save changes' : 'Add curve'}</button>
      </div>
    </div>
  </Modal>;
}
