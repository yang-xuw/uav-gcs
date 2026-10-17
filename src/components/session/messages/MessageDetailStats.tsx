interface Props {
  count: number;
  rateHz: number | null;
  timestamp: string;
  rateLabel?: string;
  timeLabel?: string;
}

export default function MessageDetailStats({
  count, rateHz, timestamp, rateLabel = 'Rate', timeLabel = 'Last seen',
}: Props) {
  const stats = [
    ['Count', count.toLocaleString()],
    [rateLabel, rateHz === null ? '—' : `${rateHz.toFixed(1)} Hz`],
    [timeLabel, timestamp],
  ];
  return (
    <dl role="group" aria-label="Message statistics" className="mb-4 grid grid-cols-3 gap-2">
      {stats.map(([label, value]) => (
        <div key={label} className="min-w-0 rounded bg-slate-800 px-2 py-1.5">
          <dt className="text-xs text-slate-500">{label}</dt>
          <dd className="break-words font-mono text-xs tabular-nums text-slate-200">{value}</dd>
        </div>
      ))}
    </dl>
  );
}
