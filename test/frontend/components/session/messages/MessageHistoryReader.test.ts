import { MessageHistoryReader } from '@src/components/session/messages/MessageHistoryReader';
import type { SessionMessageQueryResponse } from '@src/models/session';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const query = vi.hoisted(() => vi.fn());
vi.mock('@src/services/SessionBridge', () => ({ querySessionMessage: query }));
const request = (timestampUs: number) => ({ sessionId: 's', generation: 1, messageKey: 'sensor', timestampUs });
const response = { timestampUs: 1 } as SessionMessageQueryResponse;
beforeEach(() => { vi.useFakeTimers(); query.mockReset(); });
afterEach(() => vi.useRealTimers());

it('keeps delivering records during continuous dragging without waiting for input to stop', async () => {
  query.mockResolvedValue(response);
  const reader = new MessageHistoryReader();
  const complete = vi.fn();
  for (let index = 0; index < 20; index++) {
    reader.request(request(index), complete);
    await vi.advanceTimersByTimeAsync(8);
  }
  expect(complete.mock.calls.length).toBeGreaterThanOrEqual(5);
});

it('coalesces dragging and keeps only the newest request while a read is in flight', async () => {
  let resolve!: (value: SessionMessageQueryResponse) => void;
  query.mockReturnValueOnce(new Promise<SessionMessageQueryResponse>(done => { resolve = done; })).mockResolvedValue(response);
  const reader = new MessageHistoryReader(); const complete = vi.fn();
  reader.request(request(1), complete);
  reader.request(request(2), complete);
  await vi.advanceTimersByTimeAsync(16);
  expect(query).toHaveBeenCalledTimes(1);
  expect(query.mock.calls[0][0].timestampUs).toBe(2);
  reader.request(request(3), complete); await vi.advanceTimersByTimeAsync(16);
  reader.request(request(4), complete); await vi.advanceTimersByTimeAsync(16);
  expect(query).toHaveBeenCalledTimes(1);
  resolve(response); await vi.advanceTimersByTimeAsync(0);
  expect(complete).toHaveBeenCalledWith({ data: response }, false);
  await vi.advanceTimersByTimeAsync(16);
  expect(query).toHaveBeenCalledTimes(2);
  expect(query.mock.calls[1][0].timestampUs).toBe(4);
  expect(complete).toHaveBeenCalledTimes(2);
  expect(complete).toHaveBeenLastCalledWith({ data: response }, true);
});

it('cancels timers and ignores late failures after switching source or unmounting', async () => {
  const reader = new MessageHistoryReader(); const complete = vi.fn();
  reader.request(request(1), complete); reader.cancel();
  await vi.advanceTimersByTimeAsync(70); expect(query).not.toHaveBeenCalled();
  let reject!: (reason: Error) => void;
  query.mockReturnValueOnce(new Promise((_, fail) => { reject = fail; }));
  reader.request(request(2), complete);
  await vi.advanceTimersByTimeAsync(16); reader.cancel();
  reject(new Error('old file closed')); await vi.advanceTimersByTimeAsync(0);
  expect(complete).not.toHaveBeenCalled();
  query.mockResolvedValueOnce(response);
  reader.request({ ...request(3), generation: 2 }, complete);
  await vi.advanceTimersByTimeAsync(70);
  expect(complete).toHaveBeenCalledWith({ data: response }, true);
});

it('discards a response from an old log generation before reading the new source', async () => {
  let resolve!: (value: SessionMessageQueryResponse) => void;
  query.mockReturnValueOnce(new Promise<SessionMessageQueryResponse>(done => { resolve = done; })).mockResolvedValue(response);
  const reader = new MessageHistoryReader();
  const oldResult = vi.fn();
  const newResult = vi.fn();
  reader.request(request(1), oldResult);
  await vi.advanceTimersByTimeAsync(16);
  reader.request({ ...request(2), generation: 2 }, newResult);
  resolve(response);
  await vi.advanceTimersByTimeAsync(16);
  expect(oldResult).not.toHaveBeenCalled();
  expect(newResult).toHaveBeenCalledWith({ data: response }, true);
});
