import { useEffect, useRef, useState } from 'react';
import type { ActuatorConfiguration } from '../../../../../models/mavlink/hammer/actuators';
import { servoResponse } from '../../../../../services/mavlink/hammer/actuators/kinematics';

export function useActuatorPreview(config: ActuatorConfiguration, targets: Record<number, number>) {
  const [angles, setAngles] = useState<Record<number, number>>({});
  const current = useRef<Record<number, number>>({});
  const applied = useRef<Record<number, number>>({});
  const latest = useRef({ config, targets });
  const frame = useRef<number | null>(null);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (frame.current !== null) cancelAnimationFrame(frame.current);
      frame.current = null;
    };
  }, []);
  useEffect(() => {
    latest.current = { config, targets };
    // Retarget the running simulation without cancelling a frame or restarting its clock.
    if (frame.current !== null) return;
    let previousTime: number | null = null;
    const tick = (now: number) => {
      frame.current = null;
      if (!mounted.current) return;
      const dt = previousTime === null ? 0 : Math.min(.1, Math.max(0, (now - previousTime) / 1000));
      previousTime = now;
      const { config, targets } = latest.current;
      const previous = applied.current;
      const next: Record<number, number> = {}, limited: Record<number, number> = {};
      let moving = false;
      for (const servo of config.servos) {
        const old = current.current[servo.index] ?? Math.max(servo.min, Math.min(servo.max, 0));
        const target = Math.max(servo.min, Math.min(servo.max, targets[servo.index] ?? 0));
        const response = servoResponse(servo, target, old, dt);
        next[servo.index] = response?.angle ?? 0;
        limited[servo.index] = response?.limitedAngle ?? 0;
        // A zero-duration frame is not completion; trim can also hide changes in the slew state.
        moving ||= Boolean(response && response.limitedAngle !== target);
      }
      current.current = limited;
      applied.current = next;
      if (moving) frame.current = requestAnimationFrame(tick);
      if (Object.keys(next).length !== Object.keys(previous).length || Object.keys(next).some(key => next[Number(key)] !== previous[Number(key)])) setAngles(next);
    };
    frame.current = requestAnimationFrame(tick);
  }, [config, targets]);
  return angles;
}
