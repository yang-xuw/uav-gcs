import { useCallback, useEffect, useRef, useState } from 'react';
import { Upload, X, RefreshCw } from 'lucide-react';
import { open } from '@tauri-apps/plugin-dialog';
import {
  startBootloaderDetection,
  stopBootloaderDetection,
  flashBootloaderFirmware,
  cancelBootloaderFlash,
  onFlashProgress,
  onBootloaderFound,
  type FlashProgress,
  type BootloaderFound,
} from '../services/TauriBridge';
import { appendAppLog } from '../store/useAppLogStore';

export default function BootloaderDialog({ onClose }: { onClose: () => void }) {
  const [deviceInfo, setDeviceInfo] = useState<BootloaderFound | null>(null);
  const [filePath, setFilePath] = useState<string | null>(null);
  const [isFlashing, setIsFlashing] = useState(false);
  const [progress, setProgress] = useState<FlashProgress | null>(null);
  const [logs, setLogs] = useState<string[]>([]);
  const logsEndRef = useRef<HTMLDivElement>(null);

  const addLog = useCallback((msg: string) => {
    setLogs((prev) => [...prev.slice(-199), msg]);
  }, []);

  useEffect(() => {
    logsEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [logs]);

  // Start detection when dialog opens, stop on close
  useEffect(() => {
    startBootloaderDetection();
    addLog('Scanning for PX4 bootloader...');

    const setupListener = async () => {
      const unsub = await onBootloaderFound((info) => {
        setDeviceInfo(info);
        addLog(`Bootloader found: ${info.port}`);
        appendAppLog({
          level: 'info',
          scope: 'bootloader',
          message: `Bootloader detected on ${info.port}`,
        });
      });
      return unsub;
    };

    let cleanup: (() => void) | undefined;
    setupListener().then((fn) => { cleanup = fn; });

    return () => {
      stopBootloaderDetection();
      if (cleanup) cleanup();
    };
  }, [addLog]);

  // Listen for flash progress
  useEffect(() => {
    if (!isFlashing) return;

    const setup = async () => {
      const unsub = await onFlashProgress((data) => {
        setProgress(data);
        setLogs((prev) => [...prev.slice(-199), `[${data.stage}] ${data.message}`]);
        if (data.stage === 'done' || data.stage === 'error') {
          appendAppLog({
            level: data.stage === 'error' ? 'error' : 'info',
            scope: 'bootloader',
            message: data.message,
          });
        }
        if (data.stage === 'done' || data.stage === 'error') {
          setIsFlashing(false);
        }
      });
      return unsub;
    };

    let cleanup: (() => void) | undefined;
    setup().then((fn) => { cleanup = fn; });

    return () => {
      if (cleanup) cleanup();
    };
  }, [isFlashing]);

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
    if (!deviceInfo || !filePath) return;

    stopBootloaderDetection();
    setIsFlashing(true);
    setProgress({ stage: 'starting', percent: 0, message: `Flashing ${deviceInfo.port}...` });
    addLog(`[info] Starting flash on ${deviceInfo.port}`);
    appendAppLog({
      level: 'info',
      scope: 'bootloader',
      message: `Starting flash on ${deviceInfo.port}`,
    });

    flashBootloaderFirmware(deviceInfo.port, filePath);
  };

  const handleCancel = async () => {
    await cancelBootloaderFlash();
    addLog('Cancelling...');
    appendAppLog({
      level: 'warn',
      scope: 'bootloader',
      message: 'Firmware flashing cancelled by user',
    });
  };

  const handleFlashAnother = () => {
    setProgress(null);
    setDeviceInfo(null);
    setIsFlashing(false);
    setLogs([]);
    addLog('Scanning for PX4 bootloader...');
    startBootloaderDetection();
  };

  const handleClose = () => {
    stopBootloaderDetection();
    if (isFlashing) cancelBootloaderFlash();
    onClose();
  };

  const isDone = progress?.stage === 'done' || progress?.stage === 'error';

  return (
    <div className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/60 p-6">
      <div className="flex max-h-[calc(100vh-3rem)] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-slate-700 bg-slate-900 text-slate-100 shadow-2xl">
        <header className="flex h-14 shrink-0 items-center justify-between border-b border-slate-700 bg-slate-900 px-4">
          <div className="flex items-center gap-3">
            <Upload className="text-amber-400" size={22} />
            <h1 className="text-sm font-bold tracking-wider text-slate-200">FIRMWARE FLASH</h1>
          </div>
          <button
            onClick={handleClose}
            className="inline-flex h-8 w-8 items-center justify-center rounded border border-slate-700 bg-slate-800 hover:bg-slate-700"
            title="Close"
          >
            <X size={15} />
          </button>
        </header>

        <main className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-6">
          <section className="bg-slate-800 rounded-lg border border-slate-700 p-4">
          {deviceInfo ? (
            <div className="space-y-2">
              <div className="flex items-center gap-3">
                <div className="w-3 h-3 rounded-full bg-green-500 animate-pulse" />
                <span className="text-sm font-mono text-green-300">Bootloader detected: {deviceInfo.port}</span>
              </div>
              <div className="grid grid-cols-2 gap-x-6 gap-y-1 text-xs font-mono text-slate-400">
                <div>BL rev: <span className="text-slate-200">{deviceInfo.blRev}</span></div>
                <div>Board ID: <span className="text-slate-200">{deviceInfo.boardId}</span></div>
                <div>Board rev: <span className="text-slate-200">{deviceInfo.boardRev}</span></div>
                <div>Flash size: <span className="text-slate-200">{(deviceInfo.flashSize / 1024).toFixed(0)} KB</span></div>
              </div>
            </div>
          ) : (
            <div className="flex items-center gap-3">
              <div className="w-3 h-3 rounded-full bg-slate-500" />
              <span className="text-sm text-slate-400">Waiting for flight controller...</span>
              <RefreshCw size={14} className="text-slate-500 animate-spin ml-auto" />
            </div>
          )}
          </section>

          <section className="bg-slate-800 rounded-lg border border-slate-700 p-4">
            <div className="flex items-center gap-3">
              <label className="text-xs text-slate-400 uppercase tracking-wider w-16 shrink-0">Firmware</label>
              <input
                value={filePath ?? ''}
                readOnly
                className="flex-1 bg-slate-900 border border-slate-600 rounded px-3 py-2 text-sm font-mono text-slate-200 outline-none"
                placeholder="Select .bin firmware file..."
              />
              <button
                onClick={handleBrowse}
                disabled={isFlashing}
                className="px-4 h-9 inline-flex items-center justify-center rounded bg-cyan-700 hover:bg-cyan-600 text-sm font-semibold disabled:opacity-50"
              >
                Browse
              </button>
            </div>
          </section>

          <section className="flex items-center gap-4">
            {!isFlashing && !isDone ? (
              <button
                onClick={handleStartFlash}
                disabled={!deviceInfo || !filePath}
                className="flex-1 py-3 rounded-lg flex items-center justify-center gap-2 font-bold bg-amber-600 hover:bg-amber-500 text-slate-50 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
              >
                <Upload size={18} />
                Start Flash
              </button>
            ) : isFlashing && !isDone ? (
              <button
                onClick={handleCancel}
                className="flex-1 py-3 rounded-lg flex items-center justify-center gap-2 font-bold bg-red-700 hover:bg-red-600 text-slate-50 transition-colors"
              >
                Cancel
              </button>
            ) : (
              <>
                <button
                  onClick={handleFlashAnother}
                  className="flex-1 py-3 rounded-lg flex items-center justify-center gap-2 font-bold bg-amber-600 hover:bg-amber-500 text-slate-50 transition-colors"
                >
                  <Upload size={18} />
                  Flash Another
                </button>
                <button
                  onClick={handleClose}
                  className="flex-1 py-3 rounded-lg flex items-center justify-center gap-2 font-bold bg-slate-600 hover:bg-slate-500 text-slate-50 transition-colors"
                >
                  Close
                </button>
              </>
            )}
          </section>

          {(progress || isFlashing) && (
            <section className="bg-slate-800 rounded-lg border border-slate-700 p-4">
              <div className="flex items-center justify-between mb-2">
                <span className="text-xs text-slate-400 uppercase tracking-wider">{progress?.stage ?? 'starting'}</span>
                {progress?.stage === 'erasing' ? (
                  <RefreshCw size={14} className="text-cyan-400 animate-spin" />
                ) : (
                  <span className="text-sm font-mono text-cyan-300">{progress?.percent.toFixed(0) ?? 0}%</span>
                )}
              </div>
              <div className="w-full h-3 bg-slate-900 rounded-full overflow-hidden">
                {progress?.stage === 'erasing' ? (
                  <div className="h-full bg-cyan-500 animate-pulse rounded-full" style={{ width: '100%' }} />
                ) : (
                  <div
                    className={`h-full rounded-full transition-all duration-300 ${progress?.stage === 'error' ? 'bg-red-500' : 'bg-cyan-500'}`}
                    style={{ width: `${Math.min(progress?.percent ?? 0, 100)}%` }}
                  />
                )}
              </div>
              <div className="mt-2 text-xs text-slate-400 font-mono">{progress?.message}</div>
            </section>
          )}

          <section className="flex min-h-[240px] flex-1 flex-col overflow-hidden rounded-lg border border-slate-700 bg-slate-800">
            <div className="flex items-center justify-between border-b border-slate-700 px-4 py-2">
              <span className="text-slate-400 text-xs tracking-wider">LOG</span>
              <button onClick={() => setLogs([])} className="text-slate-600 hover:text-slate-400 text-[10px] transition-colors">
                CLEAR
              </button>
            </div>
            <div className="flex-1 overflow-y-auto p-3 font-mono text-[11px] leading-relaxed">
              {logs.length === 0 ? (
                <span className="text-slate-600 italic">Plug in flight controller in bootloader mode to begin.</span>
              ) : (
                logs.map((msg, i) => (
                  <div key={i} className="text-slate-400 border-b border-slate-800 last:border-0 py-0.5">{msg}</div>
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
