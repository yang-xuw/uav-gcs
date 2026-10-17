import { IndexedPlotSource } from '@src/components/session/plot/IndexedPlotSource';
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
