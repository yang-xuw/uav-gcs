import { open } from '@tauri-apps/plugin-dialog';
import { RefreshCw, Upload } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  cancelBootloaderFlash,
  flashBootloaderFirmware,
  onBootloaderFound,
  onBootloaderLog,
  onFlashProgress,
  startBootloaderDetection,
  stopBootloaderDetection,
  type BootloaderFound,
  type BootloaderLog,
  type FlashProgress,
} from '../services/TauriBridge';
import { appendAppLog } from '../store/useAppLogStore';
import { showToast } from '../store/useToastStore';
import Button from './ui/Button';
import PageHeader from './ui/PageHeader';

const MAX_FLASH_LOG_LINES = 1000;

function formatBootloaderLog(entry: BootloaderLog): string {
  const now = new Date();
  const timestamp = [now.getHours(), now.getMinutes(), now.getSeconds()]
    .map((part) => String(part).padStart(2, '0'))
    .join(':') + `.${String(now.getMilliseconds()).padStart(3, '0')}`;
  return `[${timestamp}] [${entry.level}] [${entry.phase}] ${entry.message}`;
}

function flashLogTone(message: string): string {
  if (message.includes('[error]')) return 'text-red-300';
  if (message.includes('[warn]')) return 'text-amber-300';
  if (message.includes('[debug]')) return 'text-slate-500';
  return 'text-slate-300';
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
  const [filePath, setFilePath] = useState<string | null>(null);
  const [isFlashing, setIsFlashing] = useState(false);
  const [progress, setProgress] = useState<FlashProgress | null>(null);
  const [logs, setLogs] = useState<string[]>(['Scanning for PX4 bootloader...']);
  const logsEndRef = useRef<HTMLDivElement>(null);
  const detectionOperationRef = useRef<Promise<void>>(Promise.resolve());
  const bootloaderLogListenerReadyRef = useRef<Promise<void>>(Promise.resolve());

  const addLog = useCallback((msg: string) => {
    setLogs((prev) => [...prev.slice(-(MAX_FLASH_LOG_LINES - 1)), msg]);
  }, []);

  const enqueueDetectionOperation = useCallback((operation: () => Promise<void>) => {
    const result = detectionOperationRef.current.catch(() => undefined).then(operation);
    detectionOperationRef.current = result.catch(() => undefined);
    return result;
  }, []);

  useEffect(() => {
    logsEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [logs]);

  useEffect(() => {
    let disposed = false;
    let cleanup: (() => void) | undefined;
    let markReady: () => void = () => undefined;
    bootloaderLogListenerReadyRef.current = new Promise<void>((resolve) => {
      markReady = resolve;
    });

    void onBootloaderLog((entry) => {
      addLog(formatBootloaderLog(entry));
      if ((entry.level === 'warn' || entry.level === 'error') && entry.phase !== 'error') {
        appendAppLog({
          level: entry.level,
          scope: `bootloader:${entry.phase}`,
          message: entry.message,
        });
      }
    }).then((unsub) => {
      if (disposed) {
        unsub();
      } else {
        cleanup = unsub;
      }
    }).catch((error) => {
      addLog(`[error] Could not listen for bootloader diagnostics: ${String(error)}`);
    }).finally(markReady);

    return () => {
      disposed = true;
      cleanup?.();
    };
  }, [addLog]);

  // Only scan while the firmware workspace is visible so this background tool
  // cannot reserve a COM port needed by a live session or another flasher.
  useEffect(() => {
    if (!active) {
      return;
    }

    let disposed = false;
    let cleanup: (() => void) | undefined;

    const setupListenerAndDetection = async () => {
      const unsub = await onBootloaderFound((info) => {
        setDeviceInfo(info);
        addLog(`Bootloader found: ${info.port}`);
        appendAppLog({
          level: 'info',
          scope: 'bootloader',
          message: `Bootloader detected on ${info.port}`,
        });
      });
      if (disposed) {
        unsub();
        return;
      }

      cleanup = unsub;
      try {
        await bootloaderLogListenerReadyRef.current;
        await enqueueDetectionOperation(async () => {
          if (!disposed) await startBootloaderDetection();
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        addLog(`[error] Could not start bootloader detection: ${message}`);
      }
    };

    void setupListenerAndDetection();

    return () => {
      disposed = true;
      void enqueueDetectionOperation(stopBootloaderDetection);
      if (cleanup) cleanup();
    };
  }, [active, addLog, enqueueDetectionOperation]);

  useEffect(() => {
    const setup = async () => {
      const unsub = await onFlashProgress((data) => {
        setProgress(data);
        if (data.stage === 'done' || data.stage === 'error') {
          appendAppLog({
            level: data.stage === 'error' ? 'error' : 'info',
            scope: 'bootloader',
            message: data.message,
          });
          showToast({
            tone: data.stage === 'error' ? 'error' : 'success',
            title: data.stage === 'error' ? 'Firmware flash failed' : 'Firmware flash complete',
            message: data.message,
            durationMs: data.stage === 'error' ? 8000 : 6000,
          });
        }
        if (data.stage === 'done' || data.stage === 'error') {
          setIsFlashing(false);
          onFlashingChange(false);
        }
      });
      return unsub;
    };

    let cleanup: (() => void) | undefined;
    setup().then((fn) => { cleanup = fn; });

    return () => {
      if (cleanup) cleanup();
    };
  }, [onFlashingChange]);

  const handleBrowse = async () => {
    const selected = await open({
      filters: [{ name: 'Firmware', extensions: ['bin'] }],
      multiple: false,
    });
    if (selected) {
      setFilePath(selected);
      addLog(`Firmware: ${selected}`);
      appendAppLog({
        level: 'info',
        scope: 'bootloader',
        message: `Selected firmware: ${selected}`,
      });
    }
  };

  const handleStartFlash = async () => {
    if (!filePath) return;

    setIsFlashing(true);
    onFlashingChange(true);
    const target = deviceInfo?.port ?? 'the next detected PX4 bootloader';
    setProgress({ stage: 'starting', percent: 0, message: `Waiting for ${target}...` });
    addLog(`[info] Starting flash on ${target}`);
    appendAppLog({
      level: 'info',
      scope: 'bootloader',
      message: `Starting flash on ${target}`,
    });

    try {
      await flashBootloaderFirmware(deviceInfo?.port ?? null, filePath);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setIsFlashing(false);
      onFlashingChange(false);
      setProgress({ stage: 'error', percent: 0, message });
      addLog(`[error] ${message}`);
      appendAppLog({ level: 'error', scope: 'bootloader', message });
      showToast({ tone: 'error', title: 'Could not start firmware flash', message });
    }
  };

  const handleCancel = async () => {
    try {
      await cancelBootloaderFlash();
      addLog('Cancelling...');
      appendAppLog({
        level: 'warn',
        scope: 'bootloader',
        message: 'Firmware flashing cancelled by user',
      });
      showToast({ tone: 'warning', title: 'Cancelling firmware flash' });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      appendAppLog({ level: 'error', scope: 'bootloader', message });
      showToast({ tone: 'error', title: 'Could not cancel firmware flash', message });
    }
  };

  const handleFlashAnother = () => {
    setProgress(null);
    setDeviceInfo(null);
    setIsFlashing(false);
    onFlashingChange(false);
    setLogs([]);
    addLog('Scanning for PX4 bootloader...');
    void startBootloaderDetection();
  };

  const isDone = progress?.stage === 'done' || progress?.stage === 'error';

  return (
    <div className="flex h-full flex-col bg-slate-950 text-slate-100">
      <PageHeader
        icon={Upload}
        title="PX4 Firmware Flash"
        description="Detect a PX4 bootloader, program a firmware image, and verify the result."
        tone="amber"
        actions={isFlashing ? (
          <span className="inline-flex items-center gap-1.5 rounded-lg border border-amber-800/70 bg-amber-950/30 px-2.5 py-1.5 text-xs text-amber-300">
            <span className="h-2 w-2 animate-pulse rounded-full bg-amber-400" />
            Flashing in progress
          </span>
        ) : undefined}
      />

      <div className="plot-scrollbar min-h-0 flex-1 overflow-y-auto p-6 max-[640px]:p-4">
        <main className="mx-auto flex min-h-full w-full max-w-5xl flex-col gap-4">
          {blocked && <div role="status" className="text-sm text-amber-400">A CDC firmware task is in progress.</div>}
          <section className="rounded-xl border border-slate-800 bg-slate-900/60 p-4">
            <div className="mb-3 text-xs font-medium uppercase tracking-[0.14em] text-slate-600">Device</div>
            {deviceInfo ? (
              <div className="space-y-3">
                <div className="flex items-center gap-2.5">
                  <span className="h-2.5 w-2.5 rounded-full bg-emerald-400" />
                  <span className="text-sm font-medium text-emerald-300">Bootloader detected</span>
                  <span className="font-mono text-xs text-slate-500">{deviceInfo.port}</span>
                </div>
                <div className="grid grid-cols-4 gap-3 max-[900px]:grid-cols-2 max-[560px]:grid-cols-1">
                  {[
                    ['BL revision', deviceInfo.blRev],
                    ['Board ID', deviceInfo.boardId],
                    ['Board revision', deviceInfo.boardRev],
                    ['Flash size', `${(deviceInfo.flashSize / 1024).toFixed(0)} KB`],
                  ].map(([label, value]) => (
                    <div key={label} className="rounded-lg border border-slate-800 bg-slate-950/60 px-3 py-2">
                      <div className="text-xs text-slate-600">{label}</div>
                      <div className="mt-1 font-mono text-xs text-slate-300">{value}</div>
                    </div>
                  ))}
                </div>
              </div>
            ) : (
              <div className="flex items-center gap-2.5 text-sm text-slate-500">
                <span className="h-2.5 w-2.5 rounded-full bg-slate-600" />
                Waiting for a flight controller in bootloader mode…
                <RefreshCw size={14} className="ml-auto animate-spin text-slate-600" />
              </div>
            )}
          </section>

          <section className="rounded-xl border border-slate-800 bg-slate-900/60 p-4">
            <label className="mb-2 block text-xs font-medium uppercase tracking-[0.14em] text-slate-600">Firmware image</label>
            <div className="flex items-center gap-3">
              <input
                value={filePath ?? ''}
                readOnly
                className="h-9 min-w-0 flex-1 rounded-lg border border-slate-700 bg-slate-950 px-3 font-mono text-xs text-slate-300 outline-none"
                placeholder="Select a .bin firmware image"
              />
              <Button onClick={handleBrowse} disabled={isFlashing}>Browse</Button>
            </div>
          </section>

          {!isFlashing && !isDone ? (
            <Button
              variant="primary"
              size="lg"
              onClick={handleStartFlash}
              disabled={!filePath || blocked}
              icon={<Upload size={17} />}
              className="w-full bg-amber-600 hover:bg-amber-500"
            >
              Start Flash
            </Button>
          ) : isFlashing && !isDone ? (
            <Button variant="danger" size="lg" onClick={handleCancel} className="w-full">
              Cancel Flash
            </Button>
          ) : (
            <Button
              variant="primary"
              size="lg"
              onClick={handleFlashAnother}
              disabled={blocked}
              icon={<Upload size={17} />}
              className="w-full bg-amber-600 hover:bg-amber-500"
            >
              Flash Another Image
            </Button>
          )}

          {(progress || isFlashing) && (
            <section className="rounded-xl border border-slate-800 bg-slate-900/60 p-4">
              <div className="mb-2 flex items-center justify-between">
                <span className="text-xs font-medium uppercase tracking-[0.14em] text-slate-500">
                  {progress?.stage ?? 'starting'}
                </span>
                {progress?.stage === 'erasing' ? (
                  <RefreshCw size={14} className="animate-spin text-cyan-400" />
                ) : (
                  <span className="font-mono text-xs tabular-nums text-cyan-300">
                    {progress?.percent.toFixed(0) ?? 0}%
                  </span>
                )}
              </div>
              <div className="h-2 w-full overflow-hidden rounded-full bg-slate-950">
                {progress?.stage === 'erasing' ? (
                  <div className="h-full w-full animate-pulse rounded-full bg-cyan-500" />
                ) : (
                  <div
                    className={`h-full rounded-full transition-all duration-300 ${progress?.stage === 'error' ? 'bg-red-500' : 'bg-cyan-500'}`}
                    style={{ width: `${Math.min(progress?.percent ?? 0, 100)}%` }}
                  />
                )}
              </div>
              <div className="mt-2 font-mono text-xs text-slate-500">{progress?.message}</div>
            </section>
          )}

          <section className="flex min-h-[240px] flex-1 flex-col overflow-hidden rounded-xl border border-slate-800 bg-slate-900/60">
            <div className="flex items-center justify-between border-b border-slate-800 px-4 py-2.5">
              <span className="text-xs font-medium uppercase tracking-[0.14em] text-slate-600">Flash log</span>
              <button
                type="button"
                onClick={() => setLogs([])}
                disabled={logs.length === 0}
                className="text-xs text-slate-600 transition-colors hover:text-slate-300 disabled:opacity-40"
              >
                Clear
              </button>
            </div>
            <div className="plot-scrollbar min-h-[190px] flex-1 select-text overflow-y-auto p-3 font-mono text-xs leading-relaxed">
              {logs.length === 0 ? (
                <span className="italic text-slate-600">Plug in a flight controller in bootloader mode to begin.</span>
              ) : (
                logs.map((message, index) => (
                  <div
                    key={`${index}:${message}`}
                    className={`border-b border-slate-800/60 py-0.5 last:border-0 ${flashLogTone(message)}`}
                  >
                    {message}
                  </div>
                ))
              )}
              <div ref={logsEndRef} />
            </div>
          </section>
        </main>
      </div>
    </div>
  );
}
