import { INITIAL_CDC_FIRMWARE_SNAPSHOT, type CdcDeviceInfo, type CdcFirmwareSnapshot, type CdcPackageInfo } from '@src/models/cdcFirmware';

export const cdcPackage: CdcPackageInfo = {
  fileName: 'flying_hammer_app.pkg', targetId: 1919, hardwareMin: 1, hardwareMax: 1,
  firmwareVersion: '18446744073709551615', payloadSize: 786432, payloadCrc32: 0x12345678, payloadSha256: 'ab'.repeat(32),
};
export const cdcDevice: CdcDeviceInfo = {
  state: 0, nextOffset: 0, targetId: 1919, hardwareRevision: 1, bootloaderVersion: 1, flags: 1,
  payloadCapacity: 1966080, maximumChunkSize: 1024, flashWriteAlignment: 32, activeSource: 0,
  bootSessionId: 123, transferId: 0, activePayloadSize: 0, activeFirmwareVersion: '0', activePayloadSha256: '00'.repeat(32),
  installedPayloadSize: 524288, installedFirmwareVersion: '42', installedPayloadSha256: 'cd'.repeat(32),
};
export function cdcSnapshot(patch: Partial<CdcFirmwareSnapshot> = {}): CdcFirmwareSnapshot {
  return { ...INITIAL_CDC_FIRMWARE_SNAPSHOT, ...patch };
}
