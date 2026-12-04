import { Radio, RotateCcw, Square } from 'lucide-react';
import type { ActuatorConfiguration, ActuatorSelection } from '../../../../../models/mavlink/hammer/actuators';
import NumericInput from '../../common/parameters/ConfigurationNumberInput';
import ServoTestControl from './ServoTestControl';

interface Props {
  config: ActuatorConfiguration;
  motors: Record<number, number>;
  targets: Record<number, number>;
  angles: Record<number, number>;
  onMotor: (index: number, value: number) => void;
  onServo: (index: number, value: number) => void;
  onSelect: (selection: ActuatorSelection) => void;
  onReset: () => void;
  sending: boolean;
  requireTrustedStart?: boolean;
  blocked: string;
  error: string;
  onToggle: () => void;
}

export default function ActuatorTestPanel(props: Props) {
  const { config, motors, targets, angles, onMotor, onServo, onSelect, onReset, sending, blocked, error, onToggle } = props;
  return <section className="actuator-test border-t border-slate-800" aria-label="Actuator test">
    <div className="flex flex-wrap items-center gap-2 px-4 py-1.5">
      <div className="flex flex-wrap items-center gap-x-2"><h4 className="text-xs font-semibold text-slate-200">Actuator test</h4>
        <p className={`text-2xs ${sending ? 'text-amber-400' : 'text-slate-500'}`}>{sending ? 'Sending' : 'Local preview'}</p></div>
      <div className="flex-1" />
      <button type="button" aria-label="Reset actuator test values" title="Reset test values" onClick={onReset} className="actuator-icon"><RotateCcw size={13} /></button>
      <button type="button" aria-pressed={sending} disabled={!sending && Boolean(blocked)} title={sending ? 'Stop sending and stop the test' : blocked || 'Send the current targets to the flight controller'}
        onClick={event => { if (sending || !props.requireTrustedStart || event.nativeEvent.isTrusted) onToggle(); }}
        className={`inline-flex h-6 items-center gap-1.5 rounded border px-2 text-2xs disabled:opacity-40 ${sending ? 'border-amber-600 bg-amber-500/10 text-amber-400' : 'border-slate-700 text-slate-300 hover:bg-slate-800'}`}>
        {sending ? <Square size={12} /> : <Radio size={13} />}{sending ? 'Stop sending' : 'Send to flight controller'}
      </button>
    </div>
    {(error || blocked) && <p role={error ? 'alert' : 'status'} className={`px-4 pb-1.5 text-2xs ${error ? 'text-amber-400' : 'text-slate-500'}`}>{error || blocked}</p>}
    <div className="actuator-test-controls plot-scrollbar px-4 pb-2">
      {config.motors.length > 0 && <div className="actuator-test-motors">
        {config.motors.map(motor => <div key={motor.index} className="actuator-test-motor rounded border border-slate-800 bg-slate-900/40">
          <button type="button" onClick={() => onSelect({ kind: 'motor', index: motor.index })} title={motor.port ? `Motor ${motor.index + 1} · OUT${motor.port}` : 'Preview only'} className="flex items-center gap-1 text-2xs">
            <span className="font-mono text-slate-300">M{motor.index + 1}</span><span className="text-slate-500">{motor.port ? `OUT${motor.port}` : '—'}</span></button>
          <input type="range" aria-label={`Motor ${motor.index + 1} test output`} min={0} max={100} step={.1} value={(motors[motor.index] ?? 0) * 100}
            onChange={event => onMotor(motor.index, Number(event.target.value) / 100)} className="actuator-test-slider" />
          <NumericInput label={`Motor ${motor.index + 1} target`} value={(motors[motor.index] ?? 0) * 100} unit="%"
            onChange={value => { if (typeof value === 'number') onMotor(motor.index, Math.max(0, Math.min(100, value)) / 100); }} />
        </div>)}
      </div>}
      {config.servos.length > 0 && <div className="actuator-test-servos">
        {config.servos.map(servo => <ServoTestControl key={servo.index} servo={servo} target={targets[servo.index] ?? 0} applied={angles[servo.index] ?? 0}
          onTarget={angle => onServo(servo.index, angle)} onSelect={() => onSelect({ kind: 'servo', index: servo.index })} />)}
      </div>}
    </div>
  </section>;
}
