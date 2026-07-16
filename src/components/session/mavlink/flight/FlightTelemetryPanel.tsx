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
    <section className="flex min-h-[220px] flex-1 flex-col overflow-hidden border-t border-slate-800 bg-slate-900/70 max-[920px]:border-l max-[680px]:border-l-0">
      <div className="flex min-h-10 items-center border-b border-slate-800 px-3">
        <h3 className="text-[10px] font-semibold uppercase tracking-[0.16em] text-slate-400">
          Flight data
        </h3>
      </div>
      <div className="grid flex-1 grid-cols-2">
        {values.map(({ label, value, detail }, index) => {
          const selected = detail !== null && selectedDetail === detail;
          const className = `min-w-0 px-3 py-3 text-left transition-colors ${
            index % 2 === 0 ? 'border-r border-slate-800' : ''
          } ${index < 2 ? 'border-b border-slate-800' : ''} ${
            selected ? 'bg-emerald-950/20' : detail ? 'hover:bg-slate-800/55' : ''
          }`;
          const content = (
            <>
              <div className="text-[9px] font-semibold uppercase tracking-[0.1em] text-slate-500">
                {label}
              </div>
              <div className="mt-1 font-mono text-[15px] font-semibold tabular-nums text-slate-100">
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
