import { useEffect, useState, useSyncExternalStore } from 'react';
import type { SpatialActuationConfig } from '../../../../models/spatialActuation';
import { resolveDefaultVehicleModel } from '../../../../models/vehicleModels/registry';
import type { SpatialPlayback } from '../SpatialPlayback';
import { sampleActuation, type ActuationData } from './data';

export default function ActuationReadout({ config, data, playback, live, startedAt }: {
  config: SpatialActuationConfig; data: ActuationData | null; playback: SpatialPlayback; live: boolean; startedAt: number;
}) {
  const state = useSyncExternalStore(playback.subscribe, playback.getSnapshot);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!live || !state.followLive) return;
    const timer = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(timer);
  }, [live, state.followLive]);
  const time = state.timeSeconds ?? data?.range?.min ?? 0;
  const frame = sampleActuation(config, data, time, live && state.followLive ? Math.max(time, (now - startedAt) / 1000) : time);
  const vector = (values: number[] | null) => values ? values.map(value => value.toFixed(3)).join(', ') : 'Unavailable';
  const geometry = config.model === 'actuator' ? config.geometry?.geometry : null;
  const neutralJoints = config.servos?.enabled && geometry?.motors.some(motor =>
    motor.joints.some(joint => joint.servo > 0 && !Number.isFinite(frame.servos?.[joint.servo - 1])));
  return <div className="space-y-1.5 border-t border-slate-800 bg-slate-900/60 px-3 py-2 text-2xs text-slate-400" aria-label="Actuator targets">
    <div className="flex flex-wrap gap-x-5 gap-y-1 font-mono tabular-nums">
      {config.thrust?.enabled && <span className="text-emerald-400">Thrust cmd · FLU: {vector(frame.thrust)}</span>}
      {config.torque?.enabled && <span className="text-amber-400">Torque cmd · FLU: {vector(frame.torque)}</span>}
    </div>
    {config.motors?.enabled && <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
      <span>Motor targets{frame.motors?.unit === 'rpm' ? ' · RPM' : ''}</span>
      {frame.motors ? frame.motors.values.map((value, index) => <span key={index} className="font-mono tabular-nums text-cyan-400">
        M{index + 1} {frame.motors?.unit === 'rpm' ? `${value.toFixed(0)} rpm` : `${(value * 100).toFixed(1)}%`}
      </span>) : <span>Unavailable</span>}
      {frame.motors && frame.motors.values.length === 0 && <span>No active motors</span>}
    </div>}
    {config.servos?.enabled && <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
      <span>Servo targets</span>
      {frame.servos ? frame.servos.map((value, index) => <span key={index} className="font-mono tabular-nums text-violet-400">S{index + 1} {(value * 180 / Math.PI).toFixed(1)}°</span>) : <span>Unavailable</span>}
      {frame.servos && frame.servos.length === 0 && <span>No active servos</span>}
    </div>}
    {neutralJoints && <p className="text-amber-400">Missing servo targets · affected joints shown at neutral angles.</p>}
    {!geometry && (config.motors?.enabled || config.servos?.enabled) && <p className="text-slate-500">{resolveDefaultVehicleModel(config.defaultModelId).name} · actuator positions are not configured</p>}
    {geometry && frame.motors && frame.motors.values.length !== geometry.motors.length && <p className="text-amber-400">Motor count differs from the model snapshot.</p>}
  </div>;
}
