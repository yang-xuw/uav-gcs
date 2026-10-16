import { useEffect, useState } from 'react';
import { MIB } from '../models/bufferLimits';
import { sessionDeliveryStats, type SessionDeliveryStats } from '../services/SessionBridge';
import { useSessionStore } from '../store/useSessionStore';

export default function SessionResourceStatus() {
  const bytes = useSessionStore(state => state.cacheEstimatedBytes);
  const budget = useSessionStore(state => state.cacheBudgetBytes);
  const usage = useSessionStore(state => state.cacheUsageBySession);
  const [delivery, setDelivery] = useState<SessionDeliveryStats | null>(null);
  useEffect(() => {
    let disposed = false;
    const read = () => { void sessionDeliveryStats().then(value => { if (!disposed) setDelivery(value); }).catch(() => { }); };
    read();
    const timer = setInterval(read, 1000);
    return () => { disposed = true; clearInterval(timer); };
  }, []);
  const samples = Object.values(usage).reduce((total, current) => total + current.evictedSamples, 0);
  const frames = Object.values(usage).reduce((total, current) => total + current.evictedRawFrames, 0);
  return <div className="flex shrink-0 flex-wrap gap-x-4 gap-y-1 border-b border-slate-800 px-6 py-2 text-[11px] tabular-nums text-slate-400"
    title="Estimated retained telemetry allocations; browser, chart and temporary task allocations are additional. History eviction counts are due to memory budgets.">
    <span>Cache {(bytes / MIB).toFixed(1)} / {Math.round(budget / MIB)} MiB</span>
    <span>History evicted: {samples.toLocaleString()} samples · {frames.toLocaleString()} frames</span>
    {delivery && <>
      <span>IPC {(delivery.inFlightBytes / MIB).toFixed(1)} / {delivery.maxInFlightBytes / MIB} MiB · {delivery.inFlightEvents} pending</span>
      <span>Parser {(delivery.parserBytes / MIB).toFixed(1)} / {delivery.maxParserBytes / MIB} MiB</span>
    </>}
  </div>;
}
