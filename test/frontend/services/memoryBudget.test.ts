import type { SessionDeliveryStats } from '@src/models/resources';
import { refreshMemoryBudget } from '@src/services/memoryBudget';
import { connectSession, disconnectSession } from '@src/services/sessionActions';
import { useMemoryBudget } from '@src/services/useMemoryBudget';
import { useSessionStore } from '@src/store/useSessionStore';
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const native = vi.hoisted(() => ({ stats: vi.fn(), connect: vi.fn(), disconnect: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ isTauri: () => true }));
vi.mock('@src/services/SessionBridge', () => ({
  sessionDeliveryStats: native.stats,
  connectSession: native.connect,
  disconnectSession: native.disconnect,
}));
const GIB = 1024 ** 3;
const reading = (): SessionDeliveryStats => ({
  inFlightEvents: 0, inFlightBytes: 0, maxInFlightBytes: 32 * 1024 ** 2,
  parserBytes: 0, maxParserBytes: 14 * GIB, cacheBudgetBytes: 14 * GIB, waits: 0,
  memory: {
    totalBytes: 32 * GIB,
    availableBytes: 24 * GIB,
    reserveBytes: 3.2 * GIB,
    dataBudgetBytes: 14 * GIB,
  },
});
beforeEach(() => {
  useSessionStore.setState(useSessionStore.getInitialState(), true);
  native.stats.mockReset().mockResolvedValue(reading());
  native.connect.mockReset().mockResolvedValue(undefined);
  native.disconnect.mockReset().mockResolvedValue(undefined);
});
afterEach(() => vi.useRealTimers());

describe('adaptive memory monitoring', () => {
  it('does not start a connection cancelled during the memory check', async () => {
    useSessionStore.getState().addSession({
      id: 's',
      name: 's',
      parser: { id: 'raw' },
      transport: { kind: 'tcp-client', host: 'localhost', port: 1 },
    });
    let resolve!: (stats: SessionDeliveryStats) => void;
    native.stats.mockReturnValue(new Promise<SessionDeliveryStats>(finish => { resolve = finish; }));
    const connecting = connectSession('s');
    await disconnectSession('s');
    resolve(reading());
    await connecting;
    expect(native.connect).not.toHaveBeenCalled();
    expect(useSessionStore.getState().sessionStatusById.s).toBe('idle');
  });
  it('uses the native growth budget instead of a fixed per-session ceiling', async () => {
    await refreshMemoryBudget(true);
    expect(native.stats).toHaveBeenCalledWith(0);
    expect(useSessionStore.getState().cacheBudgetBytes).toBe(14 * GIB);
    expect(useSessionStore.getState().resourceStats?.memory.totalBytes).toBe(32 * GIB);
  });

  it('preserves data accepted during a pending measurement and shares the request', async () => {
    let resolve!: (stats: SessionDeliveryStats) => void;
    native.stats.mockReturnValue(new Promise<SessionDeliveryStats>(finish => { resolve = finish; }));
    const first = refreshMemoryBudget();
    const second = refreshMemoryBudget();
    useSessionStore.setState({ cacheEstimatedBytes: 2 * GIB });
    resolve({ ...reading(), cacheBudgetBytes: GIB });
    await Promise.all([first, second]);
    expect(native.stats).toHaveBeenCalledTimes(1);
    expect(useSessionStore.getState().cacheBudgetBytes).toBe(2 * GIB);
  });

  it('refuses to start loading when only the system reserve remains', async () => {
    const low = reading();
    low.memory.availableBytes = GIB;
    low.cacheBudgetBytes = 0;
    native.stats.mockResolvedValue(low);
    await expect(refreshMemoryBudget(true)).rejects.toThrow('Not enough available memory');
    expect(useSessionStore.getState().cacheBudgetBytes).toBe(0);
  });

  it('keeps the last valid budget and reports a failed system reading', async () => {
    await refreshMemoryBudget();
    native.stats.mockResolvedValue({ ...reading(), cacheBudgetBytes: NaN });
    await expect(refreshMemoryBudget()).rejects.toThrow('valid system memory');
    expect(useSessionStore.getState().cacheBudgetBytes).toBe(14 * GIB);
    expect(useSessionStore.getState().memoryMonitorError).toContain('valid system memory');
  });

  it('monitors while diagnostics is closed and cancels its timer on unmount', async () => {
    vi.useFakeTimers();
    const { unmount } = renderHook(() => useMemoryBudget());
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(native.stats).toHaveBeenCalledTimes(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(native.stats).toHaveBeenCalledTimes(2);
    unmount();
    await vi.advanceTimersByTimeAsync(2000);
    expect(native.stats).toHaveBeenCalledTimes(2);
  });
});
