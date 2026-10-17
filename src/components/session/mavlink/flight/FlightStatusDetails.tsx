import { X } from 'lucide-react';
import type { MavlinkFlightState } from '../useMavlinkSelectors';
import type { FlightDetailId } from './FlightStatusBar';
import { gpsFixLabel, headingLabel } from './format';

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

function detailContent(
  detail: FlightDetailId,
  flight: MavlinkFlightState,
  isLive: boolean,
): { title: string; description: string; values: DetailValue[]; } {
  switch (detail) {
    case 'battery':
      return {
        title: 'Battery detail',
        description: 'Power and remaining charge',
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
        description: 'Flight mode and connection status',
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
        description: 'Latest vehicle location',
        values: [
          { label: 'Latitude', value: coordinate(flight.lat, 'N', 'S') },
          { label: 'Longitude', value: coordinate(flight.lon, 'E', 'W') },
          { label: 'Heading', value: headingLabel(flight.heading) },
          { label: 'GPS fix', value: gpsFixLabel(flight.gpsFixType) },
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
      className="text-xs"
    >
      <div className="flex items-start justify-between gap-3 border-b border-slate-800 px-4 py-3">
        <div className="min-w-0">
          <h3 className="text-[14px] font-semibold text-slate-100">{content.title}</h3>
          <p className="mt-1 text-xs text-slate-500">{content.description}</p>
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
      <div className="grid grid-cols-2 gap-x-4 gap-y-3 p-4">
        {content.values.map((item) => (
          <div key={item.label} className="min-w-0">
            <div className="text-2xs text-slate-500">
              {item.label}
            </div>
            <div className="mt-1 break-words font-mono text-sm tabular-nums text-slate-200">
              {item.value}
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}
