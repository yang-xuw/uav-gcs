import { useEffect, useRef, useState } from 'react';
import { Crosshair, MapPinOff } from 'lucide-react';
import {
  CircleMarker,
  MapContainer,
  TileLayer,
  useMap,
  useMapEvents,
} from 'react-leaflet';
import { FALLBACK_LAT, FALLBACK_LON } from '../useMavlinkSelectors';

interface Props {
  position: [number, number] | null;
  isLive: boolean;
  positionSelected?: boolean;
  onInspectPosition?: () => void;
}

interface SyncMapViewProps {
  position: [number, number] | null;
  following: boolean;
  recenterRequest: number;
}

function SyncMapView({ position, following, recenterRequest }: SyncMapViewProps) {
  const map = useMap();
  const hadPosition = useRef(false);
  const latitude = position?.[0] ?? null;
  const longitude = position?.[1] ?? null;

  useEffect(() => {
    const timer = window.setTimeout(() => map.invalidateSize(), 100);
    const handleResize = () => map.invalidateSize();
    window.addEventListener('resize', handleResize);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('resize', handleResize);
    };
  }, [map]);

  useEffect(() => {
    if (!following || latitude === null || longitude === null) return;
    const zoom = hadPosition.current ? map.getZoom() : 15;
    map.setView([latitude, longitude], zoom, { animate: false });
    hadPosition.current = true;
  }, [following, latitude, longitude, map, recenterRequest]);

  return null;
}

function MapInteraction({ onManualMove }: { onManualMove: () => void }) {
  useMapEvents({
    dragstart: onManualMove,
  });
  return null;
}

export default function FlightMap({
  position,
  isLive,
  positionSelected = false,
  onInspectPosition,
}: Props) {
  const [following, setFollowing] = useState(true);
  const [recenterRequest, setRecenterRequest] = useState(0);
  const hasPosition = position !== null;

  const recenter = () => {
    setFollowing(true);
    setRecenterRequest((value) => value + 1);
  };

  return (
    <section className="flight-map relative min-h-0 overflow-hidden bg-slate-900 max-[920px]:h-[440px] max-[920px]:min-h-[440px]">
      <MapContainer
        center={position ?? [FALLBACK_LAT, FALLBACK_LON]}
        zoom={hasPosition ? 15 : 4}
        className="absolute inset-0 h-full w-full"
        style={{ zIndex: 0 }}
        zoomControl={false}
      >
        <SyncMapView
          position={position}
          following={following}
          recenterRequest={recenterRequest}
        />
        <MapInteraction onManualMove={() => setFollowing(false)} />
        <TileLayer
          url="http://webrd01.is.autonavi.com/appmaptile?lang=zh_cn&size=1&scale=1&style=8&x={x}&y={y}&z={z}"
          attribution="&copy; Gaode"
        />
        {position && (
          <CircleMarker
            center={position}
            pathOptions={{
              color: '#e2e8f0',
              fillColor: '#22d3ee',
              fillOpacity: 1,
              opacity: 1,
              radius: 8,
              weight: 3,
            }}
          />
        )}
      </MapContainer>

      <div className="pointer-events-none absolute inset-x-0 top-0 z-[500] flex items-start justify-between gap-3 p-3">
        <button
          type="button"
          disabled={!hasPosition || !onInspectPosition}
          onClick={onInspectPosition}
          aria-controls="flight-overview-detail"
          aria-expanded={positionSelected}
          className={`pointer-events-auto rounded-md border bg-slate-950/85 px-3 py-2 text-left shadow-lg shadow-black/20 backdrop-blur-sm transition-colors disabled:cursor-default ${
            positionSelected
              ? 'border-emerald-700/80'
              : 'border-slate-700/80 hover:border-slate-600'
          }`}
          title={hasPosition ? 'Inspect position telemetry' : 'Position unavailable'}
        >
          <div className="flex items-center gap-2 text-[10px] font-semibold tracking-[0.1em] text-slate-400">
            <span className={`h-1.5 w-1.5 rounded-full ${isLive ? 'bg-emerald-400' : 'bg-slate-600'}`} />
            VEHICLE POSITION
          </div>
          <div className="mt-1 font-mono text-[13px] tabular-nums text-slate-100">
            {position
              ? `${position[0].toFixed(6)}, ${position[1].toFixed(6)}`
              : 'Coordinates unavailable'}
          </div>
        </button>

        <button
          type="button"
          disabled={!hasPosition}
          onClick={recenter}
          className={`pointer-events-auto inline-flex h-9 items-center gap-1.5 rounded-md border px-3 text-[12px] shadow-lg shadow-black/20 backdrop-blur-sm transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
            following
              ? 'border-cyan-800/80 bg-cyan-950/85 text-cyan-300'
              : 'border-slate-700/80 bg-slate-950/85 text-slate-300 hover:border-slate-600 hover:text-slate-100'
          }`}
          title="Center the map on the latest vehicle position"
        >
          <Crosshair size={13} />
          {following ? 'Following' : 'Recenter'}
        </button>
      </div>

      {!hasPosition && (
        <div className="pointer-events-none absolute inset-0 z-[400] flex items-center justify-center bg-slate-950/30">
          <div className="rounded-lg border border-slate-700/80 bg-slate-950/90 px-5 py-4 text-center shadow-xl shadow-black/30 backdrop-blur-sm">
            <MapPinOff size={20} className="mx-auto mb-2 text-slate-500" />
            <div className="text-[14px] font-medium text-slate-200">Waiting for vehicle position</div>
            <div className="mt-1 text-[11px] text-slate-500">
              The map will follow the first valid GPS update.
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
