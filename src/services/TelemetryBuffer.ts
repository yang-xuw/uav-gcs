import { setPlotActive, onMavlinkFields, type MavlinkFieldFrame } from './TauriBridge';

type DataPoint = { ts: number; vals: Record<string, number> };
type BufferStore = Map<string, DataPoint[]>;
export type FrameSubscriber = (frames: MavlinkFieldFrame[]) => void;

const MAX_POINTS = 120000;
const buffers: BufferStore = new Map();
const fieldNames: Map<string, string[]> = new Map();
const availableTypes: string[] = [];
let globalT0 = 0;
let initialized = false;
let totalFrames = 0;
let cleanupFn: (() => void) | null = null;
const subscribers: Set<FrameSubscriber> = new Set();

export function initTelemetryBuffer(): void {
  if (initialized) return;
  initialized = true;
  globalT0 = Date.now();

  void setPlotActive(true);

  onMavlinkFields((frames) => {
    totalFrames += frames.length;

    for (const frame of frames) {
      // Track available types
      if (!availableTypes.includes(frame.name)) {
        availableTypes.push(frame.name);
      }

      // Track field names per type
      const existing = fieldNames.get(frame.name);
      if (!existing) {
        fieldNames.set(frame.name, frame.values.map((v) => v[0]));
      } else {
        for (const [key] of frame.values) {
          if (!existing.includes(key)) existing.push(key);
        }
      }

      // Build values record
      const allVals: Record<string, number> = {};
      for (const [key, val] of frame.values) {
        allVals[key] = val;
      }

      // Append to global buffer
      let buf = buffers.get(frame.name);
      if (!buf) {
        buf = [];
        buffers.set(frame.name, buf);
      }
      buf.push({ ts: frame.timestampMs, vals: allVals });
      if (buf.length > MAX_POINTS) {
        buffers.set(frame.name, buf.slice(-MAX_POINTS));
      }
    }

    // Notify subscribers (e.g., open TelemetryPlot overlay)
    for (const sub of subscribers) {
      sub(frames);
    }
  }).then((fn) => {
    cleanupFn = fn;
  });
}

export function teardownTelemetryBuffer(): void {
  cleanupFn?.();
  cleanupFn = null;
  initialized = false;
  void setPlotActive(false);
}

export function subscribe(cb: FrameSubscriber): () => void {
  subscribers.add(cb);
  return () => { subscribers.delete(cb); };
}

export function getBuffer(msgType: string): DataPoint[] {
  return buffers.get(msgType) ?? [];
}

export function getAvailableTypes(): string[] {
  return availableTypes;
}

export function getFieldNames(msgType: string): string[] {
  return fieldNames.get(msgType) ?? [];
}

export function getGlobalT0(): number {
  return globalT0;
}

export function clearBuffer(msgType: string): void {
  buffers.delete(msgType);
  fieldNames.delete(msgType);
  const idx = availableTypes.indexOf(msgType);
  if (idx !== -1) availableTypes.splice(idx, 1);
}

export function getTotalFrames(): number {
  return totalFrames;
}
