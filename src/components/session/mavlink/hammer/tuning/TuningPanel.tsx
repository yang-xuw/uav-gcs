import { Check, RefreshCw, SlidersVertical, Square } from 'lucide-react';
import { TUNING_FIELDS, type TuningDraft } from '../../../../../models/mavlink/hammer/tuning';
import { useSessionStore } from '../../../../../store/useSessionStore';
import type { ParameterDevice } from '../../common/parameters/useParameterDevice';
import { useConfigurationEditor } from '../configuration/useConfigurationEditor';
import ConfigurationMenu from '../../common/parameters/ConfigurationMenu';
import ConfigurationChanges from '../configuration/ConfigurationChanges';
import { GainMatrix, TuningLimits } from './TuningFields';
import './TuningPanel.css';
import TuningResponses from './TuningResponses';

export default function TuningPanel({ device }: { device: ParameterDevice }) {
  const target = device.source?.key ?? '';
  const draft = useSessionStore(state => state.tuningConfigurationBySession[device.sessionId]?.targets[target]);
  const sync = useSessionStore(state => state.syncTuningDraft);
  const editDraft = useSessionStore(state => state.editTuningDraft);
  const resetDraft = useSessionStore(state => state.resetTuningDraft);
  const resolveConflict = useSessionStore(state => state.resolveTuningConflict);
  const editor = useConfigurationEditor(device, TUNING_FIELDS, draft, { sync, editDraft, resetDraft, resolveConflict }, { label: 'tuning parameters', purpose: 'tuning' });
  const { snapshot, values, disabled, edit, batch, saving, block } = editor;
  const controls = { snapshot, values, disabled, edit }, view = draft?.view ?? 'attitude';
  const showResponses = view !== 'limits' && Boolean(device.source);
  const changeCount = Object.keys(editor.edits).length;
  const setView = (view: TuningDraft['view']) => useSessionStore.getState().updateTuningView(device.sessionId, target, view);
  const saved = batch?.items.filter(item => ['saved', 'verified'].includes(item.state)).length ?? 0;
  const progress = batch?.state === 'checking' ? 'Checking current values…' : batch?.state === 'verifying' ? 'Verifying saved values…' : `Saving ${saved} / ${batch?.items.length ?? 0}`;
  const status = saving ? progress : device.loading ? `Reading parameters… ${device.activity?.received ?? 0} / ${device.activity?.total ?? 0}`
    : device.activity?.state === 'error' ? device.activity.message ?? 'Parameter read failed' : block || (batch?.state === 'complete' ? 'Saved and verified' : batch?.message);
  return <div className="tuning-workspace flex h-full min-h-0 flex-col bg-slate-950 text-slate-200">
    <header className="flex min-h-[80px] shrink-0 flex-wrap items-center gap-2 px-6 py-4">
      <div><h3 className="inline-flex items-center gap-2 text-sm font-semibold"><SlidersVertical size={16} className="text-emerald-400" />Tuning</h3><div className="mt-1 text-2xs text-slate-500">Control gains &amp; limits</div></div><div className="flex-1" />
      {device.sources.length > 1 && <select aria-label="Tuning device" className="tuning-device" value={device.source?.key ?? ''} onChange={event => device.setSourceChoice(event.target.value)}>{device.sources.map(source => <option key={source.key} value={source.key}>{source.label}</option>)}</select>}
      <ConfigurationMenu label="Tuning configuration changes" width={410} button={<span className={`text-xs ${editor.issues.length || editor.conflicts.length ? 'text-amber-400' : 'text-slate-400'}`}>{changeCount ? `${changeCount} changed` : 'Changes'}</span>} className="rounded px-2 py-2 hover:bg-slate-900">{close => <ConfigurationChanges configuration={editor} close={close} />}</ConfigurationMenu>
      <button type="button" aria-label="Read tuning configuration" title="Read configuration" disabled={device.busy || !device.live || !device.peerConnected || !device.source} onClick={() => void device.refresh()} className="tuning-icon"><RefreshCw size={15} className={device.loading ? 'animate-spin' : ''} /></button>
      {saving ? <button type="button" onClick={editor.stop} className="inline-flex items-center gap-1.5 rounded-md bg-slate-800 px-3 py-2 text-xs"><Square size={12} />Stop saving</button>
        : <button type="button" disabled={Boolean(block) || !changeCount} title={block || 'Save changed parameters'} onClick={() => void editor.submit()} className="inline-flex items-center gap-1.5 rounded-md bg-emerald-500/15 px-3 py-2 text-xs font-medium text-emerald-300 disabled:bg-slate-800 disabled:text-slate-500"><Check size={13} />Save changes</button>}
    </header>
    {status && <div role="status" className="flex shrink-0 flex-wrap items-center gap-3 border-t border-slate-800 bg-slate-900/30 px-6 py-2 text-2xs text-slate-400"><span>{status}</span>{editor.definitionChanged && <button type="button" disabled={device.busy} onClick={editor.reset} className="text-emerald-400">Discard local changes</button>}</div>}
    <div className="plot-scrollbar min-h-0 flex-1 overflow-y-auto border-t border-slate-800 px-6 py-5">
      <nav className="tuning-segments" aria-label="Tuning sections">{(['attitude', 'position', 'limits'] as const).map(item => <button type="button" key={item} aria-pressed={view === item} onClick={() => setView(item)}>{item === 'attitude' ? 'Attitude & rates' : item === 'position' ? 'Position & velocity' : 'Thrust & limits'}</button>)}</nav>
      {editor.readReady && Object.keys(snapshot.fields).length === 0 && <p className="mt-5 text-xs text-amber-400">This firmware does not expose compatible control parameters.</p>}
      <div className={showResponses ? 'tuning-with-responses' : undefined}>
        {view === 'limits' ? <TuningLimits {...controls} /> : <GainMatrix {...controls} mode={view} />}
        {showResponses && device.source && <TuningResponses sessionId={device.sessionId} target={target} source={device.source} mode={view} live={device.live && device.peerConnected} now={editor.now} generation={device.generation} />}
      </div>
    </div>
  </div>;
}
