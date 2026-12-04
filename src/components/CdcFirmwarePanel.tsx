import { open } from '@tauri-apps/plugin-dialog';
import { CheckCircle2, RefreshCw, Upload, Usb } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { CdcPackageInfo } from '../models/cdcFirmware';
import type { SerialPortInfo } from '../models/session';
import { consumeFirmwareDraft, useDeviceHandoffStore } from '../services/automation/deviceHandoffs';
import { inspectCdcFirmwarePackage, startCdcDetection, stopCdcDetection } from '../services/CdcFirmwareBridge';
import { listSerialPorts } from '../services/SessionBridge';
import { useCdcFirmwareTask } from '../services/useCdcFirmwareTask';
import { requestConfirmation } from '../store/useConfirmDialogStore';
import { FirmwareProgress, FirmwareTaskBadge, FirmwareTaskLog } from './firmware/FirmwareTask';
import { cdcStageView, firmwareLabelClass, firmwareSectionClass } from './firmware/firmwareStages';
import OperatorDraftReview from './session/shared/OperatorDraftReview';
import Button from './ui/Button';
import PageHeader from './ui/PageHeader';

const sectionClass = firmwareSectionClass;
const inputClass = 'h-9 min-w-0 flex-1 rounded-lg border border-slate-700 bg-slate-950 px-3 text-xs text-slate-300 outline-none disabled:opacity-50';
const size = (bytes: number) => `${bytes.toLocaleString()} bytes`;
const followPrefix = 'follow:';

export default function CdcFirmwarePanel({ active, blocked, onRunningChange }: {
  active: boolean; blocked: boolean; onRunningChange: (running: boolean) => void;
}) {
  const task = useCdcFirmwareTask();
  const { snapshot } = task;
  const [ports, setPorts] = useState<SerialPortInfo[]>([]);
  const [port, setPort] = useState('');
  const sourcePort = port.startsWith(followPrefix) ? port.slice(followPrefix.length) : undefined;
  const [path, setPath] = useState<string | null>(null);
  const staged = useDeviceHandoffStore(state => state.firmwareDrafts.cdc);
  const [stagedSelection, setStagedSelection] = useState(false);
  const [packageInfo, setPackageInfo] = useState<CdcPackageInfo | null>(null);
  const [readingPackage, setReadingPackage] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const portRequest = useRef(0);
  const mounted = useRef(false);
  const detectionQueue = useRef<Promise<void>>(Promise.resolve());
  // After a task ends the device boots its application; scanning would hold it
  // in the bootloader again, so it stays off until the operator asks for it.
  const [scanResumedAfter, setScanResumedAfter] = useState(0);
  const scanPaused = task.completedTasks > scanResumedAfter;
  const busy = snapshot.running || task.pending;
  const disabled = busy || readingPackage || blocked || !task.ready;
  const device = snapshot.device;
  const scanning = active && task.ready && !blocked && !snapshot.running && !scanPaused;

  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => onRunningChange(busy), [busy, onRunningChange]);

  // Start and stop requests run in order so a late stop cannot cancel a newer scan.
  const enqueueDetection = useCallback((operation: () => Promise<void>) => {
    const result = detectionQueue.current.catch(() => undefined).then(operation);
    detectionQueue.current = result.catch(() => undefined);
    return result;
  }, []);
  useEffect(() => {
    if (!scanning) return;
    void enqueueDetection(startCdcDetection).catch(failure => {
      if (mounted.current) setLocalError(`Could not start CDC bootloader detection: ${String(failure)}`);
    });
    return () => { void enqueueDetection(stopCdcDetection); };
  }, [scanning, enqueueDetection]);

  const refreshPorts = useCallback(() => {
    const request = ++portRequest.current;
    return Promise.resolve().then(listSerialPorts).then(ports => {
      if (mounted.current && request === portRequest.current) setPorts(ports);
    }).catch(error => { if (mounted.current && request === portRequest.current) setLocalError(String(error)); });
  }, []);
  useEffect(() => { if (active) void refreshPorts(); }, [active, refreshPorts]);

  const browse = async () => {
    setLocalError(null); setReadingPackage(true);
    try {
      const selected = await open({ filters: [{ name: 'FWPK firmware package', extensions: ['pkg'] }], multiple: false });
      if (!mounted.current || !selected) return;
      setStagedSelection(false);
      setPath(selected); setPackageInfo(null);
      const info = await inspectCdcFirmwarePackage(selected);
      if (mounted.current) setPackageInfo(info);
    } catch (error) { if (mounted.current) setLocalError(String(error)); }
    finally { if (mounted.current) setReadingPackage(false); }
  };

  const loadStagedPackage = async () => {
    if (!staged || staged.kind !== 'cdc' || busy || readingPackage || blocked) return;
    setLocalError(null);
    setReadingPackage(true);
    try {
      const info = await inspectCdcFirmwarePackage(staged.path);
      if (!mounted.current) return;
      if (JSON.stringify(info) !== JSON.stringify(staged.packageInfo)) throw new Error('The staged firmware package changed. Inspect it again.');
      if (!consumeFirmwareDraft(staged)) return;
      setPath(staged.path);
      setPackageInfo(info);
      setPort(staged.port ?? '');
      setStagedSelection(true);
    } catch (error) {
      if (mounted.current) setLocalError(String(error));
    } finally {
      if (mounted.current) setReadingPackage(false);
    }
  };

  const start = async (action: 'update' | 'abort' | 'reboot') => {
    setLocalError(null);
    if (action === 'abort') {
      const confirmed = await requestConfirmation({ title: 'Abort the device transfer?',
        message: `Abort the unfinished transfer on ${snapshot.portName}? Firmware already erased cannot be restored; another upload may be required.`,
        confirmLabel: 'Abort transfer', tone: 'danger' });
      if (!confirmed || !mounted.current) return;
    }
    const control = action === 'abort' || action === 'reboot';
    const bootloaderPort = control ? snapshot.portName : sourcePort ? null : port || null;
    await task.start(action, bootloaderPort, action === 'update' ? path : null, control ? undefined : sourcePort);
  };

  const error = localError ?? task.error;
  return <div className="flex h-full flex-col bg-slate-950 text-slate-100">
    <PageHeader icon={Usb} title="CDC Firmware Update" description="USB CDC bootloader · .pkg firmware package" tone="amber"
      actions={<FirmwareTaskBadge running={busy} cancelling={snapshot.cancelRequested} />} />
    <div className="plot-scrollbar min-h-0 flex-1 overflow-y-auto p-6 max-[640px]:p-4">
      <main className="mx-auto flex w-full max-w-5xl flex-col gap-4">
        <section className={sectionClass}>
          <label htmlFor="cdc-package" className={firmwareLabelClass}>Firmware package</label>
          {staged?.kind === 'cdc' && <OperatorDraftReview clientName={staged.clientName} text={JSON.stringify(staged.path)}
            detail={`Version ${staged.packageInfo.firmwareVersion} · ${staged.port ?? 'Auto detect bootloader'}`} action="Use staged package"
            disabled={busy || readingPackage || blocked} onApply={() => void loadStagedPackage()} onDismiss={() => consumeFirmwareDraft(staged)} />}
          <div className="flex items-center gap-2">
            <input id="cdc-package" value={path ?? ''} readOnly placeholder="Select a .pkg firmware package" className={`${inputClass} font-mono`} />
            <Button onClick={() => void browse()} disabled={busy || readingPackage}>{readingPackage ? 'Validating…' : 'Browse'}</Button>
          </div>
          {packageInfo && <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-2 text-xs text-slate-400">
            <span className="inline-flex items-center gap-1.5 text-emerald-400"><CheckCircle2 size={14} />CRC32 / SHA-256 verified</span>
            <span>Target {packageInfo.targetId}</span><span>HW {packageInfo.hardwareMin}–{packageInfo.hardwareMax}</span>
            <span>Version <span className="font-mono">{packageInfo.firmwareVersion}</span></span><span>{size(packageInfo.payloadSize)}</span>
          </div>}
        </section>

        <section className={sectionClass}>
          <label htmlFor="cdc-port" className={firmwareLabelClass}>Device or bootloader port</label>
          <div className="flex items-center gap-2">
            <select id="cdc-port" value={port} onChange={event => setPort(event.target.value)} disabled={busy} className={inputClass}>
              <option value="">Auto detect bootloader</option>
              <optgroup label="Follow a running USB device">
                {sourcePort && !ports.some(candidate => candidate.usb && candidate.name === sourcePort) && (
                  <option value={port}>Follow {sourcePort}</option>
                )}
                {ports.filter(candidate => candidate.usb).map(candidate => (
                  <option key={candidate.name} value={`${followPrefix}${candidate.name}`}>Follow {candidate.name} · {candidate.port_type}</option>
                ))}
              </optgroup>
              <optgroup label="Fixed bootloader port">
                {port && !sourcePort && !ports.some(candidate => candidate.name === port) && <option value={port}>{port}</option>}
                {ports.map(candidate => <option key={candidate.name} value={candidate.name}>{candidate.name} · {candidate.port_type}</option>)}
              </optgroup>
            </select>
            <Button icon={<RefreshCw size={14} />} aria-label="Refresh serial ports" title="Refresh ports" onClick={() => void refreshPorts()} disabled={busy} />
          </div>
          {!device && <div className="mt-4 flex items-start gap-2.5 text-sm text-slate-500">
            <span className="mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full bg-slate-600" />
            {scanPaused && !busy ? <>
              <span>Scanning paused after the last task.</span>
              <Button size="sm" icon={<RefreshCw size={14} />} className="ml-auto" disabled={blocked}
                onClick={() => { setLocalError(null); setScanResumedAfter(task.completedTasks); }}>Scan again</Button>
            </> : blocked ? <span>Scanning is paused while PX4 flashing is in progress.</span> : <>
              <div>
                <div>{busy ? 'Waiting for the device…' : 'Scanning serial ports for a CDC bootloader…'}</div>
                {!busy && <div className="mt-1 text-xs text-slate-600">A device that enters the bootloader while this page is open stays there until it is updated or rebooted.</div>}
              </div>
              <RefreshCw size={14} className="ml-auto mt-1 shrink-0 animate-spin text-slate-600" />
            </>}
          </div>}
          {device && <div className="mt-4">
            <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
              <span className="text-emerald-400">{device.targetId === 1919 ? 'Flying Hammer' : `Target ${device.targetId}`}</span>
              <span className="font-mono text-xs text-slate-500">{snapshot.portName}</span>
              <span className="text-xs text-slate-500">{device.flags & 1 ? 'Valid firmware' : 'No valid firmware'}{device.flags & 2 ? ' · Unfinished transfer' : ''}</span>
            </div>
            <dl className="grid grid-cols-3 gap-x-6 gap-y-3 text-xs max-[760px]:grid-cols-2">
              {[
                ['Target ID', device.targetId], ['Hardware', device.hardwareRevision], ['Bootloader', device.bootloaderVersion],
                ['Installed version', device.flags & 1 ? device.installedFirmwareVersion : '—'], ['Capacity', size(device.payloadCapacity)],
                ['Transfer', device.transferId ? `${device.transferId} · ${size(device.nextOffset)}` : '—'],
              ].map(([label, value]) => <div key={label}><dt className="text-slate-500">{label}</dt><dd className="mt-1 break-all font-mono text-slate-300">{value}</dd></div>)}
            </dl>
            <div className="mt-3 flex flex-wrap gap-2">
              {Boolean(device.flags & 2) && <Button size="sm" variant="danger" disabled={disabled} onClick={() => void start('abort')}>Abort transfer</Button>}
              {Boolean(device.flags & 1) && !(device.flags & 2) && <Button size="sm" disabled={disabled} onClick={() => void start('reboot')}>Reboot device</Button>}
            </div>
          </div>}
        </section>

        {error && <div role="alert" className="rounded-lg border border-red-900/60 bg-red-950/20 px-4 py-3 text-sm text-red-300">{error}</div>}
        {blocked && <div role="status" className="text-sm text-amber-400">PX4 firmware flashing is in progress.</div>}
        <div className="flex flex-wrap items-center gap-3">
          {snapshot.running ? <Button variant="danger" onClick={() => void task.cancel()} disabled={task.pending || snapshot.cancelRequested || snapshot.committed}>
            {snapshot.cancelRequested ? 'Cancelling…' : 'Cancel'}
          </Button> : <Button variant="primary" icon={<Upload size={16} />}
            onClick={event => { if (!stagedSelection || event.nativeEvent.isTrusted) void start('update'); }}
            disabled={disabled || !packageInfo}>Start update</Button>}
          {!busy && !device && <span className="text-xs text-slate-500">Start the update, then reset or reconnect the device.</span>}
        </div>
        {snapshot.stage !== 'idle' && (
          <FirmwareProgress stage={snapshot.stage} view={cdcStageView(snapshot.stage)} percent={snapshot.percent}
            message={snapshot.message} running={snapshot.running} showBar={snapshot.action === 'update'} />
        )}
        <FirmwareTaskLog entries={snapshot.logs} visible={active} />
      </main>
    </div>
  </div>;
}
