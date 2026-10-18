import { Trash2 } from 'lucide-react';
import type { PlotDimension, PlotFieldOption, PlotMessageOption } from '../../../models/plot';
import type { AttitudeReference, SpatialPlotConfig } from '../../../models/spatialPlot';
import { useAppPreferencesStore } from '../../../store/useAppPreferencesStore';
import PlotDimensionControl from '../plot/PlotDimensionControl';
import { inferAttitude, inferPosition } from './config';

const selectClass = 'h-7 min-w-0 w-full rounded-md border border-slate-700 bg-slate-950 px-1.5 text-xs text-slate-200 outline-none focus:border-emerald-500';

function Choice({ label, value, choices, onChange }: {
  label: string; value: string; choices: readonly (readonly [string, string])[]; onChange: (value: string) => void;
}) {
  return <label className="grid grid-cols-[4.5rem_minmax(0,1fr)] items-center gap-2">
    <span>{label}</span><select aria-label={label} className={selectClass} value={value} onChange={event => onChange(event.target.value)}>
      {choices.map(([key, name]) => <option key={key} value={key}>{name}</option>)}
    </select>
  </label>;
}

function Fields({ fields, bindings, onChange }: {
  fields: PlotFieldOption[]; bindings: [string, string, string][]; onChange: (key: string, value: string) => void;
}) {
  return <div className="grid grid-cols-2 gap-x-2 gap-y-1.5">
    {bindings.map(([key, label, value]) => <label key={key} className="flex min-w-0 items-center gap-1.5">
      <span className="w-7 shrink-0 text-slate-400">{label}</span>
      <select aria-label={`${label} field`} className={selectClass} value={value} onChange={event => onChange(key, event.target.value)}>
        <option value="">Select field…</option>
        {value && !fields.some(field => field.channelKey === value) && <option value={value}>Unavailable: {value}</option>}
        {fields.map(field => <option key={field.channelKey} value={field.channelKey}>{field.displayName}{field.unit ? ` (${field.unit})` : ''}</option>)}
      </select>
    </label>)}
  </div>;
}

const worldFrames = [['ned', 'NED · North / East / Down'], ['enu', 'XYZ / ENU · Z up']] as const;

export default function Plot3DSettings({ config, messages, onChange, onDimensionChange, onRemove }: {
  config: SpatialPlotConfig; messages: PlotMessageOption[]; onChange: (next: SpatialPlotConfig) => void;
  onDimensionChange: (dimension: PlotDimension) => void; onRemove: () => void;
}) {
  const defaultWorldFrame = useAppPreferencesStore(state => state.preferences.plot3DWorldFrame);
  const defaultBodyFrame = useAppPreferencesStore(state => state.preferences.plot3DBodyFrame);
  const defaultRotationDirection = useAppPreferencesStore(state => state.preferences.plot3DRotationDirection);
  const { position, attitude } = config;
  const positionMessage = messages.find(message => message.messageName === position?.messageName);
  const attitudeMessage = messages.find(message => message.messageName === attitude?.messageName);
  const messageChoices = (selected?: string): [string, string][] => [['', 'None'],
    ...(selected && !messages.some(message => message.messageName === selected) ? [[selected, `Unavailable: ${selected}`] as [string, string]] : []),
    ...messages.map(message => [message.messageName, message.displayName] as [string, string])];
  const updateAttitude = (next: AttitudeReference) => onChange({ ...config, attitude: next });
  const changeKind = (kind: string) => {
    if (!attitude || !attitudeMessage || (kind !== 'euler' && kind !== 'quaternion')) return;
    updateAttitude({ ...inferAttitude(attitudeMessage, kind), frame: attitude.frame, bodyFrame: attitude.bodyFrame, direction: attitude.direction });
  };
  return <div className="space-y-2.5 p-3 text-xs text-slate-300">
    <div className="font-semibold text-slate-100">Chart settings</div>
    <PlotDimensionControl value="3d" onChange={onDimensionChange} />
    <section className="space-y-2 border-t border-slate-800 pt-2">
      <h4 className="font-medium text-slate-100">Position reference</h4>
      <Choice label="Position" value={position?.messageName ?? ''} choices={messageChoices(position?.messageName)} onChange={name => {
        const message = messages.find(item => item.messageName === name);
        const next = message ? { ...inferPosition(message), frame: position?.frame ?? defaultWorldFrame } : null;
        onChange({ ...config, position: next, camera: null, timeSeconds: null });
      }} />
      {position && <>
        <Fields fields={positionMessage?.fields ?? []} bindings={[
          ['x', 'X', position.x], ['y', 'Y', position.y], ['z', 'Z', position.z],
        ]} onChange={(key, value) => onChange({ ...config, position: { ...position, [key]: value }, camera: null, timeSeconds: null })} />
        <Choice label="Position axes" value={position.frame} choices={worldFrames}
          onChange={frame => onChange({ ...config, position: { ...position, frame: frame as 'ned' | 'enu' }, camera: null })} />
        <Choice label="Length unit" value={position.unit} choices={[["m", "Metres (m)"], ["cm", "Centimetres (cm)"], ["mm", "Millimetres (mm)"]]}
          onChange={unit => onChange({ ...config, position: { ...position, unit: unit as 'm' | 'cm' | 'mm' }, camera: null })} />
      </>}
    </section>
    <section className="space-y-2 border-t border-slate-800 pt-2">
      <h4 className="font-medium text-slate-100">Attitude reference</h4>
      <Choice label="Attitude" value={attitude?.messageName ?? ''} choices={messageChoices(attitude?.messageName)} onChange={name => {
        const message = messages.find(item => item.messageName === name);
        const next = message ? {
          ...inferAttitude(message),
          frame: attitude?.frame ?? defaultWorldFrame,
          bodyFrame: attitude?.bodyFrame ?? defaultBodyFrame,
          direction: attitude?.direction ?? defaultRotationDirection,
        } : null;
        onChange({ ...config, attitude: next, timeSeconds: null });
      }} />
      {attitude && <>
        <Choice label="Format" value={attitude.kind} choices={[["euler", "Euler · Roll / Pitch / Yaw"], ["quaternion", "Quaternion · W / X / Y / Z"]]} onChange={changeKind} />
        <Fields fields={attitudeMessage?.fields ?? []} bindings={attitude.kind === 'euler'
          ? [['roll', 'Roll', attitude.roll], ['pitch', 'Pitch', attitude.pitch], ['yaw', 'Yaw', attitude.yaw]]
          : [['w', 'Qw', attitude.w], ['x', 'Qx', attitude.x], ['y', 'Qy', attitude.y], ['z', 'Qz', attitude.z]]}
          onChange={(key, value) => updateAttitude({ ...attitude, [key]: value })} />
        {attitude.kind === 'euler' && <Choice label="Angle unit" value={attitude.unit} choices={[["rad", "Radians"], ["deg", "Degrees"]]}
          onChange={unit => updateAttitude({ ...attitude, unit: unit as 'rad' | 'deg' })} />}
        <Choice label="World axes" value={attitude.frame} choices={worldFrames}
          onChange={frame => updateAttitude({ ...attitude, frame: frame as 'ned' | 'enu' })} />
        <Choice label="Body axes" value={attitude.bodyFrame} choices={[["frd", "FRD · Forward / Right / Down"], ["flu", "FLU · Forward / Left / Up"]]}
          onChange={bodyFrame => updateAttitude({ ...attitude, bodyFrame: bodyFrame as 'frd' | 'flu' })} />
        <Choice label="Rotation" value={attitude.direction} choices={[["body-to-world", "Body → World"], ["world-to-body", "World → Body"]]}
          onChange={direction => updateAttitude({ ...attitude, direction: direction as 'body-to-world' | 'world-to-body' })} />
        <p className="text-2xs leading-relaxed text-slate-500">Euler order: ZYX. Quaternions: Hamilton, WXYZ. PX4 convention: NED, FRD, Body → World.</p>
      </>}
    </section>
    <div className="border-t border-slate-800 pt-1.5">
      <button type="button" onClick={onRemove} className="flex h-7 w-full items-center gap-2 rounded-md px-2 text-red-400 hover:bg-red-950/40">
        <Trash2 size={14} />Remove chart
      </button>
    </div>
  </div>;
}
