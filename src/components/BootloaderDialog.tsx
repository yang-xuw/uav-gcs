import { open } from '@tauri-apps/plugin-dialog';
import { RefreshCw, Upload } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { consumeFirmwareDraft, reportPx4Bootloader, useDeviceHandoffStore } from '../services/automation/deviceHandoffs';
import {
  cancelBootloaderFlash,
  flashBootloaderFirmware,
  getBootloaderFlashStatus,
  onBootloaderFound,
  onBootloaderLog,
  onFlashProgress,
  startBootloaderDetection,
  stopBootloaderDetection,
  type BootloaderFound,
  type FlashStatus,
} from '../services/TauriBridge';
import { appendAppLog } from '../store/useAppLogStore';
import { showToast } from '../store/useToastStore';
import { FirmwareProgress, FirmwareTaskBadge, FirmwareTaskLog } from './firmware/FirmwareTask';
import { firmwareLabelClass, firmwareSectionClass, px4StageView } from './firmware/firmwareStages';
import OperatorDraftReview from './session/shared/OperatorDraftReview';
import Button from './ui/Button';
import PageHeader from './ui/PageHeader';

const inputClass = 'h-9 min-w-0 flex-1 rounded-lg border border-slate-700 bg-slate-950 px-3 font-mono text-xs text-slate-300 outline-none';

/** PX4 refuses cancellation once the image is written: verification and reboot must finish. */
const cancellable = (status: FlashStatus | null) => Boolean(status?.running)
  && status?.stage !== 'verifying' && status?.stage !== 'booting';

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

function DetectedDevice({ device }: { device: BootloaderFound }) {
  const fields: Array<[string, string | number]> = [
    ['Board ID', device.boardId],
    ['Board revision', device.boardRev],
    ['Bootloader revision', device.blRev],
    ['Flash size', `${(device.flashSize / 1024).toFixed(0)} KB`],
  ];
  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
        <span className="text-emerald-400">PX4 bootloader</span>
        <span className="font-mono text-xs text-slate-500">{device.port}</span>
      </div>
      <dl className="grid grid-cols-4 gap-x-6 gap-y-3 text-xs max-[760px]:grid-cols-2">
        {fields.map(([label, value]) => (
          <div key={label}>
            <dt className="text-slate-500">{label}</dt>
            <dd className="mt-1 break-all font-mono text-slate-300">{value}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

export default function BootloaderPanel({
  active,
  blocked = false,
  onFlashingChange,
}: {
  active: boolean;
  blocked?: boolean;
  onFlashingChange: (flashing: boolean) => void;
}) {
  const [deviceInfo, setDeviceInfo] = useState<BootloaderFound | null>(null);
  const [scanNotice, setScanNotice] = useState<string | null>(null);
  // After a task ends the board reboots into its application; scanning stays off
  // until the operator asks for it, so the tool does not hold the new USB port.
  const [scanPaused, setScanPaused] = useState(false);
  const [filePath, setFilePath] = useState<string | null>(null);
  const staged = useDeviceHandoffStore(state => state.firmwareDrafts.px4);
  const [stagedSelection, setStagedSelection] = useState<{ port: string | null; } | null>(null);
  const [status, setStatus] = useState<FlashStatus | null>(null);
  const latestStatus = useRef<FlashStatus | null>(null);
  const [starting, setStarting] = useState(false);
  const [cancelRequested, setCancelRequested] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const detectionOperationRef = useRef<Promise<void>>(Promise.resolve());
  const bootloaderLogListenerReadyRef = useRef<Promise<void>>(Promise.resolve());
  const running = Boolean(status?.running);
  const busy = running || starting;
  const expectedPort = stagedSelection?.port;
  const portMismatch = Boolean(expectedPort && deviceInfo?.port !== expectedPort);

  useEffect(() => {
    reportPx4Bootloader(deviceInfo);
  }, [deviceInfo]);
  useEffect(() => () => reportPx4Bootloader(null), []);
  useEffect(() => onFlashingChange(busy), [busy, onFlashingChange]);

  const enqueueDetectionOperation = useCallback((operation: () => Promise<void>) => {
    const result = detectionOperationRef.current.catch(() => undefined).then(operation);
    detectionOperationRef.current = result.catch(() => undefined);
    return result;
  }, []);

  // Scan diagnostics go to application diagnostics at their own level; only scan
  // problems are surfaced in the panel. Flash task lines arrive in the status snapshot.
  useEffect(() => {
    let disposed = false;
    let cleanup: (() => void) | undefined;
    let markReady: () => void = () => undefined;
    bootloaderLogListenerReadyRef.current = new Promise<void>((resolve) => {
      markReady = resolve;
    });

    void onBootloaderLog((entry) => {
      appendAppLog({ level: entry.level, scope: `bootloader:${entry.phase}`, message: entry.message });
      if (entry.level === 'warn' || entry.level === 'error') setScanNotice(entry.message);
    }).then((unsub) => {
      if (disposed) {
        unsub();
      } else {
        cleanup = unsub;
      }
    }).catch((failure) => {
      setScanNotice(`Could not listen for bootloader diagnostics: ${errorMessage(failure)}`);
    }).finally(markReady);

    return () => {
      disposed = true;
      cleanup?.();
    };
  }, []);

  // Only scan while the firmware workspace is visible so this background tool
  // cannot reserve a COM port needed by a live session or another flasher.
  useEffect(() => {
    if (!active || scanPaused) {
      return;
    }

    let disposed = false;
    let cleanup: (() => void) | undefined;

    const setupListenerAndDetection = async () => {
      const unsub = await onBootloaderFound((info) => {
        setDeviceInfo(info);
        setScanNotice(null);
      });
      if (disposed) {
        unsub();
        return;
      }

      cleanup = unsub;
      try {
        await bootloaderLogListenerReadyRef.current;
        await enqueueDetectionOperation(async () => {
          const flash = await getBootloaderFlashStatus();
          if (!disposed && !flash?.running) await startBootloaderDetection();
        });
      } catch (failure) {
        setScanNotice(`Could not start bootloader detection: ${errorMessage(failure)}`);
      }
    };

    void setupListenerAndDetection();

    return () => {
      disposed = true;
      void enqueueDetectionOperation(stopBootloaderDetection);
      if (cleanup) cleanup();
    };
  }, [active, scanPaused, enqueueDetectionOperation]);

  useEffect(() => {
    let disposed = false;
    let cleanup: (() => void) | undefined;
    const accept = (data: FlashStatus, live: boolean) => {
      const previous = latestStatus.current;
      if (disposed || data.revision <= (previous?.revision ?? 0)) return;
      latestStatus.current = data;
      setStatus(data);
      if (!data.running) setCancelRequested(false);
      if (live && previous?.running && !data.running) {
        const tone = data.stage === 'error' ? 'error' : data.stage === 'cancelled' ? 'warning' : 'success';
        appendAppLog({ level: tone === 'success' ? 'info' : tone === 'warning' ? 'warn' : 'error', scope: 'bootloader', message: data.message });
        showToast({ tone, title: 'PX4 firmware', message: data.message, durationMs: tone === 'success' ? 6000 : 8000 });
        setDeviceInfo(null);
        setScanPaused(true);
      }
    };
    void (async () => {
      const unlisten = await onFlashProgress(data => accept(data, true));
      if (disposed) { unlisten(); return; }
      cleanup = unlisten;
      const initial = await getBootloaderFlashStatus();
      if (initial) accept(initial, false);
    })().catch(failure => {
      if (!disposed) setError(`Could not read PX4 flash status: ${errorMessage(failure)}`);
    });
    return () => {
      disposed = true;
      cleanup?.();
    };
  }, []);

  const handleBrowse = async () => {
    const selected = await open({
      filters: [{ name: 'Firmware', extensions: ['bin'] }],
      multiple: false,
    });
    if (selected) {
      setStagedSelection(null);
      setFilePath(selected);
    }
  };

  const loadStagedImage = () => {
    if (!staged || busy || blocked || !consumeFirmwareDraft(staged)) return;
    setFilePath(staged.path);
    setStagedSelection({ port: staged.port });
  };

  const handleStartFlash = async () => {
    if (!filePath || busy || blocked || portMismatch) return;
    setError(null);
    setStarting(true);
    try {
      await flashBootloaderFirmware(expectedPort ?? deviceInfo?.port ?? null, filePath);
    } catch (failure) {
      const message = errorMessage(failure);
      setError(message);
      appendAppLog({ level: 'error', scope: 'bootloader', message });
      showToast({ tone: 'error', title: 'Could not start firmware flash', message });
    } finally {
      setStarting(false);
    }
  };

  const handleCancel = async () => {
    setError(null);
    try {
      const taskId = latestStatus.current?.running ? latestStatus.current.taskId : null;
      if (taskId) await cancelBootloaderFlash(taskId);
      else await cancelBootloaderFlash();
      setCancelRequested(true);
    } catch (failure) {
      setError(`Could not cancel firmware flash: ${errorMessage(failure)}`);
    }
  };

  return (
    <div className="flex h-full flex-col bg-slate-950 text-slate-100">
      <PageHeader
        icon={Upload}
        title="PX4 Firmware Flash"
        description="PX4 bootloader · .bin firmware image"
        tone="amber"
        actions={<FirmwareTaskBadge running={busy} cancelling={cancelRequested} />}
      />

      <div className="plot-scrollbar min-h-0 flex-1 overflow-y-auto p-6 max-[640px]:p-4">
        <main className="mx-auto flex w-full max-w-5xl flex-col gap-4">
          <section className={firmwareSectionClass}>
            <label htmlFor="px4-image" className={firmwareLabelClass}>Firmware image</label>
            {staged && <OperatorDraftReview clientName={staged.clientName} text={JSON.stringify(staged.path)}
              detail={staged.port ?? 'Detect the next PX4 bootloader'} action="Use staged image"
              disabled={busy || blocked} onApply={loadStagedImage} onDismiss={() => consumeFirmwareDraft(staged)} />}
            <div className="flex items-center gap-2">
              <input id="px4-image" value={filePath ?? ''} readOnly placeholder="Select a .bin firmware image" className={inputClass} />
              <Button onClick={() => void handleBrowse()} disabled={busy}>Browse</Button>
            </div>
          </section>

          <section className={firmwareSectionClass}>
            <div className={firmwareLabelClass}>Device</div>
            {deviceInfo ? (
              <DetectedDevice device={deviceInfo} />
            ) : scanPaused && !busy ? (
              <div className="flex items-center gap-2.5 text-sm text-slate-500">
                <span className="h-2.5 w-2.5 rounded-full bg-slate-600" />
                Scanning paused after the last task.
                <Button size="sm" icon={<RefreshCw size={14} />} className="ml-auto" disabled={blocked}
                  onClick={() => { setScanNotice(null); setScanPaused(false); }}>Scan again</Button>
              </div>
            ) : (
              <div className="flex items-center gap-2.5 text-sm text-slate-500">
                <span className="h-2.5 w-2.5 rounded-full bg-slate-600" />
                Waiting for a flight controller in bootloader mode…
                <RefreshCw size={14} className="ml-auto animate-spin text-slate-600" />
              </div>
            )}
            {portMismatch && <p role="status" className="mt-2 text-xs text-amber-400">Waiting for the staged bootloader port {expectedPort}.</p>}
            {scanNotice && <p role="status" className="mt-2 text-xs text-amber-400">{scanNotice}</p>}
          </section>

          {error && <div role="alert" className="rounded-lg border border-red-900/60 bg-red-950/20 px-4 py-3 text-sm text-red-300">{error}</div>}
          {blocked && <div role="status" className="text-sm text-amber-400">A CDC firmware task is in progress.</div>}
          <div className="flex flex-wrap items-center gap-3">
            {busy ? (
              <Button variant="danger" onClick={() => void handleCancel()} disabled={starting || cancelRequested || !cancellable(status)}>
                {cancelRequested ? 'Cancelling…' : 'Cancel'}
              </Button>
            ) : (
              <Button variant="primary" icon={<Upload size={16} />}
                onClick={event => { if (!stagedSelection || event.nativeEvent.isTrusted) void handleStartFlash(); }}
                disabled={!filePath || blocked || portMismatch}>Start update</Button>
            )}
            {!busy && !deviceInfo && <span className="text-xs text-slate-500">Start the update, then connect the flight controller in bootloader mode.</span>}
          </div>

          {status && (
            <FirmwareProgress stage={status.stage} view={px4StageView(status.stage)} percent={status.percent}
              message={status.message} running={status.running} />
          )}
          <FirmwareTaskLog entries={status?.logs ?? []} visible={active} />
        </main>
      </div>
    </div>
  );
}
