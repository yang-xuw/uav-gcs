import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';

// ---------------------------------------------------------------------------
// Bootloader types and API — the only remaining non-session direct Tauri
// bridge surface after the Phase 9 cutover.
// ---------------------------------------------------------------------------

export interface FlashProgress {
  stage: string;
  percent: number;
  message: string;
}

export interface BootloaderFound {
  port: string;
  blRev: number;
  boardId: number;
  boardRev: number;
  flashSize: number;
}

export interface BootloaderLog {
  level: 'debug' | 'info' | 'warn' | 'error';
  phase: string;
  message: string;
}

export function startBootloaderDetection(): Promise<void> {
  return invoke('start_bootloader_detection');
}

export function stopBootloaderDetection(): Promise<void> {
  return invoke('stop_bootloader_detection');
}

export function flashBootloaderFirmware(portName: string | null, filePath: string): Promise<void> {
  return invoke('flash_bootloader_firmware', { portName, filePath });
}

export function cancelBootloaderFlash(): Promise<void> {
  return invoke('cancel_bootloader_flash');
}

export function onFlashProgress(callback: (data: FlashProgress) => void): Promise<() => void> {
  return listen<FlashProgress>('flash-progress', (event) => callback(event.payload));
}

export function onBootloaderFound(callback: (data: BootloaderFound) => void): Promise<() => void> {
  return listen<BootloaderFound>('bootloader-found', (event) => callback(event.payload));
}

export function onBootloaderLog(callback: (data: BootloaderLog) => void): Promise<() => void> {
  return listen<BootloaderLog>('bootloader-log', (event) => callback(event.payload));
}
