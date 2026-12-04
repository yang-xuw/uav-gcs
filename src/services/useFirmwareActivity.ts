import { isTauri } from '@tauri-apps/api/core';
import { useEffect, useState } from 'react';
import { appendAppLog } from '../store/useAppLogStore';
import { getCdcFirmwareStatus, onCdcFirmwareStatus } from './CdcFirmwareBridge';
import { getBootloaderFlashStatus, onFlashProgress } from './TauriBridge';

function watchRunning<T extends { revision: number; running: boolean; }>(
  listen: (accept: (status: T) => void) => Promise<() => void>,
  read: () => Promise<T | null>,
  setRunning: (running: boolean) => void,
) {
  let disposed = false;
  let unlisten: (() => void) | undefined;
  let revision = -1;
  const accept = (status: T) => {
    if (disposed || status.revision <= revision) return;
    revision = status.revision;
    setRunning(status.running);
  };
  void (async () => {
    const cleanup = await listen(accept);
    if (disposed) { cleanup(); return; }
    unlisten = cleanup;
    const initial = await read();
    if (initial) accept(initial);
  })().catch(error => {
    if (!disposed) appendAppLog({ level: 'warn', scope: 'firmware', message: `Could not read firmware activity: ${String(error)}` });
  });
  return () => {
    disposed = true;
    unlisten?.();
  };
}

export function useFirmwareActivity() {
  const [px4, setPx4] = useState(false);
  const [cdc, setCdc] = useState(false);
  useEffect(() => {
    if (!isTauri()) return;
    const stopPx4 = watchRunning(onFlashProgress, getBootloaderFlashStatus, setPx4);
    const stopCdc = watchRunning(onCdcFirmwareStatus, getCdcFirmwareStatus, setCdc);
    return () => { stopPx4(); stopCdc(); };
  }, []);
  return { px4, cdc };
}
