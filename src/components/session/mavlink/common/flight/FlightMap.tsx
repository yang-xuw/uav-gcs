import 'leaflet/dist/leaflet.css';
import { Crosshair, Map, MapPin, MapPinOff } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import {
  CircleMarker,
  MapContainer,
  TileLayer,
  useMap,
  useMapEvents,
} from 'react-leaflet';
import { FALLBACK_LAT, FALLBACK_LON } from '../useMavlinkSelectors';
import LastKnownTag from './LastKnownTag';

interface Props {
  position: [number, number] | null;
  positionSelected?: boolean;
  onInspectPosition?: (anchor: HTMLButtonElement) => void;
  /** The link is offline; the marker shows the last received position. */
  stale?: boolean;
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
    let frame = 0;
    const observer = new ResizeObserver(() => {
      window.cancelAnimationFrame(frame);
      frame = window.requestAnimationFrame(() => map.invalidateSize({ animate: false }));
    });
    observer.observe(map.getContainer());
    return () => {
      window.cancelAnimationFrame(frame);
      observer.disconnect();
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

function MapInteraction({ onManualMove }: { onManualMove: () => void; }) {
  useMapEvents({
    dragstart: onManualMove,
  });
  return null;
}

export default function FlightMap({
  position,
  positionSelected = false,
  onInspectPosition,
  stale = false,
}: Props) {
  const [following, setFollowing] = useState(true);
  const [recenterRequest, setRecenterRequest] = useState(0);
  const hasPosition = position !== null;

  const recenter = () => {
    setFollowing(true);
    setRecenterRequest((value) => value + 1);
  };

  return (
    <section data-stale={stale && hasPosition} className="flight-map flex min-h-0 min-w-0 flex-col overflow-hidden rounded-lg border border-slate-800 bg-slate-900">
      <header className="flex h-11 shrink-0 items-center justify-between gap-3 border-b border-slate-800 px-4">
        <h3 className="inline-flex items-center gap-2 text-xs font-medium text-slate-300"><Map size={15} className="text-slate-500" /><span>Map{stale && hasPosition && <LastKnownTag />}</span></h3>
        <button type="button" disabled={!hasPosition} onClick={recenter} aria-pressed={following}
          className={`inline-flex h-7 items-center gap-1.5 rounded px-2 text-xs transition-colors hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-40 ${following ? 'text-emerald-400' : 'text-slate-400'}`}
          title="Center the map on the vehicle"><Crosshair size={13} />{following ? 'Following' : 'Recenter'}</button>
      </header>
      <div className="relative min-h-0 flex-1">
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
                color: 'rgb(var(--color-slate-100))',
                fillColor: 'rgb(var(--color-cyan-400))',
                fillOpacity: 1,
                opacity: 1,
                radius: 8,
                weight: 3,
              }}
            />
          )}
        </MapContainer>

        <div className="absolute bottom-3 left-3 right-3 z-[500] flex justify-start">
          <button
            type="button"
            disabled={!hasPosition || !onInspectPosition}
            onClick={event => onInspectPosition?.(event.currentTarget)}
            aria-label="Position details"
            aria-controls="flight-overview-detail"
            aria-expanded={positionSelected}
            className={`inline-flex min-w-0 items-center gap-2 rounded-md border bg-slate-950/90 px-2.5 py-1.5 text-left shadow-sm transition-colors disabled:cursor-default ${positionSelected
              ? 'border-emerald-700/80'
              : 'border-slate-700/80 hover:border-slate-600'
              }`}
            title={hasPosition ? 'Inspect position telemetry' : 'Position unavailable'}
          >
            <MapPin size={12} className="shrink-0 text-slate-500" />
            <span className="truncate font-mono text-2xs tabular-nums text-slate-300">
              {position
                ? `${position[0].toFixed(6)}, ${position[1].toFixed(6)}`
                : 'Coordinates unavailable'}
            </span>
          </button>
        </div>

        {!hasPosition && (
          <div className="pointer-events-none absolute inset-0 z-[400] flex items-center justify-center bg-slate-950/30">
            <div className="rounded-lg border border-slate-700/80 bg-slate-950/90 px-5 py-4 text-center shadow-xl shadow-black/30 backdrop-blur-sm">
              <MapPinOff size={20} className="mx-auto mb-2 text-slate-500" />
              <div className="text-[14px] font-medium text-slate-200">Waiting for vehicle position</div>
              <div className="mt-1 text-xs text-slate-500">
                The map will follow the first valid GPS update.
              </div>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
