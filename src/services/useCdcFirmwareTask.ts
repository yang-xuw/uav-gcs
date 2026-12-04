import { useCallback, useEffect, useRef, useState } from 'react';
import { INITIAL_CDC_FIRMWARE_SNAPSHOT, type CdcFirmwareAction, type CdcFirmwareSnapshot } from '../models/cdcFirmware';
import { appendAppLog } from '../store/useAppLogStore';
import { showToast } from '../store/useToastStore';
import { cancelCdcFirmwareTask, getCdcFirmwareStatus, onCdcFirmwareStatus, startCdcFirmwareTask } from './CdcFirmwareBridge';

export function useCdcFirmwareTask() {
  const [snapshot, setSnapshot] = useState(INITIAL_CDC_FIRMWARE_SNAPSHOT);
  const [ready, setReady] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Counts tasks seen finishing while this view is mounted.
  const [completedTasks, setCompletedTasks] = useState(0);
  const latest = useRef(INITIAL_CDC_FIRMWARE_SNAPSHOT);
  const mounted = useRef(false);
  const initialized = useRef(false);

  const accept = useCallback((next: CdcFirmwareSnapshot) => {
    if (!mounted.current || next.revision < latest.current.revision) return;
    if (initialized.current && latest.current.running && !next.running) {
      const tone = next.stage === 'error' ? 'error' : ['warning', 'committed', 'cancelled'].includes(next.stage) ? 'warning' : 'success';
      showToast({ tone, title: 'CDC firmware', message: next.message, durationMs: 8000 });
      appendAppLog({ level: tone === 'success' ? 'info' : tone === 'warning' ? 'warn' : 'error', scope: 'cdc-firmware', message: next.message });
      setCompletedTasks(count => count + 1);
    }
    initialized.current = true;
    latest.current = next;
    setSnapshot(next);
  }, []);

  useEffect(() => {
    mounted.current = true;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void (async () => {
      try {
        const cleanup = await onCdcFirmwareStatus(next => { if (!disposed) accept(next); });
        if (disposed) { cleanup(); return; }
        unlisten = cleanup;
        const initial = await getCdcFirmwareStatus();
        if (!disposed) { accept(initial); setReady(true); }
      } catch (failure) {
        if (!disposed) setError(String(failure));
      }
    })();
    return () => { disposed = true; mounted.current = false; unlisten?.(); };
  }, [accept]);

  const start = useCallback(async (action: CdcFirmwareAction, port: string | null, path: string | null, sourcePort?: string) => {
    setPending(true); setError(null);
    try {
      const next = sourcePort
        ? await startCdcFirmwareTask(action, port, path, undefined, undefined, sourcePort)
        : await startCdcFirmwareTask(action, port, path);
      accept(next);
    }
    catch (failure) { if (mounted.current) setError(String(failure)); }
    finally { if (mounted.current) setPending(false); }
  }, [accept]);

  const cancel = useCallback(async () => {
    setPending(true); setError(null);
    try {
      const taskId = latest.current.taskId;
      if (taskId) await cancelCdcFirmwareTask(taskId);
      else await cancelCdcFirmwareTask();
    }
    catch (failure) { if (mounted.current) setError(String(failure)); }
    finally { if (mounted.current) setPending(false); }
  }, []);

  return { snapshot, ready, pending, error, completedTasks, start, cancel };
}
