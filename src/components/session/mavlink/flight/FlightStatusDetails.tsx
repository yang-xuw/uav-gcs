import { X } from 'lucide-react';
import type { MavlinkFlightState } from '../useMavlinkSelectors';
import type { FlightDetailId } from './FlightStatusBar';

interface Props {
  detail: FlightDetailId;
  flight: MavlinkFlightState;
  isLive: boolean;
  onClose: () => void;
}

interface DetailValue {
  label: string;
  value: string;
}

function valueWithUnit(value: number | null, unit: string, digits = 1): string {
  return value === null ? '—' : `${value.toFixed(digits)} ${unit}`;
}

function coordinate(value: number | null, positive: string, negative: string): string {
  if (value === null) return '—';
  return `${Math.abs(value).toFixed(7)}° ${value >= 0 ? positive : negative}`;
}

function gpsFixLabel(fixType: number | null): string {
  const labels: Record<number, string> = {
    0: 'No GPS',
    1: 'No fix',
    2: '2D fix',
    3: '3D fix',
    4: 'DGPS',
    5: 'RTK float',
    6: 'RTK fixed',
    7: 'Static',
    8: 'PPP',
  };
  return fixType === null ? '—' : labels[fixType] ?? `Fix type ${fixType}`;
}

function detailContent(
  detail: FlightDetailId,
  flight: MavlinkFlightState,
  isLive: boolean,
): { title: string; description: string; values: DetailValue[] } {
  switch (detail) {
    case 'battery':
      return {
        title: 'Battery detail',
        description: 'Latest SYS_STATUS power telemetry',
        values: [
          { label: 'Remaining', value: valueWithUnit(flight.batteryPercent, '%', 0) },
          { label: 'Voltage', value: valueWithUnit(flight.batteryVoltage, 'V') },
          { label: 'Current', value: valueWithUnit(flight.batteryCurrent, 'A') },
          {
            label: 'Assessment',
            value: flight.batteryPercent === null
              ? 'Unavailable'
              : flight.batteryPercent <= 20 ? 'Critical' : flight.batteryPercent <= 35 ? 'Low' : 'Nominal',
          },
        ],
      };
    case 'gps':
      return {
        title: 'GPS detail',
        description: 'Fix quality and current global coordinates',
        values: [
          { label: 'Fix', value: gpsFixLabel(flight.gpsFixType) },
          { label: 'Satellites', value: flight.gpsSatellites?.toString() ?? '—' },
          { label: 'Latitude', value: coordinate(flight.lat, 'N', 'S') },
          { label: 'Longitude', value: coordinate(flight.lon, 'E', 'W') },
        ],
      };
    case 'mode':
      return {
        title: 'Vehicle state',
        description: 'Heartbeat-derived mode and availability',
        values: [
          { label: 'Flight mode', value: flight.flightMode ?? '—' },
          {
            label: 'Arming state',
            value: flight.armed === null ? 'Unavailable' : flight.armed ? 'Armed' : 'Disarmed',
          },
          { label: 'Session link', value: isLive ? 'Live' : 'Offline' },
          {
            label: 'Last heartbeat',
            value: flight.heartbeatLastSeenMs === null
              ? 'Not observed'
              : new Date(flight.heartbeatLastSeenMs).toLocaleTimeString(),
          },
        ],
      };
    case 'position':
      return {
        title: 'Horizontal position',
        description: 'Latest GLOBAL_POSITION_INT location',
        values: [
          { label: 'Latitude', value: coordinate(flight.lat, 'N', 'S') },
          { label: 'Longitude', value: coordinate(flight.lon, 'E', 'W') },
          { label: 'Heading', value: valueWithUnit(flight.heading, '°', 0) },
          { label: 'GPS fix', value: gpsFixLabel(flight.gpsFixType) },
        ],
      };
    case 'altitude':
      return {
        title: 'Altitude detail',
        description: 'MSL, terrain, and home-reference heights remain distinct',
        values: [
          { label: 'Absolute (MSL)', value: valueWithUnit(flight.absoluteAltitude, 'm') },
          { label: 'Above ground (AGL)', value: valueWithUnit(flight.aboveGroundAltitude, 'm') },
          { label: 'Relative to home', value: valueWithUnit(flight.relativeAltitude, 'm') },
          { label: 'Vertical speed', value: valueWithUnit(flight.climbRate, 'm/s') },
        ],
      };
    case 'speed':
      return {
        title: 'Speed detail',
        description: 'Latest VFR_HUD movement telemetry',
        values: [
          { label: 'Ground speed', value: valueWithUnit(flight.groundSpeed, 'm/s') },
          { label: 'Airspeed', value: valueWithUnit(flight.airSpeed, 'm/s') },
          { label: 'Vertical speed', value: valueWithUnit(flight.climbRate, 'm/s') },
          { label: 'Throttle', value: valueWithUnit(flight.throttlePercent, '%', 0) },
        ],
      };
  }
}

export default function FlightStatusDetails({ detail, flight, isLive, onClose }: Props) {
  const content = detailContent(detail, flight, isLive);

  return (
    <section
      id="flight-overview-detail"
      role="dialog"
      aria-label={content.title}
      className="absolute left-3 top-[calc(100%+0.5rem)] z-[700] w-[min(32rem,calc(100%-1.5rem))] overflow-hidden rounded-lg border border-slate-700 bg-slate-950/95 shadow-2xl shadow-black/45 backdrop-blur-md"
    >
      <div className="flex items-start justify-between gap-3 border-b border-slate-800 px-4 py-3">
        <div className="min-w-0">
          <h3 className="text-[14px] font-semibold text-slate-100">{content.title}</h3>
          <p className="mt-1 text-[11px] text-slate-500">{content.description}</p>
        </div>
        <button
          type="button"
          onClick={onClose}
          title="Close telemetry detail"
          aria-label="Close telemetry detail"
          className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-slate-500 transition-colors hover:bg-slate-800 hover:text-slate-200 focus-visible:outline focus-visible:outline-1 focus-visible:outline-emerald-400"
        >
          <X size={14} />
        </button>
      </div>
      <div className="grid grid-cols-4 divide-x divide-slate-800 max-[640px]:grid-cols-2 max-[640px]:divide-y">
        {content.values.map((item) => (
          <div key={item.label} className="min-w-0 px-4 py-3.5">
            <div className="text-[10px] font-semibold uppercase tracking-[0.08em] text-slate-500">
              {item.label}
            </div>
            <div className="mt-1.5 truncate font-mono text-[14px] font-medium tabular-nums text-slate-200" title={item.value}>
              {item.value}
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}
