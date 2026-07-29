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
    <section className="flex min-h-[290px] flex-1 flex-col overflow-hidden bg-[#081923]">
      <div className="flex min-h-12 items-center justify-between border-b border-cyan-950 bg-[#0b202c] px-4">
        <h3 className="text-[12px] font-semibold uppercase tracking-[0.12em] text-cyan-100">
          Attitude
        </h3>
        <span className="font-mono text-[15px] font-semibold tabular-nums text-emerald-200">
          <span className="mr-2 text-[11px] font-normal text-cyan-600">HDG</span>
          {heading === null ? '—' : `${Math.round(heading).toString().padStart(3, '0')}°`}
        </span>
      </div>

      <div className="relative min-h-44 flex-1 overflow-hidden bg-[#06151d]">
        <div
          className="absolute left-[-50%] top-[-50%] h-[200%] w-[200%] origin-center transition-transform duration-75"
          style={{
            transform: `translateY(${pitchValue * 1.5}px) rotate(${-rollValue}deg)`,
          }}
        >
          <div className="h-1/2 bg-gradient-to-b from-sky-500 via-sky-700 to-cyan-900" />
          <div className="h-1/2 border-t-2 border-emerald-100/90 bg-gradient-to-b from-emerald-700 via-emerald-900 to-[#071c19]" />
        </div>

        <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
          <div className="absolute left-1/2 top-1/2 h-px w-14 -translate-x-1/2 bg-cyan-50/80" />
          <div className="absolute left-1/2 top-1/2 h-px w-9 -translate-x-1/2 -translate-y-8 bg-cyan-50/55" />
          <div className="absolute left-1/2 top-1/2 h-px w-9 -translate-x-1/2 translate-y-8 bg-emerald-50/55" />
          <div className="relative h-6 w-24">
            <span className="absolute left-0 top-2 h-1 w-9 rounded-full bg-emerald-300 shadow-sm shadow-emerald-950" />
            <span className="absolute right-0 top-2 h-1 w-9 rounded-full bg-emerald-300 shadow-sm shadow-emerald-950" />
            <span className="absolute left-1/2 top-2 h-4 w-1 -translate-x-1/2 rounded-full bg-emerald-300 shadow-sm shadow-emerald-950" />
          </div>
        </div>

        {!hasAttitude && (
          <div className="absolute inset-0 flex items-center justify-center bg-[#06151d]/75 text-[12px] font-medium text-cyan-100 backdrop-blur-[1px]">
            Waiting for attitude telemetry
          </div>
        )}
      </div>

      <div className="grid grid-cols-2 divide-x divide-cyan-950 border-t border-cyan-950 bg-[#0b202c]">
        {[
          ['ROLL', formatAngle(roll)],
          ['PITCH', formatAngle(pitch)],
        ].map(([label, value]) => (
          <div key={label} className="px-3 py-2.5 text-center">
            <div className="text-[10px] font-semibold tracking-[0.1em] text-cyan-700">{label}</div>
            <div className="mt-0.5 font-mono text-[14px] font-medium tabular-nums text-emerald-100">{value}</div>
          </div>
        ))}
      </div>
    </section>
  );
}
