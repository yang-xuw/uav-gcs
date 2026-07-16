import type { MavlinkFlightState } from '../useMavlinkSelectors';

export type FlightDetailId =
  | 'battery'
  | 'gps'
  | 'mode'
  | 'position'
  | 'altitude'
  | 'speed';

interface Props {
  flight: MavlinkFlightState;
  isLive: boolean;
  selectedDetail: FlightDetailId | null;
  onSelectDetail: (detail: FlightDetailId | null) => void;
}

interface StatusItem {
  id: FlightDetailId;
  label: string;
  primary: string;
  secondary: string;
  tone?: string;
}

function gpsFixLabel(fixType: number | null): string {
  switch (fixType) {
    case 2: return '2D FIX';
    case 3: return '3D FIX';
    case 4: return 'DGPS';
    case 5: return 'RTK FLOAT';
    case 6: return 'RTK FIXED';
    case 7: return 'STATIC';
    case 8: return 'PPP';
    case 0: return 'NO GPS';
    case 1: return 'NO FIX';
    default: return '—';
  }
}

export default function FlightStatusBar({
  flight,
  isLive,
  selectedDetail,
  onSelectDetail,
}: Props) {
  const hasHeartbeat = flight.heartbeatLastSeenMs !== null;
  const vehicleState = flight.armed === null
    ? isLive && !hasHeartbeat ? 'WAITING' : 'NO STATE'
    : flight.armed ? 'ARMED' : 'DISARMED';
  const batterySecondary = flight.batteryVoltage === null
    ? 'Voltage unavailable'
    : `${flight.batteryVoltage.toFixed(1)} V`;
  const items: StatusItem[] = [
    {
      id: 'mode',
      label: 'Vehicle',
      primary: vehicleState,
      secondary: flight.flightMode ? `Mode ${flight.flightMode}` : 'Mode unavailable',
      tone: flight.armed ? 'text-red-400' : flight.armed === false ? 'text-emerald-300' : 'text-slate-400',
    },
    {
      id: 'gps',
      label: 'GPS',
      primary: gpsFixLabel(flight.gpsFixType),
      secondary: flight.gpsSatellites === null
        ? 'Satellites —'
        : `${flight.gpsSatellites} satellites`,
      tone: flight.gpsFixType === null
        ? 'text-slate-500'
        : flight.gpsFixType >= 3 ? 'text-emerald-300' : 'text-amber-300',
    },
    {
      id: 'battery',
      label: 'Battery',
      primary: flight.batteryPercent === null ? '—' : `${flight.batteryPercent}%`,
      secondary: batterySecondary,
      tone: flight.batteryPercent !== null && flight.batteryPercent <= 20
        ? 'text-red-400'
        : flight.batteryPercent !== null && flight.batteryPercent <= 35
          ? 'text-amber-300'
          : 'text-slate-100',
    },
  ];

  return (
    <div className="plot-scrollbar-horizontal flex min-w-0 flex-1 items-center gap-1 overflow-x-auto overflow-y-hidden">
      <div
        className={`mr-1 inline-flex h-8 shrink-0 items-center gap-2 rounded-md border px-2.5 text-[10px] font-semibold tracking-wide ${
          isLive
            ? 'border-emerald-900/80 bg-emerald-950/25 text-emerald-300'
            : 'border-slate-800 bg-slate-950/40 text-slate-500'
        }`}
        title={isLive ? 'Session telemetry is available' : 'Session telemetry is offline'}
      >
        <span className={`h-1.5 w-1.5 rounded-full ${isLive ? 'bg-emerald-400' : 'bg-slate-600'}`} />
        {isLive ? 'LIVE' : 'OFFLINE'}
      </div>

      {items.map((item) => {
        const selected = selectedDetail === item.id;
        return (
          <button
            key={item.id}
            type="button"
            aria-controls="flight-overview-detail"
            aria-expanded={selected}
            onClick={() => onSelectDetail(selected ? null : item.id)}
            className={`group inline-flex h-9 min-w-0 shrink-0 items-center gap-2.5 rounded-md border px-2.5 text-left transition-colors focus-visible:outline focus-visible:outline-1 focus-visible:outline-emerald-400 ${
              selected
                ? 'border-emerald-700/70 bg-emerald-950/20'
                : 'border-transparent hover:border-slate-700 hover:bg-slate-800/65'
            }`}
          >
            <div className="min-w-0">
              <div className="text-[9px] font-semibold uppercase leading-none tracking-[0.12em] text-slate-500">
                {item.label}
              </div>
              <div className={`mt-1 font-mono text-[12px] font-semibold leading-none tabular-nums ${item.tone ?? 'text-slate-100'}`}>
                {item.primary}
              </div>
            </div>
            <span className="max-w-28 truncate font-mono text-[10px] tabular-nums text-slate-500 max-[760px]:hidden">
              {item.secondary}
            </span>
          </button>
        );
      })}
    </div>
  );
}
