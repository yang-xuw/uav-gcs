import { open, save } from '@tauri-apps/plugin-dialog';
import { Download, Upload, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { ParameterProfile } from '../../../../../models/mavlink/hammer/parameterProfile';
import { parameterBatchActive } from '../../../../../models/parameters';
import { readParameterProfileFile, writeParameterProfileFile, cancelParameterBatch } from '../../../../../services/SessionBridge';
import { MAX_PROFILE_BATCH, parseParameterProfile, planProfileRestore } from '../../../../../services/mavlink/hammer/parameters/profile';
import { applyParameterProfile, captureParameterProfile, profileConnectionCurrent, readProfileDevice, PROFILE_BATCH_PREFIX, type ProfileDeviceContext } from '../../../../../services/mavlink/hammer/parameters/profileActions';
import { formatMavlinkParamValue } from '../../../../../store/session/parameterSlice';
import Button from '../../../../ui/Button';
import type { ParameterDevice } from '../../common/parameters/useParameterDevice';
import ParameterProfileSelection from './ParameterProfileSelection';

const FILE_FILTERS = [{ name: 'Parameter differences', extensions: ['json'] }];
const failureMessage = (error: unknown) => error instanceof Error ? error.message : String(error);

export default function ParameterProfileControls({ device }: { device: ParameterDevice }) {
  const { sessionId, generation, source, peerConnectedAtMs } = device;
  const [loaded, setLoaded] = useState<{ name: string; profile: ParameterProfile } | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [working, setWorking] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const mounted = useRef(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const context: ProfileDeviceContext | null = source ? { sessionId, generation, target: source, peerConnectedAtMs } : null;
  const plan = useMemo(() => loaded ? planProfileRestore(loaded.profile, device.params) : null, [loaded, device.params]);
  const selectedRows = plan?.rows.filter(row => selected.has(row.entry.name)) ?? [];
  const selectedIssues = selectedRows.filter(row => row.issue || !row.write);
  const needsReboot = selectedRows.some(row => row.rebootRequired);
  const batch = device.batch?.batchId.startsWith(PROFILE_BATCH_PREFIX) ? device.batch : undefined;
  const active = parameterBatchActive(batch);
  const unavailable = !device.live || !device.peerConnected || device.busy || working;
  const completed = batch?.items.filter(item => ['saved', 'verified'].includes(item.state)).length ?? 0;

  const exportFile = async () => {
    if (!context || unavailable) return;
    setError(''); setNotice(''); setWorking(true);
    try {
      const profile = captureParameterProfile(context);
      const path = await save({ title: 'Save parameter differences', filters: FILE_FILTERS,
        defaultPath: `hammer-parameters-${new Date().toISOString().slice(0, 10)}.json` });
      if (!path || !mounted.current) return;
      await writeParameterProfileFile(path, `${JSON.stringify(profile, null, 2)}\n`);
      if (mounted.current) setNotice(`Saved ${profile.parameters.length} non-default parameters to ${path}.`);
    } catch (error) { if (mounted.current) setError(failureMessage(error)); }
    finally { if (mounted.current) setWorking(false); }
  };

  const loadFile = async () => {
    if (!context || unavailable) return;
    setError(''); setNotice(''); setWorking(true);
    try {
      readProfileDevice(context);
      const path = await open({ title: 'Load parameter differences', filters: FILE_FILTERS, multiple: false, directory: false });
      if (typeof path !== 'string' || !mounted.current || !profileConnectionCurrent(context)) return;
      const profile = parseParameterProfile(await readParameterProfileFile(path));
      if (!mounted.current) return;
      const current = readProfileDevice(context);
      const available = planProfileRestore(profile, current.params);
      setLoaded({ name: path.split(/[\\/]/).pop() ?? path, profile });
      setSelected(new Set(available.rows.filter(row => row.write).map(row => row.entry.name)));
    } catch (error) { if (mounted.current) setError(failureMessage(error)); }
    finally { if (mounted.current) setWorking(false); }
  };

  const apply = async () => {
    if (!context || !loaded || unavailable || !selected.size || selectedIssues.length) return;
    setError(''); setNotice('');
    try { await applyParameterProfile(context, loaded.profile, selected); }
    catch (error) { if (mounted.current) setError(failureMessage(error)); }
  };
  const stop = async () => {
    if (!batch || !context) return;
    try { await cancelParameterBatch(sessionId, source?.peerId, batch.batchId); }
    catch (error) { if (mounted.current && profileConnectionCurrent(context)) setError(failureMessage(error)); }
  };

  return <section aria-label="Parameter files" className="shrink-0 border-b border-slate-800 bg-slate-900/30 px-4 py-2 text-xs">
    <div className="flex flex-wrap items-center gap-2">
      <Button size="sm" icon={<Download size={13} />} disabled={unavailable} onClick={() => void exportFile()}>Save differences…</Button>
      <Button size="sm" icon={<Upload size={13} />} disabled={unavailable} onClick={() => void loadFile()}>Load file…</Button>
      <span className="text-2xs text-slate-500">Save non-default values · Choose parameters before applying</span>
    </div>
    {error && <p role="alert" className="mt-2 whitespace-pre-wrap break-words text-amber-400">{error}</p>}
    {notice && <p role="status" className="mt-2 break-all text-emerald-400">{notice}</p>}
    {loaded && plan && <div className="mt-3 min-w-0 space-y-2">
      <div className="flex items-center justify-between gap-3">
        <p className="min-w-0 truncate text-slate-300" title={loaded.name}>{loaded.name} · {selected.size} / {plan.rows.length} selected</p>
        <button type="button" aria-label="Close parameter file" disabled={active} onClick={() => { setLoaded(null); setSelected(new Set()); }} className="rounded p-1 text-slate-500 hover:bg-slate-800 disabled:opacity-40"><X size={14} /></button>
      </div>
      <p className="text-2xs text-slate-500">Only selected parameters will be saved to the device. Other parameters keep their current values.</p>
      {loaded.profile.metadataHash !== (device.definitions?.metadataHash ?? null) && <p className="text-2xs text-amber-400">This file uses different parameter definitions. Review the names, values and compatibility below.</p>}
      <ParameterProfileSelection rows={plan.rows} selected={selected} onSelection={setSelected} disabled={active || working} />
      <div className="flex flex-wrap items-center gap-3">
        <Button size="sm" variant="primary" disabled={unavailable || !selected.size || selectedIssues.length > 0 || selected.size > MAX_PROFILE_BATCH} onClick={() => void apply()}>Apply selected ({selected.size})</Button>
        {selected.size > MAX_PROFILE_BATCH && <span className="text-amber-400">Select at most {MAX_PROFILE_BATCH} parameters per apply.</span>}
        {selectedIssues.length > 0 && <span className="text-amber-400">Deselect incompatible parameters before applying.</span>}
        {needsReboot && <span className="text-amber-400">Some selected parameters require a reboot.</span>}
        {!plan.rows.length && <span className="text-slate-400">This file contains no non-default parameters.</span>}
      </div>
    </div>}
    {batch && <div className="mt-2 space-y-1" aria-label="Parameter file application">
      <div role="status" className="flex flex-wrap items-center gap-3">
        <span className={batch.state === 'complete' ? 'text-emerald-400' : 'text-amber-400'}>
          {batch.state === 'checking' ? 'Checking current device values…' : batch.state === 'writing' ? `Saving ${completed} / ${batch.items.length}…`
            : batch.state === 'verifying' ? 'Verifying saved values…' : batch.state === 'complete' ? `Saved and verified ${batch.items.length} parameters.`
              : `Apply ${batch.state} · ${completed} / ${batch.items.length} acknowledged.`}
        </span>
        {active && <Button size="sm" onClick={() => void stop()}>Stop applying</Button>}
      </div>
      {batch.message && <p className="break-words text-amber-400">{batch.message}</p>}
      {!active && batch.state !== 'complete' && <p className="text-2xs text-slate-500">Already saved values remain on the device. Review the results before applying again.</p>}
      <details className="text-2xs text-slate-400"><summary className="cursor-pointer">Application results</summary>
        <ul className="mt-1 max-h-32 space-y-1 overflow-auto">{batch.items.map(item => <li key={item.parameterId} className="break-words">
          <span className="font-mono">{item.name} = {formatMavlinkParamValue(item.value)}</span> · {item.state}{item.message ? ` · ${item.message}` : ''}
        </li>)}</ul>
      </details>
    </div>}
  </section>;
}
