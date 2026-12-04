import { MIB } from '../models/bufferLimits';
import { useSessionStore } from '../store/useSessionStore';

const size = (bytes: number) => bytes >= 1024 * MIB ? `${(bytes / (1024 * MIB)).toFixed(1)} GiB` : `${(bytes / MIB).toFixed(1)} MiB`;

export default function SessionResourceStatus() {
  const bytes = useSessionStore(state => state.cacheEstimatedBytes);
  const budget = useSessionStore(state => state.cacheBudgetBytes);
  const usage = useSessionStore(state => state.cacheUsageBySession);
  const delivery = useSessionStore(state => state.resourceStats);
  const error = useSessionStore(state => state.memoryMonitorError);
  const samples = Object.values(usage).reduce((total, current) => total + current.evictedSamples, 0);
  const messages = Object.values(usage).reduce((total, current) => total + current.evictedMessages, 0);
  const frames = Object.values(usage).reduce((total, current) => total + current.evictedRawFrames, 0);
  return <div className="flex shrink-0 flex-wrap gap-x-4 gap-y-1 border-b border-slate-800 px-6 py-2 text-xs tabular-nums text-slate-400"
    title="Data budgets adapt to available system memory, with space reserved for the system, charts and temporary allocations. These are retained-data estimates, not total process memory.">
    <span>Cache {size(bytes)} / {budget === null ? 'measuring…' : size(budget)} · Auto</span>
    <span>History evicted: {samples.toLocaleString()} samples · {frames.toLocaleString()} frames · {messages.toLocaleString()} decoded messages</span>
    {delivery && <>
      <span>IPC {(delivery.inFlightBytes / MIB).toFixed(1)} / {delivery.maxInFlightBytes / MIB} MiB · {delivery.inFlightEvents} pending</span>
      <span>Parser {size(delivery.parserBytes)}</span>
      <span>System available {size(delivery.memory.availableBytes)} / {size(delivery.memory.totalBytes)}</span>
      <span>System reserve {size(delivery.memory.reserveBytes)}</span>
    </>}
    {error && <span className="text-amber-400" title={error}>Memory monitoring unavailable</span>}
  </div>;
}
