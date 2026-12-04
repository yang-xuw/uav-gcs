import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import type { CdcFirmwareAction, CdcFirmwareSnapshot, CdcPackageInfo } from '../models/cdcFirmware';

export const inspectCdcFirmwarePackage = (filePath: string) => invoke<CdcPackageInfo>('inspect_cdc_firmware_package', { filePath });
export const getCdcFirmwareStatus = () => invoke<CdcFirmwareSnapshot>('cdc_firmware_status');
export const startCdcFirmwareTask = (
  action: CdcFirmwareAction, portName: string | null, filePath: string | null, taskId?: string, expectedRevision?: number, sourcePort?: string,
) => invoke<CdcFirmwareSnapshot>('start_cdc_firmware_task', {
  action, portName, filePath, taskId, ...(expectedRevision === undefined ? {} : { expectedRevision }),
  ...(sourcePort === undefined ? {} : { sourcePort }),
});
/** Scans every candidate serial port for a CDC bootloader while the tool is visible. */
export const startCdcDetection = () => invoke<void>('start_cdc_detection');
export const stopCdcDetection = () => invoke<void>('stop_cdc_detection');
export const cancelCdcFirmwareTask = (taskId?: string) => invoke<void>('cancel_cdc_firmware_task', { taskId });
export const onCdcFirmwareStatus = (callback: (snapshot: CdcFirmwareSnapshot) => void) =>
  listen<CdcFirmwareSnapshot>('cdc-firmware-status', event => callback(event.payload));
