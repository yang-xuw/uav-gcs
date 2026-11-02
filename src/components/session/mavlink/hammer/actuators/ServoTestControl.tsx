import type { ServoConfiguration } from '../../../../../models/mavlink/hammer/actuators';
import { clampServoTarget, servoLogicalRange, servoResponse } from '../../../../../services/mavlink/hammer/actuators/kinematics';
import NumericInput from '../../common/parameters/ConfigurationNumberInput';

export default function ServoTestControl({ servo, target, applied, onTarget, onSelect }: {
  servo: ServoConfiguration; target: number; applied: number; onTarget: (angle: number) => void; onSelect: () => void;
}) {
  const response = servoResponse({ ...servo, rate: 0 }, applied, applied, 0);
  const range = servoLogicalRange(servo);
  const valid = response !== null;
  const targetAngle = valid ? clampServoTarget(servo, target) : 0;
  const x = (angle: number) => (angle - range.min) / (range.max - range.min) * 236;
  const y = (pulse: number) => 63 - (pulse - servo.pulseMin) / (servo.pulseMax - servo.pulseMin) * 52;
  const points = valid ? Array.from({ length: 65 }, (_, index) => {
    const angle = range.min + (range.max - range.min) * index / 64, value = servoResponse({ ...servo, rate: 0 }, angle, 0, 0);
    return value ? `${x(angle)},${y(value.pulse)}` : '';
  }).join(' ') : '';
  return <section className="rounded border border-slate-800 bg-slate-900/40 p-1.5" aria-label={`Servo ${servo.index + 1} test`}>
    <div className="flex items-center justify-between text-2xs text-slate-400"><button type="button" onClick={onSelect} className="font-mono text-xs text-slate-300">S{servo.index + 1}</button>
      <span className="text-slate-500">{servo.port ? `OUT${servo.port} · Local estimate` : 'Preview only'}</span></div>
    <div className="actuator-test-curve">
      <svg viewBox="0 0 236 70" preserveAspectRatio="none" className="block h-full w-full" aria-label={`Servo ${servo.index + 1} angle to pulse curve`}>
        <path d="M0 6V63H236" fill="none" className="stroke-slate-800" vectorEffect="non-scaling-stroke" />
        {valid && range.min <= 0 && range.max >= 0 && <path d={`M${x(0)} 6V63`} className="stroke-slate-800" vectorEffect="non-scaling-stroke" />}
        {valid && <polyline points={points} fill="none" className="stroke-emerald-400" strokeWidth="1" vectorEffect="non-scaling-stroke" />}
        {valid && <path d={`M${x(targetAngle)} 6V63`} className="stroke-slate-500" strokeDasharray="3 3" vectorEffect="non-scaling-stroke" />}
      </svg>
      {valid && response && <span aria-hidden="true" className="actuator-test-point"
        style={{ left: `${x(response.angle) / 236 * 100}%`, top: `${y(response.pulse) / 70 * 100}%` }} />}
    </div>
    <input aria-label={`Servo ${servo.index + 1} test angle`} title={valid ? `Logical travel: ${range.min}° to ${range.max}°` : undefined} type="range" className="actuator-test-slider" disabled={!valid} min={valid ? range.min : -90} max={valid ? range.max : 90} step="0.1" value={targetAngle} onChange={event => onTarget(Number(event.target.value))} />
    <div className="flex items-center justify-between gap-1.5"><div className="w-16"><NumericInput label={`Servo ${servo.index + 1} target angle`} value={valid ? targetAngle : undefined} unit="°" disabled={!valid} onChange={angle => { if (typeof angle === 'number') onTarget(clampServoTarget(servo, angle)); }} /></div>
      <div className="text-right text-2xs leading-3"><div className="text-slate-500">Limited <output aria-label={`Servo ${servo.index + 1} limited angle`} className="font-mono text-emerald-300">{response ? `${response.angle.toFixed(1)}°` : '—'}</output></div>
        <div className="font-mono text-slate-500">{response ? `${response.pulse} μs` : '—'}</div></div></div>
  </section>;
}
