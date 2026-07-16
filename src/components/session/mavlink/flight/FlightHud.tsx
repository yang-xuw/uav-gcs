interface Props {
  roll: number | null;
  pitch: number | null;
  heading: number | null;
}

function formatAngle(value: number | null): string {
  return value === null ? '—' : `${value.toFixed(1)}°`;
}

export default function FlightHud({ roll, pitch, heading }: Props) {
  const rollValue = roll ?? 0;
  const pitchValue = pitch ?? 0;
  const hasAttitude = roll !== null || pitch !== null;

  return (
    <section className="flex min-h-[250px] flex-1 flex-col overflow-hidden rounded-xl border border-slate-800 bg-slate-900/80">
      <div className="flex items-center justify-between border-b border-slate-800 px-3 py-2">
        <div>
          <h3 className="text-[10px] font-semibold uppercase tracking-[0.16em] text-slate-400">
            Attitude
          </h3>
          <p className="text-[9px] text-slate-600">Aircraft reference</p>
        </div>
        <span className="font-mono text-[10px] tabular-nums text-slate-500">
          HDG {heading === null ? '—' : `${Math.round(heading).toString().padStart(3, '0')}°`}
        </span>
      </div>

      <div className="relative min-h-40 flex-1 overflow-hidden bg-[#111923]">
        <div
          className="absolute left-[-50%] top-[-50%] h-[200%] w-[200%] origin-center transition-transform duration-75"
          style={{
            transform: `translateY(${pitchValue * 1.5}px) rotate(${-rollValue}deg)`,
          }}
        >
          <div className="h-1/2 bg-gradient-to-b from-[#263b4b] to-[#1c303d]" />
          <div className="h-1/2 border-t border-slate-300/70 bg-gradient-to-b from-[#3a3531] to-[#252422]" />
        </div>

        <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
          <div className="absolute left-1/2 top-1/2 h-px w-12 -translate-x-1/2 bg-white/50" />
          <div className="absolute left-1/2 top-1/2 h-px w-8 -translate-x-1/2 -translate-y-7 bg-white/30" />
          <div className="absolute left-1/2 top-1/2 h-px w-8 -translate-x-1/2 translate-y-7 bg-white/30" />
          <div className="relative h-6 w-24">
            <span className="absolute left-0 top-2 h-1 w-9 rounded-full bg-emerald-200 shadow-sm shadow-black/70" />
            <span className="absolute right-0 top-2 h-1 w-9 rounded-full bg-emerald-200 shadow-sm shadow-black/70" />
            <span className="absolute left-1/2 top-2 h-4 w-1 -translate-x-1/2 rounded-full bg-emerald-200 shadow-sm shadow-black/70" />
          </div>
        </div>

        {!hasAttitude && (
          <div className="absolute inset-0 flex items-center justify-center bg-slate-950/65 text-[10px] font-medium text-slate-400 backdrop-blur-[1px]">
            Waiting for attitude telemetry
          </div>
        )}
      </div>

      <div className="grid grid-cols-3 divide-x divide-slate-800 border-t border-slate-800">
        {[
          ['ROLL', formatAngle(roll)],
          ['PITCH', formatAngle(pitch)],
          ['HEADING', formatAngle(heading)],
        ].map(([label, value]) => (
          <div key={label} className="px-2 py-2 text-center">
            <div className="text-[8px] font-semibold tracking-[0.14em] text-slate-600">{label}</div>
            <div className="font-mono text-xs tabular-nums text-slate-200">{value}</div>
          </div>
        ))}
      </div>
    </section>
  );
}
