/** One user-facing line of a native firmware task log (PX4 flash or CDC update). */
export interface FirmwareLogEntry {
  timestampMs: number;
  level: string;
  message: string;
}
