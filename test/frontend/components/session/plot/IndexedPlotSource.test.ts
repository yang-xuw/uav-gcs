import { IndexedPlotSource } from '@src/components/session/plot/IndexedPlotSource';
import { buildIndexedTimeData } from '@src/components/session/indexedPlotData';
import type { SessionPlotQueryRequest, SessionPlotQueryResponse } from '@src/models/session';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const query = vi.hoisted(() => vi.fn());
vi.mock('@src/services/SessionBridge', () => ({ querySessionPlotData: query }));

const response: SessionPlotQueryResponse = {
  fullStartTimeUs: 0, fullEndTimeUs: 100_000_000,
  requestedStartTimeUs: 0, requestedEndTimeUs: 1_000_000, series: [],
};

beforeEach(() => { vi.useFakeTimers(); query.mockReset(); });
afterEach(() => vi.useRealTimers());

const exact: SessionPlotQueryResponse = {
  ...response, requestedEndTimeUs: 10_000_000,
  series: [{ channelKey: 'a', exact: true, totalSampleCount: 100, visibleSampleCount: 4, returnedSampleCount: 4,
    points: [0, 1_000_000, 1_000_000, 10_000_000].map(timestampUs => ({ timestampUs, value: timestampUs })) }],
};

it('reuses exact points and arrays for narrower views while updating visible counts', async () => {
  query.mockResolvedValue(exact);
  const publish = vi.fn();
  const receive = vi.fn();
  const source = new IndexedPlotSource(publish);
  source.query('log', ['a'], 600, { min: 0, max: 10 }, receive);
  await vi.advanceTimersByTimeAsync(16);
  const original = buildIndexedTimeData(receive.mock.calls[0][0], ['a']);
  for (let step = 0; step < 20; step++) source.query('log', ['a'], 1200, { min: 1, max: 2 }, receive);
  await vi.advanceTimersByTimeAsync(32);
  expect(query).toHaveBeenCalledOnce();
  const cached = receive.mock.calls.at(-1)![0] as SessionPlotQueryResponse;
  expect(cached.series[0].points).toBe(exact.series[0].points);
  expect(cached.series[0].visibleSampleCount).toBe(2);
  expect(buildIndexedTimeData(cached, ['a'])[1]).toBe(original[1]);
  expect(publish.mock.calls.at(-1)![0].loading).toBe(false);
});

it('does not use summary points as exact data or reuse a window outside its coverage', async () => {
  query.mockResolvedValueOnce({ ...exact, series: [{ ...exact.series[0], exact: false }] }).mockResolvedValue(exact);
  const source = new IndexedPlotSource(vi.fn());
  source.query('log', ['a'], 600, { min: 0, max: 10 }, vi.fn());
  await vi.advanceTimersByTimeAsync(16);
  source.query('log', ['a'], 600, { min: 1, max: 2 }, vi.fn());
  await vi.advanceTimersByTimeAsync(16);
  expect(query).toHaveBeenCalledTimes(2);
  source.query('log', ['a'], 600, { min: 9, max: 11 }, vi.fn());
  await vi.advanceTimersByTimeAsync(16);
  expect(query).toHaveBeenCalledTimes(3);
  source.query('log', ['a'], 600, null, vi.fn());
  await vi.advanceTimersByTimeAsync(16);
  expect(query).toHaveBeenCalledTimes(4);
});

it('discards an outstanding disk response after returning to a cached window', async () => {
  query.mockResolvedValueOnce(exact);
  const source = new IndexedPlotSource(vi.fn());
  source.query('log', ['a'], 600, { min: 0, max: 10 }, vi.fn());
  await vi.advanceTimersByTimeAsync(16);
  let finish!: (value: SessionPlotQueryResponse) => void;
  query.mockReturnValueOnce(new Promise<SessionPlotQueryResponse>(resolve => { finish = resolve; }));
  const late = vi.fn();
  source.query('log', ['a'], 600, { min: 20, max: 30 }, late);
  await vi.advanceTimersByTimeAsync(16);
  const cached = vi.fn();
  source.query('log', ['a'], 600, { min: 1, max: 2 }, cached);
  finish({ ...exact, requestedStartTimeUs: 20_000_000, requestedEndTimeUs: 30_000_000 });
  await vi.advanceTimersByTimeAsync(16);
  expect(cached).toHaveBeenCalledOnce();
  expect(late).not.toHaveBeenCalled();
  source.cancel(true);
  source.query('log', ['a'], 600, { min: 1, max: 2 }, cached);
  await vi.advanceTimersByTimeAsync(16);
  expect(query).toHaveBeenCalledTimes(3);
});

it('updates during continuous movement and never queues multiple native reads at once', async () => {
  let inFlight = 0;
  let maximum = 0;
  query.mockImplementation((request: SessionPlotQueryRequest) => new Promise(resolve => {
    maximum = Math.max(maximum, ++inFlight);
    setTimeout(() => {
      inFlight--;
      resolve({ ...response, requestedStartTimeUs: request.startTimeUs });
    }, 30);
  }));
  const publish = vi.fn();
  const receive = vi.fn();
  const source = new IndexedPlotSource(publish);
  for (let step = 0; step < 24; step++) {
    source.query('log', ['a'], 600, { min: step, max: step + 1 }, receive);
    await vi.advanceTimersByTimeAsync(8);
  }
  expect(receive.mock.calls.length).toBeGreaterThanOrEqual(3);
  expect(maximum).toBe(1);
  expect(query.mock.calls.length).toBeLessThan(24);
  await vi.advanceTimersByTimeAsync(100);
  expect(receive).toHaveBeenLastCalledWith(expect.objectContaining({ requestedStartTimeUs: 23_000_000 }), true);
  expect(publish.mock.calls.at(-1)?.[0].loading).toBe(false);
});

it('invalidates results when the selected channels change or the chart closes', async () => {
  let finish!: (value: SessionPlotQueryResponse) => void;
  query.mockReturnValueOnce(new Promise<SessionPlotQueryResponse>(resolve => { finish = resolve; }))
    .mockResolvedValue(response);
  const source = new IndexedPlotSource(vi.fn());
  const oldResult = vi.fn();
  const newResult = vi.fn();
  source.query('log', ['a'], 600, null, oldResult);
  await vi.advanceTimersByTimeAsync(16);
  source.query('log', ['b'], 600, null, newResult);
  finish(response);
  await vi.advanceTimersByTimeAsync(16);
  expect(oldResult).not.toHaveBeenCalled();
  expect(newResult).toHaveBeenCalledOnce();
  source.query('log', ['b'], 600, { min: 1, max: 2 }, newResult);
  source.cancel();
  await vi.advanceTimersByTimeAsync(32);
  expect(newResult).toHaveBeenCalledOnce();
});
