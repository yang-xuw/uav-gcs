import { TUNING_FIELDS, type TuningKey, type TuningSnapshot } from '../../../../../models/mavlink/hammer/tuning';
import type { ParameterValue } from '../../../../../models/parameters';
import type { ParameterValues } from '../../../../../models/mavlink/hammer/parameterConfiguration';
import { configurationBound, configurationValue } from '../../../../../services/mavlink/hammer/parameters/numericConfiguration';
import { formatMavlinkParamValue } from '../../../../../store/session/parameterSlice';
import ConfigurationNumberInput from '../../common/parameters/ConfigurationNumberInput';

export interface TuningControls { snapshot: TuningSnapshot; values: ParameterValues; disabled: boolean; edit: (key: TuningKey, value: ParameterValue) => void }
function TuningNumber({ fieldKey, label, index, scale = 1, unit = '', ...controls }: TuningControls & {
  fieldKey: TuningKey; label?: string; index?: number; scale?: number; unit?: string;
}) {
  const field = TUNING_FIELDS[fieldKey], { param, error } = controls.snapshot.bindings[fieldKey];
  const raw = configurationValue(controls.snapshot, controls.values, fieldKey), value = index === undefined ? raw : Array.isArray(raw) ? raw[index] : undefined;
  const minimum = configurationBound(param, 'min', index), maximum = configurationBound(param, 'max', index);
  const range = minimum !== undefined || maximum !== undefined ? ` · ${minimum !== undefined ? formatMavlinkParamValue(minimum * scale) : '−∞'} … ${maximum !== undefined ? formatMavlinkParamValue(maximum * scale) : '∞'} ${unit}` : '';
  return <ConfigurationNumberInput label={label ?? field.label} value={value} scale={scale} unit={unit} title={error ?? `${field.name}${range}`}
    disabled={controls.disabled || Boolean(error) || param?.metadata?.readOnly} onChange={value => {
      if (index === undefined) controls.edit(fieldKey, value);
      else if (Array.isArray(raw)) controls.edit(fieldKey, raw.map((old, axis) => axis === index ? value : old));
    }} />;
}
function FieldErrors({ snapshot, keys }: { snapshot: TuningSnapshot; keys: TuningKey[] }) {
  return <>{keys.filter(key => snapshot.bindings[key].error).map(key => <p key={key} className="mt-2 text-2xs text-amber-400">{TUNING_FIELDS[key].label}: {snapshot.bindings[key].error}</p>)}</>;
}
export function GainMatrix({ mode, ...controls }: TuningControls & { mode: 'attitude' | 'position' }) {
  const angular = mode === 'attitude';
  const axes = angular ? ['Roll', 'Pitch', 'Yaw'] : ['X', 'Y', 'Z'];
  const outer: TuningKey = angular ? 'attitudeP' : 'positionP';
  const inner: TuningKey[] = angular ? ['rateP', 'rateI', 'rateD'] : ['velocityP', 'velocityI', 'velocityD'];
  const keys = [outer, ...inner];
  return <section className="tuning-gain-section">
    <div className="mb-5 flex flex-wrap items-baseline justify-between gap-2"><h4 className="text-sm font-medium">{angular ? 'Attitude & angular rate' : 'Position & velocity'}</h4><span className="text-2xs text-slate-500">{angular ? 'Body FLU' : 'Local XYZ · Z up'}</span></div>
    <table className="tuning-matrix" aria-label={angular ? 'Attitude and angular rate gains' : 'Position and velocity gains'}>
      <colgroup><col className="tuning-axis-column" />{keys.map(key => <col key={key} />)}</colgroup>
      <thead><tr><th rowSpan={2} scope="col" className="text-left">Axis</th><th scope="colgroup">{angular ? 'Attitude' : 'Position'}</th><th colSpan={3} scope="colgroup">{angular ? 'Angular rate' : 'Velocity'}</th></tr><tr>{['P', 'P', 'I', 'D'].map((label, index) => <th key={index} scope="col" title={TUNING_FIELDS[keys[index]].name}>{label}</th>)}</tr></thead>
      <tbody>{axes.map((axis, index) => <tr key={axis}><th scope="row">{axis}</th>{keys.map(key => <td key={key}><TuningNumber {...controls} fieldKey={key} index={index} label={`${axis} ${TUNING_FIELDS[key].label}`} /></td>)}</tr>)}</tbody>
    </table>
    <FieldErrors snapshot={controls.snapshot} keys={keys} />
    {angular && <div className="tuning-filter-row"><span className="text-xs text-slate-300" title="Low-pass cutoff for the angular rate measurement derivative">Rate D filter</span><div className="w-36"><TuningNumber {...controls} fieldKey="derivativeHz" unit="Hz" /></div><FieldErrors snapshot={controls.snapshot} keys={['derivativeHz']} /></div>}
  </section>;
}
const LIMIT_GROUPS: Array<{ title: string; note?: string; fields: Array<{ key: TuningKey; unit?: string; scale?: number }> }> = [
  { title: 'Thrust', fields: [{ key: 'hoverThrust', unit: '%', scale: 100 }, { key: 'maxThrust', unit: '%', scale: 100 }] },
  { title: 'Angular limits', fields: [{ key: 'maxRate', unit: '°/s', scale: 180 / Math.PI }, { key: 'maxOutput' }, { key: 'maxTilt', unit: '°', scale: 180 / Math.PI }] },
  { title: 'Linear motion', fields: [{ key: 'maxVelocity', unit: 'm/s' }, { key: 'maxAcceleration', unit: 'm/s²' }] },
  { title: 'Shared integral limit', note: 'Angular rate + velocity', fields: [{ key: 'integralLimit' }] },
];
export function TuningLimits(controls: TuningControls) {
  return <div className="tuning-limit-grid">{LIMIT_GROUPS.map(group => <section key={group.title} className="tuning-limit-group">
    <div className="mb-4"><h4 className="text-xs font-medium text-slate-200">{group.title}</h4>{group.note && <p className="mt-1 text-2xs text-slate-500">{group.note}</p>}</div>
    {group.fields.map(({ key, unit, scale }) => <div key={key} className="tuning-limit-field"><label className="text-xs text-slate-400" title={TUNING_FIELDS[key].name}>{TUNING_FIELDS[key].label}</label><TuningNumber {...controls} fieldKey={key} unit={unit} scale={scale} /></div>)}
    <FieldErrors snapshot={controls.snapshot} keys={group.fields.map(field => field.key)} />
  </section>)}</div>;
}
