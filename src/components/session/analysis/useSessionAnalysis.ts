import { useEffect, useSyncExternalStore } from 'react';
import { getSessionAnalysis, retainSessionAnalysis } from '../../../services/sessionAnalysis';

export function useSessionAnalysis(sessionId: string) {
  const analysis = getSessionAnalysis(sessionId);
  const linked = useSyncExternalStore(analysis.subscribe, () => analysis.getSnapshot().linked);
  useEffect(() => {
    const release = retainSessionAnalysis(sessionId);
    const hidden = () => { if (document.hidden && analysis.playback.getSnapshot().playing) analysis.playback.pause(); };
    document.addEventListener('visibilitychange', hidden);
    return () => { document.removeEventListener('visibilitychange', hidden); release(); };
  }, [analysis, sessionId]);
  return { analysis, linked };
}
