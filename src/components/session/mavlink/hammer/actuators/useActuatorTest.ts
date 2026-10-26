import { useCallback, useEffect, useRef, useState } from 'react';
import type { ActuatorTestTarget, ActuatorTestValues } from '../../../../../models/mavlink/hammer/actuatorTest';
import { startActuatorTest } from '../../../../../services/mavlink/hammer/actuators/testing';

export function useActuatorTest(target: ActuatorTestTarget | null, values: ActuatorTestValues, blocked: string) {
  const running = useRef<ReturnType<typeof startActuatorTest> | null>(null);
  const latest = useRef(values);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => { latest.current = values; }, [values]);
  const stop = useCallback(() => {
    const previous = running.current;
    running.current = null;
    if (previous) {
      setSending(false);
      void previous.close().catch(error => setError(String(error)));
    }
  }, []);
  const identity = target && `${target.sessionId}:${target.generation}:${target.peerId ?? ''}:${target.systemId}:${target.componentId}`;
  useEffect(() => {
    const hidden = () => { if (document.hidden) stop(); };
    document.addEventListener('visibilitychange', hidden);
    window.addEventListener('pagehide', stop);
    return () => {
      document.removeEventListener('visibilitychange', hidden);
      window.removeEventListener('pagehide', stop);
      stop();
    };
  }, [identity, blocked, stop]);
  const toggle = () => {
    if (running.current) { stop(); return; }
    if (!target || blocked) return;
    setError('');
    setSending(true);
    const controller = startActuatorTest(target, () => latest.current, message => {
      if (running.current !== controller) return;
      running.current = null;
      setSending(false);
      setError(message);
    });
    running.current = controller;
  };
  return { sending, error, toggle };
}
