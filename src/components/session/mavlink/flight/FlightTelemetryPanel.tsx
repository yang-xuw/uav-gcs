import type { MavlinkFlightState } from '../useMavlinkSelectors';

interface Props {
  flight: MavlinkFlightState;
}

function valueWithUnit(value: number | null, unit: string, digits = 1): string {
  return value === null ? '—' : `${value.toFixed(digits)} ${unit}`;
}

export default function FlightTelemetryPanel({ flight }: Props) {
  const values = [
    { label: 'Airspeed', value: valueWithUnit(flight.airSpeed, 'm/s') },
    { label: 'Climb', value: valueWithUnit(flight.climbRate, 'm/s') },
    { label: 'Throttle', value: valueWithUnit(flight.throttlePercent, '%', 0) },
    {
      label: 'Heading',
      value: flight.heading === null
        ? '—'
        : `${Math.round(flight.heading).toString().padStart(3, '0')}°`,
    },
  ];

  return (
    <section className="overflow-hidden rounded-xl border border-slate-800 bg-slate-900/80">
      <div className="border-b border-slate-800 px-3 py-2">
        <h3 className="text-[10px] font-semibold uppercase tracking-[0.16em] text-slate-400">
          Motion
        </h3>
        <p className="text-[9px] text-slate-600">Latest VFR telemetry</p>
      </div>
      <div className="grid grid-cols-2">
        {values.map(({ label, value }, index) => (
          <div
            key={label}
            className={`px-3 py-3 ${
              index % 2 === 0 ? 'border-r border-slate-800' : ''
            } ${index < 2 ? 'border-b border-slate-800' : ''}`}
          >
            <div className="text-[9px] font-semibold uppercase tracking-[0.12em] text-slate-600">
              {label}
            </div>
            <div className="mt-0.5 font-mono text-sm font-semibold tabular-nums text-slate-200">
              {value}
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}
