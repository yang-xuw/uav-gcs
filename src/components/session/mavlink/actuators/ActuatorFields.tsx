import { ArrowDown, ArrowUp, Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { formatMavlinkParamValue } from '../../../../store/session/parameterSlice';
import { ACTUATOR_FIELD_BY_ID, MOTOR_FIELDS, SERVO_FIELDS, actuatorCode, fieldId,
  type ActuatorConfiguration, type ActuatorSelection, type ActuatorValues, type ActuatorCapabilities, type EditableVec3 } from '../../../../models/actuators';
import type { ParameterScalar, ParameterValue } from '../../../../models/parameters';
import { activeSelections, assignActuatorPort, numeric, setTiltChain, tiltChainEntries, vector } from '../../../../services/actuators/configuration';
import { normalized } from '../../../../services/actuators/kinematics';
import { actuatorProtocol } from '../../../../services/actuators/capabilities';

export interface FieldProps { values: ActuatorValues; onChange: (values: ActuatorValues) => void; disabled: boolean }
const inputValue = (text: string): number | string => text.trim() && Number.isFinite(Number(text)) ? Number(text) : text;
export function NumericInput({ label, value, unit, onChange, disabled, title }: {
  label: string; value: ParameterValue | undefined; unit?: string; onChange: (value: number | string) => void; disabled?: boolean; title?: string;
}) {
  const [local, setLocal] = useState<{ value: number | string; text: string } | null>(null);
  const text = local && local.value === value ? local.text : typeof value === 'number' ? formatMavlinkParamValue(value) : typeof value === 'string' ? value : '';
  return <label className="actuator-input" title={title}><input aria-label={label} inputMode="decimal" disabled={disabled} value={text} onBlur={() => setLocal(null)}
    onChange={event => { const value = inputValue(event.target.value); setLocal({ value, text: event.target.value }); onChange(value); }} /><span>{unit}</span></label>;
}
export function ScalarField({ id, label, ...props }: FieldProps & { id: number; label?: string }) {
  const field = ACTUATOR_FIELD_BY_ID.get(id)!;
  return <div className="actuator-field"><label className="actuator-field-label">{label ?? field.label}</label>
    <NumericInput label={label ?? field.label} title={field.name} value={props.values[id]} unit={field.unit} disabled={props.disabled} onChange={value => props.onChange({ [id]: value })} />
  </div>;
}
function VectorEditor({ label, name = label, values, unit, normalize, disabled, onChange, compact = false }: {
  label: string; name?: string; values: ParameterScalar[]; unit?: string; normalize?: boolean; disabled: boolean;
  onChange: (value: EditableVec3) => void; compact?: boolean;
}) {
  const direction = normalized(vector(values));
  return <div className={compact ? 'mt-3' : 'actuator-field'}>
    <div className="actuator-field-label"><span>{label}{unit ? ` (${unit})` : ''}</span>{normalize && <button type="button" aria-label={`Normalize ${name}`} disabled={disabled || !direction} onClick={() => direction && onChange(direction)} className="text-2xs text-slate-500 hover:text-emerald-400 disabled:opacity-40">Normalize</button>}</div>
    <div className="grid grid-cols-3 gap-2">{['X', 'Y', 'Z'].map((axis, index) => <NumericInput key={axis} label={`${name} ${axis}`} value={values[index]} unit={axis} disabled={disabled}
      onChange={value => onChange(Array.from({ length: 3 }, (_, slot) => slot === index ? value : values[slot] ?? '') as EditableVec3)} />)}</div>
  </div>;
}
export function VectorField({ id, ...props }: FieldProps & { id: number }) {
  const field = ACTUATOR_FIELD_BY_ID.get(id)!, raw = props.values[id];
  return <VectorEditor label={field.label} values={Array.isArray(raw) ? raw : []} unit={field.unit} normalize={field.normalized}
    disabled={props.disabled} onChange={value => props.onChange({ [id]: value })} />;
}
export function PortField({ owner, config, capabilities, ...props }: FieldProps & { owner: ActuatorSelection; config: ActuatorConfiguration; capabilities?: ActuatorCapabilities }) {
  const id = fieldId(owner, 'port'), options = capabilities?.ports.filter(port => port.protocols.includes(actuatorProtocol(owner.kind))) ?? [];
  const owners = activeSelections(config);
  return <div className="actuator-field"><label className="actuator-field-label" htmlFor="actuator-port"><span>Output port</span><span className="text-2xs text-slate-500">{owner.kind === 'motor' ? `DShot${config.dshot}` : `PWM · ${config.servos[owner.index].frequency} Hz`}</span></label>
    <select id="actuator-port" aria-label="Output port" className="actuator-select" disabled={props.disabled || !capabilities} value={Number(props.values[id])} onChange={event => props.onChange(assignActuatorPort(props.values, owner, Number(event.target.value), capabilities?.limits.exclusivePorts))}>
      <option value="0">{capabilities ? 'Unassigned' : 'Capabilities unavailable'}</option>
      {!options.some(port => port.id === Number(props.values[id])) && Number(props.values[id]) > 0 && <option value={Number(props.values[id])} disabled>{capabilities?.ports.find(port => port.id === Number(props.values[id]))?.name ?? `Port ${String(props.values[id])}`} · unavailable</option>}
      {options.map(port => {
        const occupied = owners.find(other => fieldId(other, 'port') !== id && props.values[fieldId(other, 'port')] === port.id);
        return <option key={port.id} value={port.id}>{port.name}{occupied ? ` · ${capabilities?.limits.exclusivePorts ? 'swap' : 'share'} with ${actuatorCode(occupied)}` : ''}</option>;
      })}
    </select>
  </div>;
}
export function TiltChain({ index, servoCount, ...props }: FieldProps & { index: number; servoCount: number }) {
  const entries = tiltChainEntries(props.values, index);
  const end = entries.findIndex(entry => entry.servo === 0), chain = entries.slice(0, end < 0 ? 16 : end);
  const ids = chain.map(entry => entry.servo);
  const update = (next: typeof chain) => props.onChange(setTiltChain(index, next));
  const nextServo = Array.from({ length: servoCount }, (_, i) => i + 1).find(id => !ids.includes(id));
  return <div className="actuator-field"><div className="actuator-field-label"><span>Tilt chain</span><span className="text-2xs text-slate-500">Body → motor</span></div>
    {chain.length === 0 && <p className="py-1 text-xs text-slate-500">Fixed rotor</p>}
    <div className="space-y-2">{chain.map((entry, slot) => <div key={slot} className="rounded-md border border-slate-800 p-2">
      <div className="flex items-center gap-1.5">
      <select aria-label={`Tilt stage ${slot + 1} servo`} className="actuator-select min-w-0 flex-1" disabled={props.disabled} value={entry.servo}
        onChange={event => update(chain.map((old, i) => i === slot ? { ...old, servo: Number(event.target.value) } : old))}>
        {(!Number.isInteger(entry.servo) || entry.servo < 1 || entry.servo > servoCount) && <option value={entry.servo}>Invalid servo {entry.servo}</option>}
        {Array.from({ length: servoCount }, (_, i) => i + 1).map(id => <option key={id} value={id} disabled={id !== entry.servo && ids.includes(id)}>S{id}</option>)}
      </select>
      <div className="w-24"><NumericInput label={`Tilt stage ${slot + 1} ratio`} value={entry.ratio} unit="×" disabled={props.disabled}
        onChange={ratio => update(chain.map((old, i) => i === slot ? { ...old, ratio } : old))} /></div>
      <div className="flex flex-col"><button type="button" className="actuator-icon" disabled={props.disabled || slot === 0} aria-label={`Move tilt stage ${slot + 1} up`} onClick={() => { const next = [...chain]; [next[slot - 1], next[slot]] = [next[slot], next[slot - 1]]; update(next); }}><ArrowUp size={10} /></button>
        <button type="button" className="actuator-icon" disabled={props.disabled || slot === chain.length - 1} aria-label={`Move tilt stage ${slot + 1} down`} onClick={() => { const next = [...chain]; [next[slot + 1], next[slot]] = [next[slot], next[slot + 1]]; update(next); }}><ArrowDown size={10} /></button></div>
      <button type="button" className="actuator-icon" disabled={props.disabled} aria-label={`Remove tilt stage ${slot + 1}`} onClick={() => update(chain.filter((_, i) => i !== slot))}><Trash2 size={12} /></button>
      </div>
      <details className="mt-2" open={slot === 0}>
        <summary className="cursor-pointer text-2xs text-slate-500">Axis &amp; origin</summary>
        <VectorEditor compact label="Rotation axis" name={`Tilt stage ${slot + 1} axis`} values={entry.axis} normalize disabled={props.disabled}
          onChange={axis => update(chain.map((old, i) => i === slot ? { ...old, axis } : old))} />
        <VectorEditor compact label="Axis origin" name={`Tilt stage ${slot + 1} origin`} values={entry.origin} unit="m" disabled={props.disabled}
          onChange={origin => update(chain.map((old, i) => i === slot ? { ...old, origin } : old))} />
      </details>
    </div>)}</div>
    <button type="button" disabled={props.disabled || !nextServo || chain.length >= 16} onClick={() => nextServo && update([...chain, { servo: nextServo, ratio: 1, axis: [1, 0, 0], origin: [0, 0, 0] }])} className="mt-2 inline-flex items-center gap-1 text-xs text-slate-400 hover:text-emerald-400 disabled:opacity-40"><Plus size={12} />Add tilt</button>
  </div>;
}
export function ServoCalibration({ index, config, capabilities, ...props }: FieldProps & { index: number; config: ActuatorConfiguration; capabilities?: ActuatorCapabilities }) {
  const groups: Array<[string, keyof typeof SERVO_FIELDS, keyof typeof SERVO_FIELDS]> = [['Angle range', 'angle_min_deg', 'angle_max_deg'], ['Pulse range', 'pulse_min_us', 'pulse_max_us']];
  const groupId = capabilities?.ports.find(port => port.id === config.servos[index].port)?.group;
  const sharedRate = capabilities?.groups.find(group => group.id === groupId)?.sharedRate;
  return <>
    {groups.map(([label, min, max]) => <div className="actuator-field" key={label}><div className="actuator-field-label">{label}</div><div className="grid grid-cols-2 gap-2">
      {[min, max].map(key => { const field = SERVO_FIELDS[key]; return <NumericInput key={key} label={field.label} value={props.values[field.id + index]} unit={'unit' in field ? field.unit : undefined} disabled={props.disabled} onChange={value => props.onChange({ [field.id + index]: value })} />; })}
    </div></div>)}
    <ScalarField {...props} id={SERVO_FIELDS.trim_deg.id + index} />
    <label className="mt-5 flex items-center justify-between text-xs text-slate-400">Reverse output<input type="checkbox" className="actuator-switch" disabled={props.disabled} checked={props.values[SERVO_FIELDS.reverse.id + index] === true} onChange={event => props.onChange({ [SERVO_FIELDS.reverse.id + index]: event.target.checked })} /></label>
    <details className="mt-5"><summary className="cursor-pointer text-2xs text-slate-500">Advanced</summary>
      <ScalarField {...props} id={SERVO_FIELDS.frequency_hz.id + index} />
      <ScalarField {...props} id={SERVO_FIELDS.rate_limit_deg_s.id + index} />
      <label className="mt-2 flex items-center gap-2 text-2xs text-slate-500"><input type="checkbox" disabled={props.disabled} checked={props.values[SERVO_FIELDS.rate_limit_deg_s.id + index] === 0} onChange={event => props.onChange({ [SERVO_FIELDS.rate_limit_deg_s.id + index]: event.target.checked ? 0 : 360 })} />Unlimited rate</label>
      {sharedRate && <button type="button" disabled={props.disabled} className="mt-3 text-2xs text-slate-400 hover:text-emerald-400" onClick={() => {
        const frequency = props.values[SERVO_FIELDS.frequency_hz.id + index];
        const ports = new Set(capabilities?.ports.filter(port => port.group === groupId).map(port => port.id));
        props.onChange(Object.fromEntries(config.servos.filter(servo => ports.has(servo.port)).map(servo => [SERVO_FIELDS.frequency_hz.id + servo.index, frequency])));
      }}>Use this frequency for the group</button>}
    </details>
  </>;
}
export function MotorGeometry({ index, servoCount, ...props }: FieldProps & { index: number; servoCount: number }) {
  const km = numeric(props.values[MOTOR_FIELDS.km.id + index]);
  return <><VectorField {...props} id={MOTOR_FIELDS.position.id + index} /><VectorField {...props} id={MOTOR_FIELDS.direction.id + index} />
    <div className="actuator-field"><label className="actuator-field-label" htmlFor="motor-spin">Torque model</label><select id="motor-spin" className="actuator-select" value={km === 0 ? 'none' : km < 0 ? 'ccw' : 'cw'} disabled={props.disabled}
      title="Model rotation direction, viewed from the positive thrust side. This does not change the ESC direction."
      onChange={event => props.onChange({ [MOTOR_FIELDS.km.id + index]: event.target.value === 'none' ? 0 : (Math.abs(km) || .03) * (event.target.value === 'cw' ? 1 : -1) })}>
      <option value="cw">CW · positive km</option><option value="ccw">CCW · negative km</option><option value="none">Ignore reaction torque</option>
    </select></div><ScalarField {...props} id={MOTOR_FIELDS.km.id + index} label="km" /><TiltChain {...props} index={index} servoCount={servoCount} /></>;
}
