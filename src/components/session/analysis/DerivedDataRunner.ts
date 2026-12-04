import { ChannelSampleBuffer, type ChannelSampleMap, type SampleSeries } from '../../../data/ChannelSampleBuffer';
import type { DerivedChannel } from '../../../models/plot';
import { orderedSamples } from '../plot/sampleWindow';
import { derivedKey, type DerivedResult, type SourcePatch } from './derivedEngine';
import { packSamples } from './workerTransfer';

interface Input { definitions: DerivedChannel[]; samples: ChannelSampleMap }
interface Output { samples: ChannelSampleMap; errors: Record<string, string>; busy: boolean }

export class DerivedDataRunner {
  private worker: Worker | null = null;
  private reject: ((reason: Error) => void) | null = null;
  private sent = new Map<string, SampleSeries>();
  private pending: Input | null = null;
  private running = false;
  private stopped = false;
  private epoch = 0;
  private id = 0;
  private signatures = new Map<string, string>();
  private state: Output = { samples: {}, errors: {}, busy: false };
  private listeners = new Set<() => void>();
  private sessionId: string;
  private sourceKey: string;
  constructor(sessionId: string, sourceKey = '') { this.sessionId = sessionId; this.sourceKey = sourceKey; }
  private queuedInput() { return this.pending; }
  getSnapshot = () => this.state;
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  private publish(patch: Partial<Output>) { this.state = { ...this.state, ...patch }; this.listeners.forEach(listener => listener()); }

  update(input: Input): void {
    this.stopped = false; this.pending = input;
    const keys = new Set(input.definitions.map(definition => derivedKey(definition.id)));
    const samples = Object.fromEntries(Object.entries(this.state.samples).filter(([key]) => keys.has(key)));
    const errors = Object.fromEntries(Object.entries(this.state.errors).filter(([key]) => keys.has(key)));
    let changed = Object.keys(samples).length !== Object.keys(this.state.samples).length;
    const signatures = new Map<string, string>();
    for (const definition of input.definitions) {
      const key = derivedKey(definition.id), signature = JSON.stringify(definition);
      signatures.set(key, signature);
      if (this.signatures.get(key) !== signature) { delete samples[key]; delete errors[key]; changed = true; }
    }
    this.signatures = signatures;
    if (changed) this.publish({ samples, errors });
    if (!input.definitions.length) { this.stop(); this.publish({ samples: {}, errors: {}, busy: false }); return; }
    if (!this.running) void this.run();
  }

  private async run(): Promise<void> {
    const input = this.pending;
    if (!input || this.stopped) return;
    this.pending = null; this.running = true; this.publish({ busy: true });
    const epoch = this.epoch, id = ++this.id;
    try {
      this.worker ??= new Worker(new URL('./analysis.worker.ts', import.meta.url), { type: 'module', name: `derived-${this.sourceKey}` });
      const worker = this.worker;
      const keys = new Set(input.definitions.flatMap(definition => definition.inputs.map(item => item.channelKey)));
      for (const key of this.sent.keys()) if (!keys.has(key)) this.sent.delete(key);
      const patches: SourcePatch[] = [], next = new Map(this.sent);
      for (const key of keys) {
        const source = orderedSamples(input.samples[key] ?? ChannelSampleBuffer.empty), old = this.sent.get(key);
        if (source === old) continue;
        const prefix = old && source.length > old.length && (old.length === 0 ||
          (source.at(0)?.timestampMs === old.at(0)?.timestampMs && source.at(0)?.value === old.at(0)?.value
            && source.at(old.length - 1)?.timestampMs === old.at(-1)?.timestampMs
            && Object.is(source.at(old.length - 1)?.value, old.at(-1)?.value)));
        const start = prefix ? old.length : 0;
        const numbers = await packSamples(source, start, source.length, () => epoch !== this.epoch || this.stopped);
        patches.push({ key, start, numbers }); next.set(key, source);
      }
      if (epoch !== this.epoch || this.stopped) return;
      const response = await new Promise<{ results?: DerivedResult[]; error?: string }>((resolve, reject) => {
        this.reject = reject;
        worker.onmessage = event => { if (event.data.id === id) resolve(event.data); };
        worker.onerror = event => reject(new Error(event.message || 'Analysis worker failed'));
        worker.postMessage({ id, kind: 'derive', definitions: input.definitions, patches }, patches.map(patch => patch.numbers.buffer as ArrayBuffer));
      }).finally(() => { if (epoch === this.epoch) this.reject = null; });
      if (epoch !== this.epoch || this.stopped) return;
      if (response.error) throw new Error(response.error);
      this.sent = next;
      // A completed batch may be shown while newer samples are queued, but never under a different formula.
      const current = this.queuedInput()?.definitions ?? input.definitions;
      const samples = { ...this.state.samples }, errors = { ...this.state.errors };
      for (const result of response.results ?? []) {
        const definition = input.definitions.find(item => derivedKey(item.id) === result.key);
        if (!current.some(item => JSON.stringify(item) === JSON.stringify(definition))) continue;
        const previous = samples[result.key];
        const buffer = previous instanceof ChannelSampleBuffer ? previous : ChannelSampleBuffer.empty;
        samples[result.key] = buffer.takeFirst(result.start).appendNumeric({ sessionId: this.sessionId, channelKey: result.key }, result.numbers);
        if (result.error) errors[result.key] = result.error; else delete errors[result.key];
      }
      this.publish({ samples, errors });
    } catch (error) {
      if (epoch !== this.epoch || this.stopped) return;
      this.worker?.terminate(); this.worker = null; this.sent.clear();
      this.publish({ samples: {}, errors: Object.fromEntries(input.definitions.map(definition => [derivedKey(definition.id), String(error instanceof Error ? error.message : error)])) });
    } finally {
      if (epoch === this.epoch) {
        this.running = false;
        if (this.pending && !this.stopped) void this.run(); else this.publish({ busy: false });
      }
    }
  }

  stop(): void {
    this.stopped = true; this.epoch++; this.pending = null; this.running = false;
    this.reject?.(new Error('Analysis cancelled')); this.reject = null;
    this.worker?.terminate(); this.worker = null; this.sent.clear();
  }
}
