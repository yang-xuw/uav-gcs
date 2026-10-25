import type { PlotMessageOption } from '../../../../models/plot';
import type { MotorCommandReference, ServoCommandReference, SpatialActuationConfig, VectorCommandReference } from '../../../../models/spatialActuation';
import { parameterSourceKey } from '../../../../models/parameters';
import { useAppPreferencesStore } from '../../../../store/useAppPreferencesStore';
import { Choice, Fields } from '../ReferenceControls';
import { arrayFields, defaultActuationConfig, inferMotorCommand, inferServoCommand, inferVectorCommand } from './config';
import GeometrySettings from './GeometrySettings';

const emptyMessage: PlotMessageOption = { messageName: '', displayName: '', fields: [] };
const vectorNames = ['HAMMER_THRUST_TORQUE_SETPOINT'];
const messageName = (message: PlotMessageOption) => message.sourceMessageName ?? message.messageName;
const choices = (messages: PlotMessageOption[], selected?: string): [string, string][] => [
  ['', 'Select message…'],
  ...(selected && !messages.some(message => message.messageName === selected) ? [[selected, `Unavailable: ${selected}`] as [string, string]] : []),
  ...messages.map(message => [message.messageName, message.displayName] as [string, string]),
];
function uniqueMessage(messages: PlotMessageOption[], names: string[]) {
  const candidates = messages.filter(message => names.includes(messageName(message)));
  return candidates.length === 1 ? candidates[0] : emptyMessage;
}

function Scale({ label, value, onChange }: { label: string; value: number; onChange: (value: number) => void }) {
  return <label className="flex items-center justify-between gap-2 text-slate-400">
    <span>{label}</span><input type="number" min={.001} max={100} step="any" aria-label={label} value={value}
      onChange={event => { const value = Number(event.target.value); if (value >= .001 && value <= 100) onChange(value); }}
      className="h-7 w-20 rounded border border-slate-700 bg-slate-950 px-2 font-mono text-slate-200" />
  </label>;
}

function VectorLayer({ label, kind, reference, messages, onChange }: {
  label: string; kind: 'thrust' | 'torque'; reference: VectorCommandReference | null;
  messages: PlotMessageOption[]; onChange: (reference: VectorCommandReference) => void;
}) {
  const selected = messages.find(message => message.messageName === reference?.messageName);
  const defaultBodyFrame = useAppPreferencesStore(state => state.preferences.plot3DBodyFrame);
  const infer = (message: PlotMessageOption) => ({ ...inferVectorCommand(message, kind),
    bodyFrame: vectorNames.includes(messageName(message)) ? 'frd' as const : reference?.bodyFrame ?? defaultBodyFrame });
  return <div className="space-y-2">
    <label className="flex items-center gap-2"><input type="checkbox" className="accent-emerald-500" checked={reference?.enabled ?? false}
      onChange={event => onChange({ ...(reference ?? infer(uniqueMessage(messages, vectorNames))), enabled: event.target.checked })} />{label}</label>
    {reference?.enabled && <div className="space-y-2 pl-5">
      <Choice label={`${label} source`} value={reference.messageName} choices={choices(messages, reference.messageName)}
        onChange={name => onChange(infer(messages.find(message => message.messageName === name) ?? emptyMessage))} />
      <Fields prefix={label} fields={selected?.fields ?? []}
        bindings={['X', 'Y', 'Z'].map((axis, index) => [String(index), axis, reference.fields[index]])}
        onChange={(key, value) => onChange({ ...reference, fields: reference.fields.map((old, index) => index === Number(key) ? value : old) as [string, string, string] })} />
      <Choice label={`${label} axes`} value={reference.bodyFrame} choices={[["frd", "Body FRD"], ["flu", "Body FLU"]]}
        onChange={frame => onChange({ ...reference, bodyFrame: frame as 'frd' | 'flu' })} />
      <Scale label={`${label} scale`} value={reference.scale} onChange={scale => onChange({ ...reference, scale })} />
    </div>}
  </div>;
}

function ArrayFields({ label, reference, messages, onFields, onMessage }: {
  label: string; reference: MotorCommandReference | ServoCommandReference; messages: PlotMessageOption[];
  onFields: (fields: string[], count: string) => void; onMessage: (message: PlotMessageOption) => void;
}) {
  const selected = messages.find(message => message.messageName === reference.messageName);
  const arrays = selected ? arrayFields(selected) : [];
  const array = arrays.find(array => array.fields.join('|') === reference.fields.join('|'));
  return <>
    <Choice label={`${label} source`} value={reference.messageName} choices={choices(messages, reference.messageName)}
      onChange={name => onMessage(messages.find(message => message.messageName === name) ?? emptyMessage)} />
    <Choice label={`${label} array`} value={array?.name ?? ''} choices={[["", "Select array…"], ...arrays.map(array => [array.name, `${array.name} [${array.fields.length}]`] as [string, string])]}
      onChange={name => onFields(arrays.find(array => array.name === name)?.fields ?? [], reference.count)} />
    <Choice label={`${label} count`} value={reference.count}
      choices={[["", "All array entries"], ...(selected?.fields.map(field => [field.channelKey, field.displayName] as [string, string]) ?? [])]}
      onChange={count => onFields(reference.fields, count)} />
  </>;
}

export default function ActuationSettings({ sessionId, config, messages, onChange }: {
  sessionId: string; config: SpatialActuationConfig | undefined; messages: PlotMessageOption[];
  onChange: (config: SpatialActuationConfig) => void;
}) {
  const current = config ?? defaultActuationConfig();
  const sources = [current.thrust, current.torque, current.motors, current.servos]
    .filter(reference => reference?.enabled)
    .map(reference => messages.find(message => message.messageName === reference?.messageName)?.mavlinkSource)
    .filter(source => source !== undefined);
  const source = sources.length && sources.every(source => parameterSourceKey(source) === parameterSourceKey(sources[0])) ? sources[0] : null;
  const { motors, servos } = current;
  return <>
    <section className="space-y-3 border-t border-slate-800 pt-2">
      <h4 className="font-medium text-slate-100">Target overlays</h4>
      <VectorLayer label="Thrust command" kind="thrust" reference={current.thrust} messages={messages}
        onChange={thrust => onChange({ ...current, thrust })} />
      <VectorLayer label="Torque command" kind="torque" reference={current.torque} messages={messages}
        onChange={torque => onChange({ ...current, torque })} />
      <div className="space-y-2">
        <label className="flex items-center gap-2"><input type="checkbox" checked={motors?.enabled ?? false} className="accent-emerald-500"
          onChange={event => onChange({ ...current, motors: { ...(motors ?? inferMotorCommand(uniqueMessage(messages, ['HAMMER_MOTOR_SETPOINT']))), enabled: event.target.checked } })} />Motor targets</label>
        {motors?.enabled && <div className="space-y-2 pl-5">
          <ArrayFields label="Motor" reference={motors} messages={messages}
            onFields={(fields, count) => onChange({ ...current, motors: { ...motors, fields, count } })}
            onMessage={message => onChange({ ...current, motors: inferMotorCommand(message) })} />
          {motors.unitField ? <p className="text-2xs text-slate-500">Unit from message · RPM arrows use relative lengths</p>
            : <Choice label="Motor unit" value={motors.unit} choices={[["normalized", "Normalized command"], ["rpm", "Target RPM"]]}
              onChange={unit => onChange({ ...current, motors: { ...motors, unit: unit as 'normalized' | 'rpm' } })} />}
          <Scale label="Motor arrow length" value={motors.scale} onChange={scale => onChange({ ...current, motors: { ...motors, scale } })} />
        </div>}
      </div>
      <div className="space-y-2">
        <label className="flex items-center gap-2"><input type="checkbox" checked={servos?.enabled ?? false} className="accent-emerald-500"
          onChange={event => onChange({ ...current, servos: { ...(servos ?? inferServoCommand(uniqueMessage(messages, ['HAMMER_SERVO_SETPOINT']))), enabled: event.target.checked } })} />Servo targets</label>
        {servos?.enabled && <div className="space-y-2 pl-5">
          <ArrayFields label="Servo" reference={servos} messages={messages}
            onFields={(fields, count) => onChange({ ...current, servos: { ...servos, fields, count } })}
            onMessage={message => onChange({ ...current, servos: inferServoCommand(message) })} />
          <Choice label="Servo angle unit" value={servos.unit} choices={[["rad", "Radians"], ["deg", "Degrees"]]}
            onChange={unit => onChange({ ...current, servos: { ...servos, unit: unit as 'rad' | 'deg' } })} />
        </div>}
      </div>
    </section>
    <GeometrySettings sessionId={sessionId} config={current} source={source} onChange={onChange} />
  </>;
}
