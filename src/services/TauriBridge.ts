import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';

export interface ConnStatus {
  status: 'DISCONNECTED' | 'CONNECTING' | 'CONNECTED';
  connType: 'NONE' | 'SERIAL' | 'NETWORK';
}

export interface TelemetryData {
  roll: number;
  pitch: number;
  yaw: number;
  alt: number;
  battery: number;
  flightMode: string;
  isArmed: boolean;
  gpsCount: number;
}

export interface MavlinkMessageEvent {
  sequence: number;
  timestampMs: number;
  name: string;
  messageId: number;
  systemId: number;
  componentId: number;
  packetSequence: number;
  payload: string;
}

export function connect(address: string): Promise<void> {
  return invoke('connect', { address });
}

export function disconnect(): Promise<void> {
  return invoke('disconnect');
}

export function setInspectorActive(active: boolean): Promise<void> {
  return invoke('set_inspector_active', { active });
}

export interface SerialPortInfo {
  name: string;
  port_type: string;
}

export function sendCommand(command: 'arm' | 'disarm' | 'rtl'): Promise<void> {
  return invoke('send_command', { command });
}

export function listSerialPorts(): Promise<SerialPortInfo[]> {
  return invoke('list_serial_ports');
}

export function onConnStatus(callback: (status: ConnStatus) => void): Promise<() => void> {
  return listen<ConnStatus>('conn-status', (event) => callback(event.payload));
}

export function onTelemetry(callback: (data: TelemetryData) => void): Promise<() => void> {
  return listen<TelemetryData>('telemetry', (event) => callback(event.payload));
}

export function onMavlinkMessages(callback: (messages: MavlinkMessageEvent[]) => void): Promise<() => void> {
  return listen<MavlinkMessageEvent[]>('mavlink-messages', (event) => callback(event.payload));
}

export function onBytesReceived(callback: (bytes: number) => void): Promise<() => void> {
  return listen<number>('bytes-received', (event) => callback(event.payload));
}

export function onError(callback: (msg: string) => void): Promise<() => void> {
  return listen<string>('conn-error', (event) => callback(event.payload));
}

export function onLogMsg(callback: (msg: string) => void): Promise<() => void> {
  return listen<string>('log-msg', (event) => callback(event.payload));
}

// --- Bootloader ---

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

// --- Telemetry Plot ---

export interface MavlinkFieldFrame {
  name: string;
  timestampMs: number;
  values: [string, number][];
}

export function setPlotActive(active: boolean): Promise<void> {
  return invoke('set_plot_active', { active });
}

export function onMavlinkFields(callback: (frames: MavlinkFieldFrame[]) => void): Promise<() => void> {
  return listen<MavlinkFieldFrame[]>('mavlink-fields', (event) => callback(event.payload));
}
