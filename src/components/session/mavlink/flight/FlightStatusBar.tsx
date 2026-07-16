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

function formatValue(value: number | null, digits: number, unit: string): string {
  return value === null ? '—' : `${value.toFixed(digits)} ${unit}`;
}

function formatCoordinate(
  value: number | null,
  positiveDirection: string,
  negativeDirection: string,
): string {
  if (value === null) return '—';
  const direction = value >= 0 ? positiveDirection : negativeDirection;
  return `${Math.abs(value).toFixed(4)}° ${direction}`;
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
  const batterySecondary = [
    flight.batteryVoltage === null ? null : `${flight.batteryVoltage.toFixed(1)} V`,
    flight.batteryCurrent === null ? null : `${flight.batteryCurrent.toFixed(1)} A`,
  ].filter(Boolean).join(' · ') || 'Power telemetry unavailable';
  const items: StatusItem[] = [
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
    {
      id: 'gps',
      label: 'GPS',
      primary: gpsFixLabel(flight.gpsFixType),
      secondary: flight.gpsSatellites === null
        ? 'Satellite count unavailable'
        : `${flight.gpsSatellites} satellites`,
      tone: flight.gpsFixType === null
        ? 'text-slate-500'
        : flight.gpsFixType >= 3 ? 'text-emerald-300' : 'text-amber-300',
    },
    {
      id: 'mode',
      label: 'Flight mode',
      primary: flight.flightMode ?? '—',
      secondary: `${vehicleState} · ${isLive ? 'LINK LIVE' : 'OFFLINE'}`,
      tone: flight.armed ? 'text-red-400' : 'text-cyan-300',
    },
    {
      id: 'position',
      label: 'Horizontal position',
      primary: formatCoordinate(flight.lat, 'N', 'S'),
      secondary: formatCoordinate(flight.lon, 'E', 'W'),
    },
    {
      id: 'altitude',
      label: 'Altitude',
      primary: `${formatValue(flight.absoluteAltitude, 1, 'm')} MSL`,
      secondary: `${formatValue(flight.aboveGroundAltitude, 1, 'm')} AGL`,
    },
    {
      id: 'speed',
      label: 'Speed',
      primary: `${formatValue(flight.groundSpeed, 1, 'm/s')} GS`,
      secondary: `${formatValue(flight.airSpeed, 1, 'm/s')} AS`,
    },
  ];

  return (
    <div className="grid grid-cols-6 divide-x divide-slate-800 max-[1180px]:grid-cols-3 max-[1180px]:divide-y max-[720px]:grid-cols-2">
      {items.map((item) => {
        const selected = selectedDetail === item.id;
        return (
          <button
            key={item.id}
            type="button"
            aria-controls="flight-overview-detail"
            aria-expanded={selected}
            onClick={() => onSelectDetail(selected ? null : item.id)}
            className={`group min-w-0 px-3 py-2.5 text-left transition-colors focus-visible:z-10 focus-visible:outline focus-visible:outline-1 focus-visible:outline-emerald-400 ${
              selected
                ? 'bg-slate-800/90 shadow-[inset_0_-2px_0_rgb(52_211_153)]'
                : 'hover:bg-slate-800/55'
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-[9px] font-semibold uppercase tracking-[0.14em] text-slate-500">
                {item.label}
              </span>
              <span className={`text-[8px] font-semibold tracking-wider transition-colors ${
                selected ? 'text-emerald-400' : 'text-slate-700 group-hover:text-slate-500'
              }`}>
                {selected ? 'OPEN' : 'DETAILS'}
              </span>
            </div>
            <div className="mt-1 flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5">
              <span className={`truncate font-mono text-sm font-semibold tabular-nums ${item.tone ?? 'text-slate-100'}`}>
                {item.primary}
              </span>
              <span className="truncate font-mono text-[11px] tabular-nums text-slate-400">
                {item.secondary}
              </span>
            </div>
          </button>
        );
      })}
    </div>
  );
}
