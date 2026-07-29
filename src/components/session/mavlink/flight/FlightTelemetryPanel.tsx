import type { MavlinkFlightState } from '../useMavlinkSelectors';
import type { FlightDetailId } from './FlightStatusBar';

interface Props {
  flight: MavlinkFlightState;
  selectedDetail: FlightDetailId | null;
  onSelectDetail: (detail: FlightDetailId) => void;
}

function valueWithUnit(value: number | null, unit: string, digits = 1): string {
  return value === null ? '—' : `${value.toFixed(digits)} ${unit}`;
}

export default function FlightTelemetryPanel({
  flight,
  selectedDetail,
  onSelectDetail,
}: Props) {
  const values = [
    {
      label: 'Relative altitude',
      value: valueWithUnit(flight.relativeAltitude, 'm'),
      detail: 'altitude' as const,
    },
    {
      label: 'Ground speed',
      value: valueWithUnit(flight.groundSpeed, 'm/s'),
      detail: 'speed' as const,
    },
    { label: 'Vertical speed', value: valueWithUnit(flight.climbRate, 'm/s'), detail: null },
    { label: 'Throttle', value: valueWithUnit(flight.throttlePercent, '%', 0), detail: null },
  ];

  return (
    <section className="shrink-0 overflow-hidden border-t border-slate-800 bg-slate-900/70 max-[920px]:border-l max-[680px]:border-l-0">
      <div className="flex min-h-12 items-center border-b border-slate-800 px-4">
        <h3 className="text-[12px] font-semibold uppercase tracking-[0.12em] text-slate-300">
          Flight data
        </h3>
      </div>
      <div className="divide-y divide-slate-800">
        {values.map(({ label, value, detail }) => {
          const selected = detail !== null && selectedDetail === detail;
          const className = `flex min-h-12 w-full min-w-0 items-center justify-between gap-4 px-4 py-2 text-left transition-colors ${
            selected ? 'bg-emerald-950/20' : detail ? 'hover:bg-slate-800/55' : ''
          }`;
          const content = (
            <>
              <div className="min-w-0 truncate text-[11px] font-medium text-slate-400">
                {label}
              </div>
              <div className="shrink-0 font-mono text-[16px] font-semibold tabular-nums text-slate-100">
                {value}
              </div>
            </>
          );

          return detail ? (
            <button
              key={label}
              type="button"
              aria-controls="flight-overview-detail"
              aria-expanded={selected}
              onClick={() => onSelectDetail(detail)}
              className={className}
              title={`Inspect ${label.toLowerCase()} telemetry`}
            >
              {content}
            </button>
          ) : (
            <div key={label} className={className}>
              {content}
            </div>
          );
        })}
      </div>
    </section>
  );
}
