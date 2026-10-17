import { installPlotInteractions } from '@src/components/session/plot/interactions';
import { fireEvent } from '@testing-library/react';
import type uPlot from 'uplot';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

let frames: Map<number, FrameRequestCallback>;
beforeEach(() => {
  frames = new Map();
  let id = 0;
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { frames.set(++id, callback); return id; });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id));
});
afterEach(() => vi.unstubAllGlobals());

function chart() {
  const wrapper = document.createElement('div');
  const over = document.createElement('div');
  wrapper.appendChild(over);
  Object.defineProperties(over, { clientWidth: { value: 100 }, clientHeight: { value: 100 } });
  over.getBoundingClientRect = () => ({ left: 0, top: 0, right: 100, bottom: 100, width: 100, height: 100 }) as DOMRect;
  const plot = { over, scales: { x: { min: 0, max: 100 }, y: { min: 0, max: 100 } },
    posToVal: (position: number) => position } as unknown as uPlot;
  const apply = vi.fn((_plot, x, y) => {
    if (x) plot.scales.x = x;
    if (y) plot.scales.y = y;
  });
  const interactions = installPlotInteractions(plot, wrapper, {
    state: () => ({ customX: '', paused: true, yMode: 'auto', dragMode: 'pan' }),
    trackXRangeInteraction: vi.fn(), followXWindow: vi.fn(), onPointerInside: vi.fn(),
    applyScaleRanges: apply, updateCursorOverlay: vi.fn(),
  });
  const flush = () => { const pending = [...frames.values()]; frames.clear(); pending.forEach(callback => callback(0)); };
  return { wrapper, over, apply, interactions, flush };
}

it('combines wheel input into one redraw per frame without losing accumulated zoom', () => {
  const { wrapper, apply, interactions, flush } = chart();
  for (let i = 0; i < 12; i++) fireEvent.wheel(wrapper, { deltaY: -100, clientX: 50, clientY: 50 });
  expect(apply).not.toHaveBeenCalled();
  expect(frames.size).toBe(1);
  flush();
  expect(apply).toHaveBeenCalledOnce();
  const range = apply.mock.calls[0][1];
  expect(range.max - range.min).toBeCloseTo(100 * 0.85 ** 12, 9);
  expect((range.max + range.min) / 2).toBeCloseTo(50, 9);
  interactions.dispose();
});

it('accumulates pan movement and cancels unfinished gestures on reset or teardown', () => {
  const { wrapper, over, apply, interactions, flush } = chart();
  fireEvent.mouseDown(over, { button: 0, clientX: 40, clientY: 50 });
  fireEvent.mouseMove(window, { clientX: 50, clientY: 50 });
  fireEvent.mouseMove(window, { clientX: 60, clientY: 50 });
  fireEvent.mouseUp(window);
  flush();
  expect(apply).toHaveBeenLastCalledWith(expect.anything(), { min: -20, max: 80 }, null);
  fireEvent.wheel(wrapper, { deltaY: -100, clientX: 50, clientY: 50 });
  interactions.cancelPending();
  flush();
  expect(apply).toHaveBeenCalledOnce();
  fireEvent.wheel(wrapper, { deltaY: -100, clientX: 50, clientY: 50 });
  interactions.dispose();
  flush();
  expect(frames.size).toBe(0);
  expect(apply).toHaveBeenCalledOnce();
});
