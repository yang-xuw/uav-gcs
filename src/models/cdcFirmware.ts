import type { FirmwareLogEntry } from './firmwareTask';

export type CdcFirmwareAction = 'inspect' | 'update' | 'abort' | 'reboot';

export interface CdcPackageInfo {
  fileName: string;
  targetId: number;
  hardwareMin: number;
  hardwareMax: number;
  firmwareVersion: string;
  payloadSize: number;
  payloadCrc32: number;
  payloadSha256: string;
}

export interface CdcDeviceInfo {
  state: number;
  nextOffset: number;
  targetId: number;
  hardwareRevision: number;
  bootloaderVersion: number;
  flags: number;
  payloadCapacity: number;
  maximumChunkSize: number;
  flashWriteAlignment: number;
  activeSource: number;
  bootSessionId: number;
  transferId: number;
  activePayloadSize: number;
  activeFirmwareVersion: string;
  activePayloadSha256: string;
  installedPayloadSize: number;
  installedFirmwareVersion: string;
  installedPayloadSha256: string;
}

export interface CdcFirmwareSnapshot {
  revision: number;
  taskId: string | null;
  running: boolean;
  cancelRequested: boolean;
  action: CdcFirmwareAction | null;
  stage: string;
  percent: number;
  message: string;
  portName: string | null;
  sourcePortName: string | null;
  device: CdcDeviceInfo | null;
  package: CdcPackageInfo | null;
  committed: boolean;
  rebootConfirmed: boolean;
  logs: FirmwareLogEntry[];
}

export const INITIAL_CDC_FIRMWARE_SNAPSHOT: CdcFirmwareSnapshot = {
  revision: 0, taskId: null, running: false, cancelRequested: false, action: null, stage: 'idle', percent: 0,
  message: 'Select a package and start the update before resetting the device.', portName: null,
  sourcePortName: null,
  device: null, package: null, committed: false, rebootConfirmed: false, logs: [],
};
