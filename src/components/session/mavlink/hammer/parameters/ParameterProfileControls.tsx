import { open, save } from '@tauri-apps/plugin-dialog';
import { Download, Upload } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { ParameterExportScope } from '../../../../../models/mavlink/hammer/parameterProfile';
import { readParameterProfileFile, writeParameterProfileFile, cancelParameterBatch } from '../../../../../services/SessionBridge';
import { parseParameterProfile, planProfileRestore } from '../../../../../services/mavlink/hammer/parameters/profile';
import {
  applyParameterProfile, captureParameterProfile, profileConnectionCurrent, readProfileDevice,
  PROFILE_BATCH_PREFIX, type ProfileDeviceContext,
} from '../../../../../services/mavlink/hammer/parameters/profileActions';
import Button from '../../../../ui/Button';
import type { ParameterDevice } from '../../common/parameters/useParameterDevice';
import ParameterProfileDialog, { type ParameterProfilePreview } from './ParameterProfileDialog';
import ParameterProfileProgress from './ParameterProfileProgress';

const FILE_FILTERS = [{ name: 'Parameter files', extensions: ['json'] }];
const failureMessage = (error: unknown) => error instanceof Error ? error.message : String(error);

export default function ParameterProfileControls({ device }: { device: ParameterDevice }) {
  const { sessionId, generation, source, peerConnectedAtMs } = device;
  const [preview, setPreview] = useState<ParameterProfilePreview | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [working, setWorking] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const context: ProfileDeviceContext | null = source ? { sessionId, generation, target: source, peerConnectedAtMs } : null;
  const batch = device.batch?.batchId.startsWith(PROFILE_BATCH_PREFIX) ? device.batch : undefined;
  const unavailable = !device.live || !device.peerConnected || device.busy || working;

  const previewExport = (scope: ParameterExportScope) => {
    if (!context || unavailable) return;
    setError('');
    setNotice('');
    try {
      setPreview({ kind: 'save', snapshot: captureParameterProfile(context, scope) });
    } catch (error) {
      setError(failureMessage(error));
    }
  };

  const exportFile = async () => {
    if (!context || preview?.kind !== 'save' || unavailable) return;
    const { profile } = preview.snapshot;
    const all = profile.format === 'uav-gcs-parameters';
    setError('');
    setWorking(true);
    try {
      const path = await save({
        title: all ? 'Save all parameters' : 'Save parameter differences',
        filters: FILE_FILTERS,
        defaultPath: `hammer-parameters-${all ? 'all' : 'diff'}-${profile.createdAt.slice(0, 10)}.json`,
      });
      if (!path || !mounted.current || !profileConnectionCurrent(context)) return;
      // Save exactly the values reviewed in the preview, even if telemetry changed meanwhile.
      await writeParameterProfileFile(path, `${JSON.stringify(profile, null, 2)}\n`);
      if (mounted.current) {
        setNotice(`Saved ${profile.parameters.length} parameters to ${path}.`);
        setPreview(null);
      }
    } catch (error) {
      if (mounted.current) setError(failureMessage(error));
    } finally {
      if (mounted.current) setWorking(false);
    }
  };

  const loadFile = async () => {
    if (!context || unavailable) return;
    setError('');
    setNotice('');
    setWorking(true);
    try {
      readProfileDevice(context);
      const path = await open({ title: 'Load parameters', filters: FILE_FILTERS, multiple: false, directory: false });
      if (typeof path !== 'string' || !mounted.current || !profileConnectionCurrent(context)) return;
      const profile = parseParameterProfile(await readParameterProfileFile(path));
      if (!mounted.current) return;
      const current = readProfileDevice(context);
      const available = planProfileRestore(profile, current.params);
      setPreview({ kind: 'load', name: path.split(/[\\/]/).pop() ?? path, profile });
      setSelected(new Set(available.rows.filter(row => row.write).map(row => row.entry.name)));
    } catch (error) {
      if (mounted.current) setError(failureMessage(error));
    } finally {
      if (mounted.current) setWorking(false);
    }
  };

  const apply = async () => {
    if (!context || preview?.kind !== 'load' || unavailable || !selected.size) return;
    setError('');
    setNotice('');
    try {
      await applyParameterProfile(context, preview.profile, selected);
    } catch (error) {
      if (mounted.current) setError(failureMessage(error));
    }
  };
  const stop = async () => {
    if (!batch || !context) return;
    try {
      await cancelParameterBatch(sessionId, source?.peerId, batch.batchId);
    } catch (error) {
      if (mounted.current && profileConnectionCurrent(context)) setError(failureMessage(error));
    }
  };
  const closePreview = () => {
    if (working) return;
    setPreview(null);
    setSelected(new Set());
    setError('');
  };

  return <section aria-label="Parameter files" className="shrink-0 border-b border-slate-800 bg-slate-900/30 px-4 py-2 text-xs">
    <div className="flex flex-wrap items-center gap-2">
      <Button size="sm" icon={<Download size={13} />} disabled={unavailable} onClick={() => previewExport('differences')}>Save differences…</Button>
      <Button size="sm" disabled={unavailable} onClick={() => previewExport('all')}>Save all…</Button>
      <Button size="sm" icon={<Upload size={13} />} disabled={unavailable} onClick={() => void loadFile()}>Load file…</Button>
    </div>
    {!preview && error && <p role="alert" className="mt-2 whitespace-pre-wrap break-words text-amber-400">{error}</p>}
    {notice && <p role="status" className="mt-2 break-all text-emerald-400">{notice}</p>}
    {!preview && batch && <div className="mt-2"><ParameterProfileProgress batch={batch} onStop={() => void stop()} /></div>}
    {preview && <ParameterProfileDialog preview={preview} device={device} selected={selected} onSelection={setSelected}
      batch={batch} working={working} error={error} onClose={closePreview}
      onSave={() => void exportFile()} onApply={() => void apply()} onStop={() => void stop()} />}
  </section>;
}
