import { useEffect, useRef, useState } from 'react';
import { Maximize } from 'lucide-react';
import type { ActuatorConfiguration, ActuatorSelection } from '../../../../../models/mavlink/hammer/actuators';
import type { ActuatorLayout } from '../../../../../services/actuatorGeometry';
import { ActuatorScene } from './ActuatorScene';

export default function ActuatorCanvas({ config, layout, selection, motorValues, onSelect }: {
  config: ActuatorConfiguration; layout: ActuatorLayout; selection: ActuatorSelection | null;
  motorValues: Record<number, number>;
  onSelect: (owner: ActuatorSelection) => void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null), labels = useRef<HTMLDivElement>(null), scene = useRef<ActuatorScene | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    try { scene.current = new ActuatorScene(canvas.current!, labels.current!, { select: onSelect, error: setError }); }
    catch (error) {
      // Renderer initialization probes an external capability (WebGL).
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setError(String(error));
    }
    return () => { scene.current?.dispose(); scene.current = null; };
  }, [onSelect]);
  useEffect(() => { scene.current?.update(config, layout, selection, motorValues); }, [config, layout, selection, motorValues]);
  return <div className="relative min-h-60 min-w-0 flex-1" aria-label="Actuator geometry">
    <canvas ref={canvas} className="absolute inset-0 h-full w-full touch-none cursor-grab active:cursor-grabbing" aria-label="Three-dimensional actuator layout" />
    <div ref={labels} className="pointer-events-none absolute inset-0 overflow-hidden" />
    <div className="absolute right-4 top-3 flex items-center gap-2">
      <button type="button" aria-label="Fit actuator layout" title="Fit layout" className="rounded p-1.5 text-slate-500 hover:bg-slate-800" onClick={() => scene.current?.fit(true)}><Maximize size={13} /></button>
    </div>
    {error && <div role="status" className="absolute inset-0 flex items-center justify-center bg-slate-950/90 p-8 text-center text-xs text-amber-400">{error} Select an actuator from the editor to continue configuring it.</div>}
  </div>;
}
