import type { MavlinkSourceStats } from '../../../store/useSessionStore';

interface Props {
  sources: MavlinkSourceStats[];
}

function ProtocolMetric({
  label,
  value,
  tone = 'normal',
  title,
}: {
  label: string;
  value: string;
  tone?: 'normal' | 'warn';
  title?: string;
}) {
  return (
    <div className="inline-flex items-baseline gap-1.5" title={title}>
      <span className="text-slate-600">{label}</span>
      <span className={`font-mono tabular-nums ${
        tone === 'warn' ? 'text-amber-300' : 'text-slate-300'
      }`}>
        {value}
      </span>
    </div>
  );
}

export default function MavlinkProtocolStatsPanel({ sources }: Props) {
  const totalPackets = sources.reduce((sum, source) => sum + source.packetCount, 0);
  const totalMissing = sources.reduce((sum, source) => sum + source.missingPackets, 0);
  const totalGaps = sources.reduce((sum, source) => sum + source.sequenceGaps, 0);
  const totalResets = sources.reduce((sum, source) => sum + source.sequenceResets, 0);
  const expectedPackets = totalPackets + totalMissing;
  const totalLoss = expectedPackets > 0 ? (totalMissing / expectedPackets) * 100 : 0;
  const sourceLabels = sources
    .map((source) => `${source.systemId}/${source.componentId}`)
    .sort((a, b) => a.localeCompare(b))
    .join(', ');
  const missingTone = totalMissing > 0 ? 'warn' : 'normal';

  return (
    <div className="shrink-0 border-b border-slate-800 bg-slate-950">
      <div className="plot-scrollbar-horizontal flex items-center gap-4 overflow-x-auto whitespace-nowrap px-3 py-1.5 text-[10px]">
        <ProtocolMetric
          label="Sources"
          value={String(sources.length)}
          title={sourceLabels ? `Sources: ${sourceLabels}` : undefined}
        />
        <ProtocolMetric label="Packets" value={totalPackets.toLocaleString()} />
        <ProtocolMetric label="Missing" value={totalMissing.toLocaleString()} tone={missingTone} />
        <ProtocolMetric label="Loss" value={`${totalLoss.toFixed(2)}%`} tone={missingTone} />
        <ProtocolMetric
          label="Seq Gaps"
          value={totalGaps.toLocaleString()}
          tone={totalGaps > 0 ? 'warn' : 'normal'}
        />
        <ProtocolMetric
          label="Resets"
          value={totalResets.toLocaleString()}
          tone={totalResets > 0 ? 'warn' : 'normal'}
        />
      </div>
    </div>
  );
}

