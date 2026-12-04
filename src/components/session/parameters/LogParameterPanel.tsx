import { Download } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { LogParameterSnapshot, LogParameterValue } from '../../../models/logParameters';
import { exportLogParameters, snapshotTime } from '../../../services/logParameters';
import { useSessionStore } from '../../../store/useSessionStore';
import ParameterWorkspace from '../mavlink/common/parameters/ParameterWorkspace';
import ParameterDetail from '../mavlink/common/parameters/ParameterDetail';

const EMPTY_SNAPSHOTS: LogParameterSnapshot[] = [];
const EMPTY_PARAMETERS: LogParameterValue[] = [];
const parameterKey = (param: LogParameterValue) => param.name;

export default function LogParameterPanel({ sessionId }: { sessionId: string }) {
  const snapshots = useSessionStore(state => state.logParameterSnapshotsBySession[sessionId] ?? EMPTY_SNAPSHOTS);
  const selected = useSessionStore(state => state.selectedLogParameterSnapshotBySession[sessionId]);
  const generation = useSessionStore(state => state.sessionGenerationById[sessionId] ?? 0);
  const loading = useSessionStore(state => state.sessionStatusById[sessionId] === 'loading');
  const selectSnapshot = useSessionStore(state => state.selectLogParameterSnapshot);
  const snapshot = snapshots.find(snapshot => snapshot.snapshotId === selected) ?? snapshots[0];
  const [working, setWorking] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const currentView = useRef<string | null>(null);
  const viewKey = `${sessionId}:${generation}:${snapshot?.snapshotId ?? ''}`;
  useEffect(() => {
    currentView.current = viewKey;
    return () => { currentView.current = null; };
  }, [viewKey]);
  const exportFile = async () => {
    if (!snapshot || working) return;
    const current = () => {
      const state = useSessionStore.getState();
      return currentView.current === viewKey && (state.sessionGenerationById[sessionId] ?? 0) === generation
        && state.logParameterSnapshotsBySession[sessionId]?.includes(snapshot) === true;
    };
    setWorking(true); setNotice(''); setError('');
    try {
      const path = await exportLogParameters(snapshot, current);
      if (path && current()) setNotice(`Saved ${snapshot.parameters.length} parameters to ${path}.`);
    } catch (error) {
      if (current()) setError(error instanceof Error ? error.message : String(error));
    } finally { setWorking(false); }
  };

  return <ParameterWorkspace params={snapshot?.parameters ?? EMPTY_PARAMETERS} getKey={parameterKey} contextKey={viewKey}
    summary={<><span className="font-mono text-xs text-slate-500">{snapshot?.parameters.length.toLocaleString() ?? 0}</span>
      <span className="rounded bg-slate-800 px-1.5 py-0.5 text-2xs text-slate-400">Read only</span></>}
    sourceControls={snapshots.length > 1
      ? <select aria-label="Parameter snapshot" title="Snapshot time since boot" value={snapshot?.snapshotId} disabled={working} onChange={event => selectSnapshot(sessionId, event.target.value)}
        className="h-8 max-w-full rounded-md border border-slate-700 bg-slate-900 px-2 text-xs text-slate-300">
        {snapshots.map((snapshot, index) => <option key={snapshot.snapshotId} value={snapshot.snapshotId}>Snapshot {index + 1} · {snapshotTime(snapshot.timestampUs)}</option>)}
      </select>
      : snapshot && <span className="text-xs text-slate-400" title="Time since boot">Snapshot · {snapshotTime(snapshot.timestampUs)}</span>}
    actions={<button type="button" disabled={!snapshot || working} onClick={() => void exportFile()}
      className="inline-flex h-8 items-center gap-1.5 rounded-md border border-slate-700 bg-slate-900 px-2.5 text-xs text-slate-300 hover:border-emerald-700 disabled:opacity-40">
      <Download size={13} />{working ? 'Exporting…' : 'Export parameters…'}</button>}
    afterHeader={(notice || error) && <div className="shrink-0 border-b border-slate-800 px-4 py-2 text-xs">
      {error && <p role="alert" className="break-words text-amber-400">{error}</p>}
      {notice && <p role="status" className="break-all text-emerald-400">{notice}</p>}
    </div>}
    emptyMessage={loading ? 'Reading parameter snapshots…' : 'This log contains no complete parameter snapshots.'}
    renderDetail={(param, metadata, close) => <ParameterDetail key={`${viewKey}:${param.name}`} param={param} metadata={metadata} onClose={close} />} />;
}
