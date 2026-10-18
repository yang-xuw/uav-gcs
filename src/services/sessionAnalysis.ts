import { useSessionStore } from '../store/useSessionStore';
import { filterChannelSamplesByPeer } from '../store/session/peerFilters';
import { EMPTY_CHANNEL_SAMPLES } from '../store/session/defaults';
import { sampleTimeRange } from '../components/session/plot/sampleWindow';
import { DEFAULT_ANALYSIS, SessionAnalysis } from '../components/session/analysis/SessionAnalysis';

type StoreState = ReturnType<typeof useSessionStore.getState>;
interface Entry { analysis: SessionAnalysis; readers: number; signature: unknown[] }
const sessions = new Map<string, Entry>();

function sync(sessionId: string, entry: Entry, state: StoreState) {
  const config = state.sessionsById[sessionId];
  const samples = state.channelSamplesBySession[sessionId] ?? EMPTY_CHANNEL_SAMPLES;
  const peer = state.selectedPeerBySession[sessionId];
  const startedAt = state.sessionStartedAtMsById[sessionId] ?? 0;
  const generation = state.sessionGenerationById[sessionId] ?? 0;
  const clear = state.plotUiBySession[sessionId]?.clearEpoch ?? 0;
  const ready = state.sessionStatusById[sessionId] !== 'loading';
  const live = config?.transport.kind !== 'file';
  const signature = [samples, peer, startedAt, generation, clear, ready, live];
  if (signature.every((value, index) => value === entry.signature[index])) return;
  entry.signature = signature;
  const filtered = filterChannelSamplesByPeer(samples, peer);
  const range = ready ? sampleTimeRange(filtered, Object.keys(filtered), startedAt, live ? 'runtime-relative' : 'source-relative') : null;
  entry.analysis.sync(JSON.stringify([sessionId, generation, peer, clear, startedAt, live]), range, live);
}

useSessionStore.subscribe(state => {
  for (const [id, entry] of sessions) {
    if (!state.sessionsById[id]) { entry.analysis.dispose(); sessions.delete(id); }
    else sync(id, entry, state);
  }
});

export function getSessionAnalysis(sessionId: string): SessionAnalysis {
  let entry = sessions.get(sessionId);
  if (!entry) {
    const state = useSessionStore.getState();
    const initial = state.plotUiBySession[sessionId]?.analysis ?? { ...DEFAULT_ANALYSIS, followLive: state.sessionsById[sessionId]?.transport.kind !== 'file' };
    const analysis = new SessionAnalysis(initial, next => {
      const store = useSessionStore.getState();
      if (store.sessionsById[sessionId]) store.updatePlotUi(sessionId, current => ({ ...current, analysis: next }));
    });
    entry = { analysis, readers: 0, signature: [] };
    sessions.set(sessionId, entry);
    sync(sessionId, entry, state);
  }
  return entry.analysis;
}

export function retainSessionAnalysis(sessionId: string): () => void {
  const entry = sessions.get(sessionId);
  if (!entry) return () => {};
  entry.readers++;
  return () => {
    if (--entry.readers === 0) {
      if (entry.analysis.playback.getSnapshot().playing) entry.analysis.playback.pause();
      else entry.analysis.commit();
      if (!useSessionStore.getState().sessionsById[sessionId]) { entry.analysis.dispose(); sessions.delete(sessionId); }
    }
  };
}

export function captureSessionAnalysis(sessionId: string) { return sessions.get(sessionId)?.analysis.capture(); }
