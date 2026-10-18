import { expect, it, vi } from 'vitest';
import { DEFAULT_ANALYSIS, SessionAnalysis } from '@src/components/session/analysis/SessionAnalysis';

it('shares time immediately but persists only committed gestures, and resets time when sources change', () => {
  const save = vi.fn(), analysis = new SessionAnalysis({ ...DEFAULT_ANALYSIS, linked: true, timeSeconds: 3 }, save);
  analysis.sync('file', { min: 0, max: 10 }, false);
  const readA = vi.fn(), readB = vi.fn();
  analysis.playback.subscribe(readA); analysis.playback.subscribe(readB);
  analysis.seek(7.125, false);
  expect(readA).toHaveBeenCalledOnce(); expect(readB).toHaveBeenCalledOnce();
  expect(save).not.toHaveBeenCalled();
  analysis.commit(); expect(save).toHaveBeenLastCalledWith(expect.objectContaining({ timeSeconds: 7.125 }));
  analysis.setInterval({ min: 2, max: 4 });
  analysis.sync('other peer', { min: 20, max: 30 }, true);
  expect(analysis.getSnapshot()).toEqual({ linked: true, interval: null });
  expect(analysis.playback.getSnapshot()).toMatchObject({ timeSeconds: 30, followLive: true });
  analysis.seek(25); analysis.sync('other peer', { min: 20, max: 31 }, true);
  expect(analysis.playback.getSnapshot()).toMatchObject({ timeSeconds: 25, followLive: false });
  analysis.playback.follow(); expect(analysis.playback.getSnapshot().timeSeconds).toBe(31);
  analysis.dispose();
});
