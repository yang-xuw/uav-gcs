import { open } from '@tauri-apps/plugin-dialog';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { SpatialActuationConfig } from '../../../../models/spatialActuation';
import type { VehicleAddress } from '../../../../models/mavlink/vehicle';
import { parameterSourceKey } from '../../../../models/parameters';
import { DEFAULT_VEHICLE_MODEL_ID, defaultVehicleModels, findDefaultVehicleModel, resolveDefaultVehicleModel } from '../../../../models/vehicleModels/registry';
import { captureDeviceGeometry, geometryFileSnapshot } from '../../../../services/mavlink/actuationGeometry';
import { readParameterProfileFile } from '../../../../services/SessionBridge';
import { useSessionStore } from '../../../../store/useSessionStore';
import { useVehicleTargets } from '../../mavlink/useVehicleTargets';
import { Choice } from '../ReferenceControls';

export default function GeometrySettings({ sessionId, config, source, onChange }: {
  sessionId: string; config: SpatialActuationConfig; source: VehicleAddress | null;
  onChange: (next: SpatialActuationConfig) => void;
}) {
  const targets = useVehicleTargets(sessionId).filter(target => target.family === 'hammer');
  const [choice, setChoice] = useState('');
  const selected = targets.find(target => target.key === choice)
    ?? targets.find(target => source && target.key === parameterSourceKey(source))
    ?? (targets.length === 1 ? targets[0] : undefined);
  const live = useSessionStore(state => state.sessionStatusById[sessionId] === 'connected' && state.sessionsById[sessionId]?.transport.kind !== 'file');
  const generation = useSessionStore(state => state.sessionGenerationById[sessionId] ?? 0);
  const [error, setError] = useState('');
  const [working, setWorking] = useState(false);
  const defaultId = config.defaultModelId ?? DEFAULT_VEHICLE_MODEL_ID;
  const unavailable = !findDefaultVehicleModel(defaultId);
  const modelChoices: [string, string][] = defaultVehicleModels.map(model => [`default:${model.id}`, model.name]);
  if (unavailable) modelChoices.push([`default:${defaultId}`, `${defaultId} (unavailable)`]);
  if (config.geometry) modelChoices.push(['actuator', config.geometry.label]);
  const valid = useRef(true);
  const latest = useRef({ config, onChange });
  useLayoutEffect(() => { latest.current = { config, onChange }; });
  useEffect(() => { valid.current = true; return () => { valid.current = false; }; }, []);
  const useDevice = () => {
    if (!selected) return;
    try {
      if (source && selected.key !== parameterSourceKey(source)) throw new Error('Select the device that provides the target messages.');
      const geometry = captureDeviceGeometry(sessionId, generation, selected);
      onChange({ ...config, geometry, model: 'actuator' }); setError('');
    } catch (error) { setError(error instanceof Error ? error.message : String(error)); }
  };
  const load = async () => {
    setWorking(true); setError('');
    try {
      const path = await open({ title: 'Load actuator model from parameters', filters: [{ name: 'Parameter files', extensions: ['json'] }], multiple: false });
      if (typeof path !== 'string' || !valid.current) return;
      const content = await readParameterProfileFile(path);
      if (!valid.current || (useSessionStore.getState().sessionGenerationById[sessionId] ?? 0) !== generation) return;
      latest.current.onChange({ ...latest.current.config, geometry: geometryFileSnapshot(content, path.split(/[\\/]/).pop() ?? path), model: 'actuator' });
    } catch (error) { if (valid.current) setError(error instanceof Error ? error.message : String(error)); }
    finally { if (valid.current) setWorking(false); }
  };
  return <section className="space-y-2 border-t border-slate-800 pt-2">
    <h4 className="font-medium text-slate-100">Vehicle model</h4>
    <Choice label="Model" value={config.model === 'actuator' && config.geometry ? 'actuator' : `default:${defaultId}`}
      choices={modelChoices}
      onChange={model => onChange(model === 'actuator' ? { ...config, model: 'actuator' }
        : { ...config, model: 'generic', defaultModelId: model.slice('default:'.length) })} />
    {unavailable && config.model === 'generic' && <p role="status" className="text-2xs text-amber-400">Model unavailable. Showing {resolveDefaultVehicleModel().name}.</p>}
    {live && targets.length > 1 && <Choice label="Model device" value={selected?.key ?? ''}
      choices={[["", "Select device…"], ...targets.map(target => [target.key, target.label] as [string, string])]}
      onChange={setChoice} />}
    <div className="flex flex-wrap gap-2">
      {live && <button type="button" disabled={!selected || working} onClick={useDevice}
        className="rounded border border-slate-700 px-2 py-1 text-emerald-400 disabled:opacity-40">Use device model</button>}
      <button type="button" disabled={working} title="Load geometry from a saved parameter file; Save all includes the default geometry values." onClick={() => void load()}
        className="rounded border border-slate-700 px-2 py-1 text-slate-300 disabled:opacity-40">Load model…</button>
    </div>
    {config.geometry && config.model === 'actuator' && <p className="text-2xs text-slate-500">Model snapshot · {config.geometry.geometry.motors.length} motors · {config.geometry.geometry.servoCount} servos</p>}
    {error && <p role="alert" className="text-2xs text-amber-400">{error}</p>}
  </section>;
}
