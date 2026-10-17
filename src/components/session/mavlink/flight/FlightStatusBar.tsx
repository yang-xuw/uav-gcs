import { BatteryMedium, ChevronRight, Navigation, Satellite, type LucideIcon } from 'lucide-react';
import type { MavlinkFlightState } from '../useMavlinkSelectors';
import { gpsFixLabel } from './format';

export type FlightDetailId = 'battery' | 'gps' | 'mode' | 'position';

interface Props {
  flight: MavlinkFlightState;
  isLive: boolean;
  selectedDetail: FlightDetailId | null;
  onSelectDetail: (detail: FlightDetailId | null, anchor: HTMLButtonElement) => void;
}

interface StatusItem {
  id: FlightDetailId;
  icon: LucideIcon;
  label: string;
  primary: string;
  secondary: string;
  tone: string;
}

export default function FlightStatusBar({ flight, isLive, selectedDetail, onSelectDetail }: Props) {
  const items: StatusItem[] = [
    {
      id: 'mode', icon: Navigation, label: 'Vehicle',
      primary: flight.armed === null ? isLive ? 'Waiting' : 'Unknown' : flight.armed ? 'Armed' : 'Disarmed',
      secondary: flight.flightMode ? `Mode ${flight.flightMode}` : 'No mode received',
      tone: flight.armed ? 'text-amber-400' : 'text-slate-200',
    },
    {
      id: 'gps', icon: Satellite, label: 'GPS',
      primary: gpsFixLabel(flight.gpsFixType),
      secondary: flight.gpsSatellites === null ? 'Satellites unavailable' : `${flight.gpsSatellites} satellites`,
      tone: flight.gpsFixType === null ? 'text-slate-500' : flight.gpsFixType >= 3 ? 'text-emerald-400' : 'text-amber-400',
    },
    {
      id: 'battery', icon: BatteryMedium, label: 'Battery',
      primary: flight.batteryPercent === null ? '—' : `${flight.batteryPercent}%`,
      secondary: [flight.batteryVoltage === null ? null : `${flight.batteryVoltage.toFixed(1)} V`,
      flight.batteryCurrent === null ? null : `${flight.batteryCurrent.toFixed(1)} A`].filter(Boolean).join(' · ') || 'Power data unavailable',
      tone: flight.batteryPercent !== null && flight.batteryPercent <= 20 ? 'text-red-400'
        : flight.batteryPercent !== null && flight.batteryPercent <= 35 ? 'text-amber-400' : 'text-slate-200',
    },
  ];

  return <div className="flight-overview-status">
    {items.map(({ id, icon: Icon, label, primary, secondary, tone }) => {
      const selected = selectedDetail === id;
      return <button key={id} type="button" aria-controls="flight-overview-detail" aria-expanded={selected}
        onClick={event => onSelectDetail(selected ? null : id, event.currentTarget)}
        className={`flight-status-card group flex min-w-0 items-center gap-3 rounded-lg border bg-slate-900 px-4 py-3 text-left transition-colors hover:bg-slate-800/60 focus-visible:outline focus-visible:outline-2 focus-visible:outline-emerald-500 ${selected ? 'border-emerald-600' : 'border-slate-800 hover:border-slate-600'}`}>
        <span className="flight-status-icon flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-slate-800 text-slate-400"><Icon size={18} strokeWidth={1.6} /></span>
        <span className="min-w-0 flex-1">
          <span className="flex items-center justify-between gap-2 text-xs text-slate-400">
            {label}<ChevronRight size={12} className="shrink-0 text-slate-600 group-hover:text-slate-300" />
          </span>
          <span className={`mt-0.5 block truncate text-lg font-semibold tabular-nums leading-snug ${tone}`}>{primary}</span>
          <span className="mt-0.5 block truncate text-2xs tabular-nums text-slate-500" title={secondary}>{secondary}</span>
        </span>
      </button>;
    })}
  </div>;
}
