import { useEffect, useState } from 'react';
import { Battery, FileClock, Power, ShieldAlert, Signal, SlidersHorizontal } from 'lucide-react';
import { MapContainer, TileLayer, Marker, useMap } from 'react-leaflet';
import { useSessionStore } from '../../../store/useSessionStore';
import { sendSessionProtocolCommand } from '../../../services/SessionBridge';
import { useMavlinkFlightState, FALLBACK_LAT, FALLBACK_LON } from './useMavlinkSelectors';
import type { MavlinkToolPanelTabId } from '../../../models/sessionWorkspace';

// ---------------------------------------------------------------------------
// Props
// ---------------------------------------------------------------------------

interface Props {
  sessionId: string;
  onOpenPanel?: (tab: MavlinkToolPanelTabId) => void;
}

// ---------------------------------------------------------------------------
// Map invalidator
// ---------------------------------------------------------------------------

function SyncMapView({ center }: { center: [number, number] }) {
  const map = useMap();
  const [latitude, longitude] = center;

  useEffect(() => {
    const timer = setTimeout(() => map.invalidateSize(), 100);
    const handleResize = () => map.invalidateSize();
    window.addEventListener('resize', handleResize);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('resize', handleResize);
    };
  }, [map]);

  useEffect(() => {
    map.setView([latitude, longitude], map.getZoom(), { animate: false });
  }, [latitude, longitude, map]);

  return null;
}

// ---------------------------------------------------------------------------
// HUD
// ---------------------------------------------------------------------------

const PITCH_PX_PER_DEGREE = 2;

function FlightHud({ roll, pitch, alt }: { roll: number; pitch: number; alt: number }) {
  return (
    <div className="bg-slate-800 p-3 rounded-lg border border-slate-700 flex flex-col items-center">
      <h3 className="text-slate-400 font-semibold mb-3 w-full text-left text-xs tracking-wider">
        ATTITUDE HUD
      </h3>

      <div className="relative w-full aspect-square max-w-[180px] rounded-full border-4 border-slate-600 overflow-hidden bg-sky-400 mx-auto">
        <div
          className="absolute inset-0 w-full h-full origin-center transition-transform duration-75"
          style={{ transform: `rotate(${roll}deg)` }}
        >
          <div
            className="absolute top-1/2 left-[-50%] w-[200%] h-[200%] bg-amber-700 transition-transform duration-75"
            style={{ transform: `translateY(${pitch * PITCH_PX_PER_DEGREE}px)` }}
          >
            <div className="absolute top-0 w-full h-1 bg-white" />
          </div>
        </div>
        <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
          <div className="w-10 h-0.5 bg-yellow-400 rounded" />
          <div className="w-0.5 h-2 bg-yellow-400 absolute rounded top-1/2 -mt-1" />
        </div>
      </div>

      <div className="flex justify-between w-full mt-3 px-2 bg-slate-900 py-1.5 rounded font-mono text-cyan-400 text-xs">
        <div className="text-center">
          <div className="text-[9px] text-slate-500">PITCH</div>
          <div>{pitch.toFixed(1)}°</div>
        </div>
        <div className="text-center">
          <div className="text-[9px] text-slate-500">ROLL</div>
          <div>{roll.toFixed(1)}°</div>
        </div>
        <div className="text-center">
          <div className="text-[9px] text-slate-500">ALT</div>
          <div>{alt.toFixed(1)}m</div>
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Panel
// ---------------------------------------------------------------------------

export default function MavlinkFlightPanel({ sessionId, onOpenPanel }: Props) {
  const status = useSessionStore((s) => s.sessionStatusById[sessionId] ?? 'idle');
  const setSessionWorkspaceError = useSessionStore((s) => s.setSessionWorkspaceError);
  const flight = useMavlinkFlightState(sessionId);
  const [pendingCommandId, setPendingCommandId] = useState<string | null>(null);

  const isLive = status === 'connected' || status === 'ready';
  const center: [number, number] = [
    flight.lat ?? FALLBACK_LAT,
    flight.lon ?? FALLBACK_LON,
  ];

  useEffect(() => {
    if (!pendingCommandId) return undefined;
    const timeoutId = window.setTimeout(() => setPendingCommandId(null), 4000);
    return () => window.clearTimeout(timeoutId);
  }, [pendingCommandId]);

  const handleCommand = async (commandId: string) => {
    setPendingCommandId(null);
    setSessionWorkspaceError(sessionId, null);
    try {
      await sendSessionProtocolCommand({ sessionId, commandId });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setSessionWorkspaceError(sessionId, `Protocol command failed: ${msg}`);
    }
  };

  const requestCommand = (commandId: string) => {
    if (pendingCommandId === commandId) {
      void handleCommand(commandId);
      return;
    }
    setPendingCommandId(commandId);
  };

  const armCommandId = flight.armed ? 'mavlink.disarm' : 'mavlink.arm';
  const armCommandLabel = flight.armed ? 'DISARM' : 'ARM';

  return (
    <div className="h-full overflow-y-auto [&::-webkit-scrollbar]:hidden">
      <div className="grid grid-cols-2 gap-3 p-3">
        {/* Left column: HUD + Commands */}
        <div className="flex flex-col gap-3">
          <FlightHud roll={flight.roll} pitch={flight.pitch} alt={flight.alt} />

          {/* Commands */}
          <div className="bg-slate-800 p-3 rounded-lg border border-slate-700">
            <h3 className="text-slate-400 font-semibold mb-3 text-xs tracking-wider">COMMAND</h3>
            <div className="flex flex-col gap-2">
              <button
                onClick={() => requestCommand(armCommandId)}
                disabled={!isLive}
                className={`py-3 rounded flex items-center justify-center gap-2 transition-all font-bold tracking-widest text-sm ${
                  pendingCommandId === armCommandId
                    ? 'bg-amber-600 text-slate-950 hover:bg-amber-500'
                    : flight.armed
                    ? 'bg-red-600 hover:bg-red-500 text-slate-50 disabled:bg-slate-700 disabled:text-slate-500'
                    : 'bg-slate-700 hover:bg-slate-600 text-slate-300 disabled:bg-slate-700 disabled:text-slate-500'
                }`}
              >
                <Power size={16} />
                {pendingCommandId === armCommandId ? `CONFIRM ${armCommandLabel}` : armCommandLabel}
              </button>
              <button
                onClick={() => requestCommand('mavlink.rtl')}
                disabled={!isLive}
                className={`py-3 rounded flex items-center justify-center gap-2 font-bold text-sm transition-colors disabled:bg-slate-700 disabled:text-slate-500 ${
                  pendingCommandId === 'mavlink.rtl'
                    ? 'bg-amber-600 text-slate-950 hover:bg-amber-500'
                    : 'bg-slate-700 text-slate-300 hover:bg-slate-600'
                }`}
              >
                <ShieldAlert size={16} />
                {pendingCommandId === 'mavlink.rtl' ? 'CONFIRM RTL' : 'RTL'}
              </button>
            </div>
            {pendingCommandId && (
              <div className="mt-2 text-center text-[10px] text-amber-300">
                Click the highlighted command again within 4 seconds.
              </div>
            )}
            <div className="mt-3 pt-2 border-t border-slate-700">
              <div className="text-[9px] text-slate-500 mb-0.5">FLIGHT MODE</div>
              <div className="text-lg font-mono font-bold text-cyan-400">{flight.flightMode}</div>
            </div>
          </div>
        </div>

        {/* Right column: MAVLink tools + Map + Status */}
        <div className="flex flex-col gap-3">
          <div className="rounded-lg border border-slate-700 bg-slate-800 p-3">
            <h3 className="mb-3 text-xs font-semibold tracking-wider text-slate-400">
              MAVLINK TOOLS
            </h3>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => onOpenPanel?.('mavlink-params')}
                title="Open MAVLink Parameters panel"
                className="flex h-20 flex-col items-center justify-center gap-2 rounded border border-slate-700 bg-slate-900 text-slate-300 transition-colors hover:border-emerald-700 hover:bg-emerald-900/30 hover:text-emerald-300"
              >
                <SlidersHorizontal size={18} />
                <span className="text-[11px] font-semibold">Parameters</span>
              </button>
              <button
                type="button"
                onClick={() => onOpenPanel?.('mavlink-sdlogs')}
                title="Open MAVLink SD Logs panel"
                className="flex h-20 flex-col items-center justify-center gap-2 rounded border border-slate-700 bg-slate-900 text-slate-300 transition-colors hover:border-emerald-700 hover:bg-emerald-900/30 hover:text-emerald-300"
              >
                <FileClock size={18} />
                <span className="text-[11px] font-semibold">SD Logs</span>
              </button>
            </div>
          </div>

          {/* Map */}
          <div className="bg-slate-800 rounded-lg border border-slate-700 overflow-hidden" style={{ minHeight: 280 }}>
            <MapContainer
              center={center}
              zoom={15}
              style={{ height: 280, width: '100%', zIndex: 0 }}
              zoomControl={false}
            >
              <SyncMapView center={center} />
              <TileLayer
                url="http://webrd01.is.autonavi.com/appmaptile?lang=zh_cn&size=1&scale=1&style=8&x={x}&y={y}&z={z}"
                attribution="&copy; Gaode"
              />
              <Marker position={center} />
            </MapContainer>
          </div>

          {/* Status */}
          <div className="bg-slate-800 p-3 rounded-lg border border-slate-700">
            <h3 className="text-slate-400 font-semibold mb-3 text-xs tracking-wider">STATUS</h3>
            <div className="flex items-center gap-4 font-mono text-sm">
              <div className="flex items-center gap-1.5">
                <Signal className={flight.gpsSats > 0 ? 'text-green-400' : 'text-slate-600'} size={16} />
                <span className="text-slate-300">GPS {flight.gpsSats}</span>
              </div>
              <div className="flex items-center gap-1.5">
                <Battery className={flight.battery > 30 ? 'text-green-400' : 'text-red-500'} size={16} />
                <span className="text-slate-300">{flight.battery}%</span>
              </div>
              <div className="flex items-center gap-1.5">
                <span
                  className={`w-2 h-2 rounded-full ${flight.armed ? 'bg-red-500 animate-pulse' : 'bg-slate-600'}`}
                />
                <span className="text-slate-400 text-xs">{flight.armed ? 'ARMED' : 'DISARMED'}</span>
              </div>
            </div>
          </div>

          {/* Connection status */}
          <div className="bg-slate-800 p-2 rounded-lg border border-slate-700 text-xs text-slate-500 text-center">
            {isLive ? (
              <span className="text-emerald-500">Live</span>
            ) : (
              <span>Disconnected — controls disabled</span>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
