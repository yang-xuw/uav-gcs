import type { SpatialPlayback } from '../components/session/plot3d/SpatialPlayback';
import type { SpatialPlotConfig } from '../models/spatialPlot';

const mounted = new Map<string, { config: SpatialPlotConfig; playback: SpatialPlayback; }>();
const chartKey = (sessionId: string, generation: number, chartId: string) => JSON.stringify([sessionId, generation, chartId]);

export function registerSpatialPlayback(
  sessionId: string, generation: number, chartId: string, config: SpatialPlotConfig, playback: SpatialPlayback,
) {
  const key = chartKey(sessionId, generation, chartId);
  const entry = { config, playback };
  mounted.set(key, entry);
  return () => { if (mounted.get(key) === entry) mounted.delete(key); };
}

export function getSpatialPlayback(sessionId: string, generation: number, chartId: string, config: SpatialPlotConfig) {
  const entry = mounted.get(chartKey(sessionId, generation, chartId));
  return entry?.config === config ? entry.playback : undefined;
}
