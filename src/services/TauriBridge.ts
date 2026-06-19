import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';

// ---------------------------------------------------------------------------
// Bootloader types and API — the only remaining direct Tauri bridge surface
// after the Phase 9 cutover. All session features use SessionBridge.
// ---------------------------------------------------------------------------

export interface SerialPortInfo {
  name: string;
  port_type: string;
}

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

export function listSerialPorts(): Promise<SerialPortInfo[]> {
  return invoke('list_serial_ports');
}

export function startBootloaderDetection(): Promise<void> {
  return invoke('start_bootloader_detection');
}

export function stopBootloaderDetection(): Promise<void> {
  return invoke('stop_bootloader_detection');
}

export function flashBootloaderFirmware(portName: string, filePath: string): Promise<void> {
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
