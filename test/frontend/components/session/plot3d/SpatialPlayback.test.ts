import { describe, expect, it, vi } from 'vitest';
import { SpatialPlayback, type PlaybackClock } from '@src/components/session/plot3d/SpatialPlayback';
import { defaultSpatialConfig } from '@src/components/session/plot3d/config';

function fixture(live = false) {
  let now = 0, id = 0;
  const pending = new Map<number, (time: number) => void>();
  const clock: PlaybackClock = { now: () => now, request: callback => { pending.set(++id, callback); return id; }, cancel: key => { pending.delete(key); } };
  const player = new SpatialPlayback(clock), render = vi.fn(), save = vi.fn();
  player.setCallbacks(render, save);
  const config = defaultSpatialConfig(live);
  player.sync('source', { min: 100, max: 110 }, config, live);
  const advance = (ms: number) => { now += ms; const callbacks = [...pending.values()]; pending.clear(); callbacks.forEach(callback => callback(now)); };
  return { player, render, save, pending, advance, config };
}

describe('3D playback', () => {
  it('uses wall-clock speed, pauses on scrubbing and paints the selected instant immediately', () => {
    const { player, render, save, advance, pending } = fixture();
    player.play(); advance(1234);
    expect(player.getSnapshot().timeSeconds).toBeCloseTo(101.234);
    expect(save).toHaveBeenCalledTimes(1); // no store updates during each animation frame
    player.setSpeed(2); advance(1000);
    expect(player.getSnapshot().timeSeconds).toBeCloseTo(103.234);
    player.seek(107.5);
    expect(render).toHaveBeenLastCalledWith(107.5, false);
    expect(player.getSnapshot().playing).toBe(false);
    expect(pending.size).toBe(0);
    advance(5000);
    expect(player.getSnapshot().timeSeconds).toBe(107.5);
    player.commit(); expect(save).toHaveBeenLastCalledWith(expect.objectContaining({ timeSeconds: 107.5, followLive: false }));
  });
  it('stops exactly at the log end, and playing again restarts the log', () => {
    const { player, advance, pending } = fixture();
    player.seek(109); player.play(); advance(3000);
    expect(player.getSnapshot()).toMatchObject({ timeSeconds: 110, playing: false, followLive: false });
    expect(pending.size).toBe(0);
    player.play(); expect(player.getSnapshot().timeSeconds).toBe(100);
    player.dispose(); expect(pending.size).toBe(0);
  });
  it('follows new live data, preserves historical playback on append, and clamps after retention', () => {
    const { player, config } = fixture(true);
    expect(player.getSnapshot()).toMatchObject({ timeSeconds: 110, followLive: true });
    player.sync('source', { min: 100, max: 111 }, config, true);
    expect(player.getSnapshot().timeSeconds).toBe(111);
    player.seek(103);
    player.sync('source', { min: 100, max: 112 }, config, true);
    expect(player.getSnapshot()).toMatchObject({ timeSeconds: 103, followLive: false });
    player.sync('source', { min: 105, max: 113 }, config, true);
    expect(player.getSnapshot().timeSeconds).toBe(105);
    player.follow(); expect(player.getSnapshot()).toMatchObject({ timeSeconds: 113, followLive: true });
  });
  it('returns to the live head at the end and cancels playback when the source changes', () => {
    const { player, advance, config, pending } = fixture(true);
    player.seek(109); player.play(); advance(2000);
    expect(player.getSnapshot()).toMatchObject({ timeSeconds: 110, followLive: true, playing: false });
    player.play();
    player.sync('replacement', null, config, true);
    expect(pending.size).toBe(0);
    expect(player.getSnapshot()).toMatchObject({ timeSeconds: null, playing: false });
    player.sync('replacement', { min: 0, max: 5 }, config, true);
    expect(player.getSnapshot().timeSeconds).toBe(5);
  });
  it('restores a saved cursor without resuming playback, including a single-frame source', () => {
    const { player, config, pending } = fixture();
    player.sync('other', { min: 100, max: 110 }, { ...config, timeSeconds: 105, speed: 4 }, false);
    expect(player.getSnapshot()).toMatchObject({ timeSeconds: 105, speed: 4, playing: false });
    player.sync('single', { min: 2, max: 2 }, { ...config, timeSeconds: 500 }, false);
    player.play();
    expect(player.getSnapshot().timeSeconds).toBe(2);
    expect(pending.size).toBe(0);
  });
});
