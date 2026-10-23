import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import type { CdcFirmwareAction, CdcFirmwareSnapshot, CdcPackageInfo } from '../models/cdcFirmware';

export const inspectCdcFirmwarePackage = (filePath: string) => invoke<CdcPackageInfo>('inspect_cdc_firmware_package', { filePath });
export const getCdcFirmwareStatus = () => invoke<CdcFirmwareSnapshot>('cdc_firmware_status');
export const startCdcFirmwareTask = (action: CdcFirmwareAction, portName: string | null, filePath: string | null) =>
  invoke<CdcFirmwareSnapshot>('start_cdc_firmware_task', { action, portName, filePath });
export const cancelCdcFirmwareTask = () => invoke<void>('cancel_cdc_firmware_task');
export const onCdcFirmwareStatus = (callback: (snapshot: CdcFirmwareSnapshot) => void) =>
  listen<CdcFirmwareSnapshot>('cdc-firmware-status', event => callback(event.payload));
