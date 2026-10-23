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
  const latest = useRef(INITIAL_CDC_FIRMWARE_SNAPSHOT);
  const mounted = useRef(false);
  const initialized = useRef(false);

  const accept = useCallback((next: CdcFirmwareSnapshot) => {
    if (!mounted.current || next.revision < latest.current.revision) return;
    if (initialized.current && latest.current.running && !next.running) {
      const tone = next.stage === 'error' ? 'error' : ['warning', 'committed', 'cancelled'].includes(next.stage) ? 'warning' : 'success';
      showToast({ tone, title: 'CDC firmware', message: next.message, durationMs: 8000 });
      appendAppLog({ level: tone === 'success' ? 'info' : tone === 'warning' ? 'warn' : 'error', scope: 'cdc-firmware', message: next.message });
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

  const start = useCallback(async (action: CdcFirmwareAction, port: string | null, path: string | null) => {
    setPending(true); setError(null);
    try { accept(await startCdcFirmwareTask(action, port, path)); }
    catch (failure) { if (mounted.current) setError(String(failure)); }
    finally { if (mounted.current) setPending(false); }
  }, [accept]);

  const cancel = useCallback(async () => {
    setPending(true); setError(null);
    try { await cancelCdcFirmwareTask(); }
    catch (failure) { if (mounted.current) setError(String(failure)); }
    finally { if (mounted.current) setPending(false); }
  }, []);

  return { snapshot, ready, pending, error, start, cancel };
}
