import { fireEvent } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import type uPlot from 'uplot';
import { AnalysisOverlay } from '@src/components/session/analysis/AnalysisOverlay';
import { DEFAULT_ANALYSIS, SessionAnalysis } from '@src/components/session/analysis/SessionAnalysis';

function markerFixture() {
  const analysis = new SessionAnalysis({ ...DEFAULT_ANALYSIS, linked: true });
  analysis.sync('file', { min: 0, max: 10 }, false);
  analysis.seek(4); analysis.setInterval({ min: 2, max: 8 });
  const over = document.createElement('div'); document.body.append(over);
  Object.defineProperty(over, 'clientWidth', { value: 100 });
  over.getBoundingClientRect = () => ({ x: 0, y: 0, left: 0, top: 0, right: 100, bottom: 100, width: 100, height: 100, toJSON: () => {} });
  const nativeDrag = vi.fn(); over.addEventListener('mousedown', nativeDrag);
  const plot = { over, scales: { x: { min: 0, max: 10 } }, valToPos: (value: number) => value * 10, posToVal: (pixel: number) => pixel / 10 } as unknown as uPlot;
  const select = vi.fn();
  const overlay = new AnalysisOverlay(plot, { analysis, state: () => ({ customX: false, measuring: false, interval: null }), select, reveal: vi.fn() });
  const marker = (name: string) => over.querySelector<HTMLButtonElement>(`[aria-label="${name}"]`)!;
  return { analysis, marker, select, nativeDrag, dispose: () => { overlay.dispose(); analysis.dispose(); over.remove(); } };
}

it.each([
  ['Time cursor', 40], ['Interval start', 20], ['Interval end', 80],
] as const)('drags %s from the line body without jumping to the grab position or panning', (name, x) => {
  const { analysis, marker, select, nativeDrag, dispose } = markerFixture();
  const button = marker(name);
  fireEvent.mouseDown(button, { button: 0, clientX: x + 5, clientY: 80 });
  fireEvent.mouseMove(window, { clientX: x + 5, clientY: 85 });
  expect(analysis.playback.getSnapshot().timeSeconds).toBe(4);
  expect(analysis.getSnapshot().interval).toEqual({ min: 2, max: 8 });
  fireEvent.mouseMove(window, { clientX: x + 15, clientY: 85 });
  fireEvent.mouseUp(window, { clientX: x + 15, clientY: 85 });
  expect(nativeDrag).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(button);
  if (name === 'Time cursor') {
    expect(analysis.playback.getSnapshot().timeSeconds).toBe(5);
    expect(select).not.toHaveBeenCalled();
    fireEvent.keyDown(button, { key: 'ArrowRight' });
    expect(analysis.playback.getSnapshot().timeSeconds).toBeCloseTo(5.1);
  } else {
    const expected = name === 'Interval start' ? { min: 3, max: 8 } : { min: 2, max: 9 };
    expect(analysis.getSnapshot().interval).toEqual(expected);
    expect(select).toHaveBeenLastCalledWith(expected);
    expect(analysis.playback.getSnapshot().timeSeconds).toBe(4);
  }
  dispose();
});

it('picks the nearest overlapping line while keeping each tag independently draggable', () => {
  const { analysis, marker, nativeDrag, dispose } = markerFixture();
  analysis.setInterval({ min: 4.4, max: 8 });
  fireEvent.mouseDown(marker('Interval start'), { button: 0, clientX: 41, clientY: 80 });
  fireEvent.mouseMove(window, { clientX: 51, clientY: 80 });
  fireEvent.mouseUp(window, { clientX: 51, clientY: 80 });
  expect(analysis.playback.getSnapshot().timeSeconds).toBe(5);
  expect(analysis.getSnapshot().interval?.min).toBe(4.4);
  expect(document.activeElement).toBe(marker('Time cursor'));
  const tag = marker('Interval start').querySelector('.plot-analysis-marker-tag')!;
  fireEvent.mouseDown(tag, { button: 0, clientX: 49, clientY: 30 });
  fireEvent.mouseMove(window, { clientX: 59, clientY: 30 });
  fireEvent.mouseUp(window, { clientX: 59, clientY: 30 });
  expect(analysis.getSnapshot().interval?.min).toBeCloseTo(5.4);
  expect(analysis.playback.getSnapshot().timeSeconds).toBe(5);
  expect(nativeDrag).not.toHaveBeenCalled();
  dispose();
});

it('holds the selected instant as soon as the time line is grabbed during playback', () => {
  const { analysis, marker, dispose } = markerFixture();
  analysis.playback.play();
  fireEvent.mouseDown(marker('Time cursor'), { button: 0, clientX: 45, clientY: 80 });
  expect(analysis.playback.getSnapshot()).toMatchObject({ timeSeconds: 4, playing: false, followLive: false });
  fireEvent.mouseUp(window, { clientX: 45, clientY: 80 });
  dispose();
});

it('distinguishes clicks from pan gestures and measures an interval without invoking pan/zoom', () => {
  const analysis = new SessionAnalysis({ ...DEFAULT_ANALYSIS, linked: true });
  analysis.sync('file', { min: 0, max: 10 }, false);
  const over = document.createElement('div'); document.body.append(over);
  Object.defineProperty(over, 'clientWidth', { value: 100 });
  over.getBoundingClientRect = () => ({ x: 0, y: 0, left: 0, top: 0, right: 100, bottom: 100, width: 100, height: 100, toJSON: () => {} });
  const nativeDrag = vi.fn(); over.addEventListener('mousedown', nativeDrag);
  const plot = { over, scales: { x: { min: 0, max: 10 } }, valToPos: (value: number) => value * 10, posToVal: (pixel: number) => pixel / 10 } as unknown as uPlot;
  let measuring = false;
  const select = vi.fn(), overlay = new AnalysisOverlay(plot, { analysis,
    state: () => ({ customX: false, measuring, interval: null }), select, reveal: vi.fn() });
  fireEvent.mouseDown(over, { button: 0, clientX: 25 }); fireEvent.mouseUp(window, { clientX: 25 });
  expect(analysis.playback.getSnapshot().timeSeconds).toBe(2.5);
  fireEvent.mouseDown(over, { button: 0, clientX: 25 }); fireEvent.mouseMove(window, { clientX: 40 }); fireEvent.mouseUp(window, { clientX: 40 });
  expect(analysis.playback.getSnapshot().timeSeconds).toBe(2.5);
  const before = nativeDrag.mock.calls.length;
  measuring = true;
  fireEvent.mouseDown(over, { button: 0, clientX: 60 }); fireEvent.mouseMove(window, { clientX: 20 }); fireEvent.mouseUp(window, { clientX: 20 });
  expect(select).toHaveBeenLastCalledWith({ min: 2, max: 6 });
  expect(nativeDrag).toHaveBeenCalledTimes(before);
  expect(analysis.getSnapshot().interval).toEqual({ min: 2, max: 6 });
  fireEvent.mouseDown(over, { button: 0, clientX: 30 }); fireEvent.mouseMove(window, { clientX: 80 });
  measuring = false; overlay.refresh(); fireEvent.mouseUp(window, { clientX: 80 });
  expect(select).toHaveBeenCalledOnce();
  expect(analysis.getSnapshot().interval).toEqual({ min: 2, max: 6 });
  overlay.dispose(); analysis.dispose(); over.remove();
});
