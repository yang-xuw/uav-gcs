import { RotateCcw } from 'lucide-react';
import type { ServoConfiguration } from '../../../../../models/mavlink/hammer/actuators';
import { servoResponse } from '../../../../../services/mavlink/hammer/actuators/kinematics';
import NumericInput from '../../common/parameters/ConfigurationNumberInput';

export default function ServoPreview({ servo, target, applied, onTarget, onReset }: {
  servo: ServoConfiguration; target: number; applied: number; onTarget: (angle: number) => void; onReset: () => void;
}) {
  const response = servoResponse({ ...servo, rate: 0 }, applied, applied, 0);
  const valid = Number.isFinite(servo.min) && Number.isFinite(servo.max) && servo.min < servo.max && servo.pulseMin < servo.pulseMax;
  const x = (angle: number) => 12 + (angle - servo.min) / (servo.max - servo.min) * 236;
  const y = (pulse: number) => 68 - (pulse - servo.pulseMin) / (servo.pulseMax - servo.pulseMin) * 52;
  const points = valid ? Array.from({ length: 65 }, (_, index) => {
    const angle = servo.min + (servo.max - servo.min) * index / 64, value = servoResponse({ ...servo, rate: 0 }, angle, 0, 0);
    return value ? `${x(angle)},${y(value.pulse)}` : '';
  }).join(' ') : '';
  return <section className="mt-6 border-t border-slate-800 pt-4" aria-label="Local servo preview">
    <div className="flex items-center justify-between text-2xs text-slate-400"><span>Response preview</span><span className="text-slate-500">Local estimate</span>
      <button type="button" className="actuator-icon" title="Reset all preview angles" aria-label="Reset preview angles" onClick={onReset}><RotateCcw size={12} /></button></div>
    <svg viewBox="0 0 260 82" className="mt-2 h-20 w-full" aria-label="Angle to pulse curve">
      <path d="M12 10V68H248M130 10V68" fill="none" className="stroke-slate-800" />
      {valid && <polyline points={points} fill="none" className="stroke-emerald-400" strokeWidth="1.5" />}
      {valid && response && <circle cx={x(applied)} cy={y(response.pulse)} r="3" className="fill-emerald-300" />}
    </svg>
    <input aria-label="Preview servo angle" type="range" className="my-3 h-1 w-full accent-emerald-400" disabled={!valid} min={valid ? servo.min : -90} max={valid ? servo.max : 90} step="0.1" value={target} onChange={event => onTarget(Number(event.target.value))} />
    <div className="flex items-center justify-between gap-3"><div className="w-28"><NumericInput label="Preview target angle" value={target} unit="°" disabled={!valid} onChange={angle => { if (typeof angle === 'number') onTarget(Math.max(servo.min, Math.min(servo.max, angle))); }} /></div>
      <span className="font-mono text-xs text-emerald-300">{response ? `${response.pulse} μs` : '—'}</span></div>
  </section>;
}
