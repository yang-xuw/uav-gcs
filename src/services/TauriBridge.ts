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
