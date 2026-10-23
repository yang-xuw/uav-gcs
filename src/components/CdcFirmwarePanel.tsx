import { open } from '@tauri-apps/plugin-dialog';
import { CheckCircle2, RefreshCw, Upload, Usb } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { CdcFirmwareAction, CdcPackageInfo } from '../models/cdcFirmware';
import type { SerialPortInfo } from '../models/session';
import { inspectCdcFirmwarePackage } from '../services/CdcFirmwareBridge';
import { listSerialPorts } from '../services/SessionBridge';
import { useCdcFirmwareTask } from '../services/useCdcFirmwareTask';
import { requestConfirmation } from '../store/useConfirmDialogStore';
import Button from './ui/Button';
import PageHeader from './ui/PageHeader';

const sectionClass = 'rounded-xl border border-slate-800 bg-slate-900/60 p-4';
const inputClass = 'h-9 min-w-0 flex-1 rounded-lg border border-slate-700 bg-slate-950 px-3 text-xs text-slate-300 outline-none disabled:opacity-50';
const stageLabels: Record<string, string> = {
  idle: 'Ready', validating: 'Validating package', waiting: 'Waiting for device', reconnecting: 'Reconnecting',
  beginning: 'Starting transfer', transferring: 'Transferring', verifying: 'Verifying and committing',
  cancelling: 'Cancelling', rebooting: 'Rebooting', ready: 'Device ready', done: 'Complete',
  committed: 'Committed · reboot unconfirmed', cancelled: 'Cancelled', warning: 'Needs attention', error: 'Failed',
};
const size = (bytes: number) => `${bytes.toLocaleString()} bytes`;

export default function CdcFirmwarePanel({ active, blocked, onRunningChange }: {
  active: boolean; blocked: boolean; onRunningChange: (running: boolean) => void;
}) {
  const task = useCdcFirmwareTask();
  const { snapshot } = task;
  const [ports, setPorts] = useState<SerialPortInfo[]>([]);
  const [port, setPort] = useState('');
  const [path, setPath] = useState<string | null>(null);
  const [packageInfo, setPackageInfo] = useState<CdcPackageInfo | null>(null);
  const [readingPackage, setReadingPackage] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const portRequest = useRef(0);
  const mounted = useRef(false);
  const logEnd = useRef<HTMLDivElement>(null);
  const busy = snapshot.running || task.pending;
  const disabled = busy || readingPackage || blocked || !task.ready;
  const device = snapshot.device;

  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => onRunningChange(busy), [busy, onRunningChange]);
  useEffect(() => { if (active) logEnd.current?.scrollIntoView({ block: 'nearest' }); }, [active, snapshot.logs]);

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
      setPath(selected); setPackageInfo(null);
      const info = await inspectCdcFirmwarePackage(selected);
      if (mounted.current) setPackageInfo(info);
    } catch (error) { if (mounted.current) setLocalError(String(error)); }
    finally { if (mounted.current) setReadingPackage(false); }
  };

  const start = async (action: CdcFirmwareAction) => {
    setLocalError(null);
    if (action === 'abort') {
      const confirmed = await requestConfirmation({ title: 'Abort the device transfer?',
        message: `Abort the unfinished transfer on ${snapshot.portName}? Firmware already erased cannot be restored; another upload may be required.`,
        confirmLabel: 'Abort transfer', tone: 'danger' });
      if (!confirmed || !mounted.current) return;
    }
    await task.start(action, action === 'abort' || action === 'reboot' ? snapshot.portName : port || null, action === 'update' ? path : null);
  };

  const error = localError ?? task.error;
  const warning = ['warning', 'committed', 'cancelled'].includes(snapshot.stage);
  const samePort = !port || port === snapshot.portName;
  return <div className="flex h-full flex-col bg-slate-950 text-slate-100">
    <PageHeader icon={Usb} title="CDC Firmware Update" description="USB CDC · FWUP v1 · .pkg firmware" tone="amber"
      actions={busy ? <span className="text-xs text-amber-400">{snapshot.cancelRequested ? 'Cancelling…' : 'Task in progress'}</span> : undefined} />
    <div className="plot-scrollbar min-h-0 flex-1 overflow-y-auto p-6 max-[640px]:p-4">
      <main className="mx-auto flex w-full max-w-5xl flex-col gap-4">
        <section className={sectionClass}>
          <label htmlFor="cdc-package" className="mb-2 block text-xs font-medium text-slate-400">Firmware package</label>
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
          <label htmlFor="cdc-port" className="mb-2 block text-xs font-medium text-slate-400">Bootloader port</label>
          <div className="flex items-center gap-2">
            <select id="cdc-port" value={port} onChange={event => setPort(event.target.value)} disabled={busy} className={inputClass}>
              <option value="">Auto detect bootloader</option>
              {port && !ports.some(candidate => candidate.name === port) && <option value={port}>{port}</option>}
              {ports.map(candidate => <option key={candidate.name} value={candidate.name}>{candidate.name} · {candidate.port_type}</option>)}
            </select>
            <Button icon={<RefreshCw size={14} />} aria-label="Refresh serial ports" title="Refresh ports" onClick={() => void refreshPorts()} disabled={busy} />
            <Button onClick={() => void start('inspect')} disabled={disabled}>Read device</Button>
          </div>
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
              {Boolean(device.flags & 2) && <Button size="sm" variant="danger" disabled={disabled || !samePort} onClick={() => void start('abort')}>Abort transfer</Button>}
              {Boolean(device.flags & 1) && !(device.flags & 2) && <Button size="sm" disabled={disabled || !samePort} onClick={() => void start('reboot')}>Reboot device</Button>}
            </div>
          </div>}
        </section>

        {error && <div role="alert" className="rounded-lg border border-red-900/60 bg-red-950/20 px-4 py-3 text-sm text-red-300">{error}</div>}
        {blocked && <div role="status" className="text-sm text-amber-400">PX4 firmware flashing is in progress.</div>}
        <div className="flex flex-wrap items-center gap-3">
          {snapshot.running ? <Button variant="danger" onClick={() => void task.cancel()} disabled={task.pending || snapshot.cancelRequested || snapshot.committed}>
            {snapshot.cancelRequested ? 'Cancelling…' : 'Cancel task'}
          </Button> : <Button variant="primary" icon={<Upload size={16} />} onClick={() => void start('update')} disabled={disabled || !packageInfo}>Start update</Button>}
          {snapshot.stage === 'idle' && <span className="text-xs text-slate-500">Start the update, then reset or reconnect the device.</span>}
        </div>
        {snapshot.stage !== 'idle' && <section className={sectionClass}>
          <div className="mb-2 flex items-center justify-between gap-3 text-xs">
            <span className={snapshot.stage === 'error' ? 'text-red-400' : warning ? 'text-amber-400' : 'text-slate-300'}>{stageLabels[snapshot.stage] ?? snapshot.stage}</span>
            {snapshot.action === 'update' && <span className="font-mono tabular-nums text-slate-400">{snapshot.percent.toFixed(0)}%</span>}
          </div>
          {snapshot.action === 'update' && <div role="progressbar" aria-label="Firmware body transfer" aria-valuenow={snapshot.percent} aria-valuemin={0} aria-valuemax={100} className="h-2 overflow-hidden rounded-full bg-slate-950">
            <div className={`h-full rounded-full transition-[width] ${snapshot.stage === 'error' ? 'bg-red-500' : warning ? 'bg-amber-500' : snapshot.stage === 'done' ? 'bg-emerald-500' : 'bg-cyan-500'}`}
              style={{ width: `${Math.min(100, Math.max(0, snapshot.percent))}%` }} />
          </div>}
          <p role={snapshot.stage === 'error' ? 'alert' : 'status'} className="mt-2 text-xs leading-5 text-slate-400">{snapshot.message}</p>
        </section>}
        {snapshot.logs.length > 0 && <section className={sectionClass}>
          <h2 className="mb-2 text-xs font-medium text-slate-500">Update log</h2>
          <div className="plot-scrollbar max-h-64 select-text overflow-y-auto font-mono text-xs leading-5">
            {snapshot.logs.map((entry, index) => <div key={`${index}:${entry.timestampMs}`} className={entry.level === 'error' ? 'text-red-300' : entry.level === 'warn' ? 'text-amber-400' : 'text-slate-400'}>
              <span className="text-slate-600">{new Date(entry.timestampMs).toLocaleTimeString()} </span>{entry.message}
            </div>)}
            <div ref={logEnd} />
          </div>
        </section>}
      </main>
    </div>
  </div>;
}
