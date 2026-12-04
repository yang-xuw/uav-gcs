import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import type { FirmwareLogEntry } from '../models/firmwareTask';

// PX4 bootloader types and API. FWUP/CDC uses CdcFirmwareBridge.

export interface FlashStatus {
  revision: number;
  running: boolean;
  taskId: string | null;
  stage: string;
  /** Share of the firmware image programmed and acknowledged, 0 to 100. */
  percent: number;
  message: string;
  /** User-facing log lines of this task; probe details go to diagnostics only. */
  logs: FirmwareLogEntry[];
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

export function flashBootloaderFirmware(portName: string | null, filePath: string, expectedBoardId?: number, taskId?: string): Promise<void> {
  return invoke('flash_bootloader_firmware', { portName, filePath, expectedBoardId, taskId });
}

export function getBootloaderFlashStatus(): Promise<FlashStatus | null> {
  return invoke('bootloader_flash_status');
}

export function cancelBootloaderFlash(taskId?: string): Promise<void> {
  return invoke('cancel_bootloader_flash', { taskId });
}

export function onFlashProgress(callback: (data: FlashStatus) => void): Promise<() => void> {
  return listen<FlashStatus>('flash-progress', (event) => callback(event.payload));
}

export function onBootloaderFound(callback: (data: BootloaderFound) => void): Promise<() => void> {
  return listen<BootloaderFound>('bootloader-found', (event) => callback(event.payload));
}

export function onBootloaderLog(callback: (data: BootloaderLog) => void): Promise<() => void> {
  return listen<BootloaderLog>('bootloader-log', (event) => callback(event.payload));
}
