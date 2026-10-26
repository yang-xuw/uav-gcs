import { act, renderHook } from '@testing-library/react';
import { StrictMode } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useActuatorPreview } from '@src/components/session/mavlink/hammer/actuators/useActuatorPreview';
import { actuatorConfiguration } from '@src/services/mavlink/hammer/actuators/configuration';
import { resolveActuatorLayout } from '@src/services/mavlink/hammer/actuators/kinematics';
import type { ActuatorConfiguration } from '@src/models/mavlink/hammer/actuators';
import { actuatorValues } from '../../../../../fixtures/actuators';

let nextId = 0, now = 100;
const pending = new Map<number, FrameRequestCallback>();
beforeEach(() => {
  nextId = 0; now = 100; pending.clear();
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  vi.stubGlobal('requestAnimationFrame', vi.fn((callback: FrameRequestCallback) => { const id = ++nextId; pending.set(id, callback); return id; }));
  vi.stubGlobal('cancelAnimationFrame', vi.fn((id: number) => { pending.delete(id); }));
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });
function tick(timestamp: number) {
  now = timestamp + 2; // A frame timestamp can precede performance.now() when React commits effects.
  const callbacks = [...pending.values()]; pending.clear();
  act(() => callbacks.forEach(callback => callback(timestamp)));
}
function configuration(): ActuatorConfiguration {
  const config = actuatorConfiguration(actuatorValues());
  config.servos = config.servos.map(servo => ({ ...servo, rate: 100 }));
  return config;
}

it.each([99, 100])('continues after a zero-duration first frame (%s) and reaches the target without another input', timestamp => {
  const config = configuration(), targets = { 0: 30 };
  const { result, unmount } = renderHook(() => useActuatorPreview(config, targets));
  tick(timestamp);
  expect(pending.size).toBe(1);
  tick(timestamp + 20);
  expect(result.current[0]).toBeGreaterThan(0);
  for (let time = timestamp + 40; time <= timestamp + 400; time += 20) tick(time);
  expect(result.current[0]).toBeCloseTo(30, 8);
  expect(pending.size).toBe(0);
  const direction = resolveActuatorLayout(config, result.current).motors[0].direction;
  expect(direction[1]).toBeCloseTo(-.5, 8); expect(direction[2]).toBeCloseTo(Math.sqrt(.75), 8);
  unmount(); expect(pending.size).toBe(0);
});

it('keeps one animation clock during rapid slider changes and parameter refreshes', () => {
  const config = configuration();
  const { result, rerender, unmount } = renderHook(({ config, targets }) => useActuatorPreview(config, targets), {
    initialProps: { config, targets: { 0: 60 } },
  });
  tick(100);
  for (let index = 1; index <= 5; index++) {
    const queued = [...pending.keys()];
    act(() => rerender({ config: { ...config, servos: config.servos.map(servo => ({ ...servo })) }, targets: { 0: 60 + index } }));
    expect([...pending.keys()]).toEqual(queued);
    tick(100 + index * 20);
    expect(result.current[0]).toBeCloseTo(index * 2, 8);
  }
  for (let time = 220; time <= 820; time += 20) tick(time);
  expect(result.current[0]).toBeCloseTo(65, 8);
  expect(pending.size).toBe(0);
  unmount();
});

it('can reverse and reset all servo previews while retaining independent servo targets', () => {
  const config = configuration();
  const targets: Record<number, number> = { 0: 30, 1: -20 };
  const { result, rerender, unmount } = renderHook(({ targets }: { targets: Record<number, number> }) => useActuatorPreview(config, targets), {
    initialProps: { targets },
  });
  tick(100); tick(200);
  expect(result.current[0]).toBeCloseTo(10); expect(result.current[1]).toBeCloseTo(-10);
  rerender({ targets: { 0: -30, 1: -20 } }); tick(300);
  expect(result.current[0]).toBeCloseTo(0); expect(result.current[1]).toBeCloseTo(-20);
  for (let time = 400; time <= 700; time += 100) tick(time);
  expect(result.current[0]).toBe(-30);
  rerender({ targets: {} });
  for (let time = 800; time <= 1200; time += 100) tick(time);
  expect(result.current[0]).toBe(0); expect(result.current[1]).toBe(0);
  expect(pending.size).toBe(0); unmount();
});

it('handles unlimited rate and trim saturation, and cancels active work when unmounted', () => {
  const config = configuration(); config.servos[0] = { ...config.servos[0], trim: 10, rate: 0 };
  const { result, rerender, unmount } = renderHook(({ targets }) => useActuatorPreview(config, targets), {
    initialProps: { targets: { 0: 90, 1: 90 } },
  });
  tick(100);
  expect(result.current[0]).toBe(80); expect(pending.size).toBe(1);
  rerender({ targets: { 0: -90, 1: 90 } }); tick(120);
  expect(result.current[0]).toBe(-90);
  unmount(); expect(pending.size).toBe(0);
});

it('survives StrictMode effect replay without duplicate loops or stale frames after leaving the page', () => {
  const config = configuration(), targets = { 0: 30 };
  const { result, unmount } = renderHook(() => useActuatorPreview(config, targets), { wrapper: StrictMode });
  expect(pending.size).toBe(1);
  tick(100); tick(200);
  expect(result.current[0]).toBeCloseTo(10);
  expect(pending.size).toBe(1);
  unmount(); expect(pending.size).toBe(0);
});

it('keeps the slew state progressing through trim saturation and reverses after input stops', () => {
  const config = configuration(); config.servos[0] = { ...config.servos[0], trim: 10 };
  const { result, rerender, unmount } = renderHook(({ targets }) => useActuatorPreview(config, targets), { initialProps: { targets: { 0: 90 } } });
  for (let time = 100; time <= 1000; time += 100) tick(time);
  expect(result.current[0]).toBe(80); expect(pending.size).toBe(0);
  rerender({ targets: { 0: 0 } }); tick(1100); tick(1200);
  expect(result.current[0]).toBe(80); expect(pending.size).toBe(1);
  tick(1300); expect(result.current[0]).toBe(70);
  for (let time = 1400; time <= 2100; time += 100) tick(time);
  expect(result.current[0]).toBe(0); expect(pending.size).toBe(0); unmount();
});
