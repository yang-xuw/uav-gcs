import { useEffect, useRef, useState } from 'react';
import type { ActuatorConfiguration } from '../../../../../models/mavlink/hammer/actuators';
import { servoResponse } from '../../../../../services/mavlink/hammer/actuators/kinematics';

export function useActuatorPreview(config: ActuatorConfiguration, targets: Record<number, number>) {
  const [angles, setAngles] = useState<Record<number, number>>({});
  const current = useRef<Record<number, number>>({});
  const applied = useRef<Record<number, number>>({});
  useEffect(() => {
    let frame = 0, previousTime = performance.now();
    const tick = (now: number) => {
      const dt = Math.min(.1, Math.max(0, (now - previousTime) / 1000)); previousTime = now;
      const previous = applied.current;
      const next: Record<number, number> = {}, limited: Record<number, number> = {};
      let moving = false;
      for (const servo of config.servos) {
        const old = current.current[servo.index] ?? Math.max(servo.min, Math.min(servo.max, 0));
        const response = servoResponse(servo, targets[servo.index] ?? 0, old, dt);
        next[servo.index] = response?.angle ?? 0;
        limited[servo.index] = response?.limitedAngle ?? 0;
        moving ||= Boolean(response && Math.abs(response.limitedAngle - old) > 1e-8);
      }
      current.current = limited;
      applied.current = next;
      if (moving) frame = requestAnimationFrame(tick);
      if (Object.keys(next).length !== Object.keys(previous).length || Object.keys(next).some(key => next[Number(key)] !== previous[Number(key)])) setAngles(next);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [config, targets]);
  return angles;
}
