import { afterEach, describe, expect, it, vi } from 'vitest';
import { requestConfirmation, settleConfirmation, useConfirmDialogStore } from '@src/store/useConfirmDialogStore';
import {
  cancelTask, finishIncompleteTask, getTaskStatus, revokeClientTasks, startAutomationTask, waitForState,
} from '@src/services/automation/jobs';

const client = { id: 'local-client', name: 'Local client' };
const checkClient = () => Promise.resolve();

afterEach(() => {
  revokeClientTasks();
  if (useConfirmDialogStore.getState().current) settleConfirmation(false);
});

describe('automation tasks', () => {
  it('runs authorized work while an unrelated local confirmation is open', async () => {
    const local = requestConfirmation({ title: 'Local action', message: 'Proceed?' });
    const apply = vi.fn(() => 'verified');
    const { taskId } = startAutomationTask(client, 'Apply parameters', async task => {
      await task.checkAccess();
      return apply();
    }, checkClient);
    expect(() => cancelTask('different-client', taskId)).toThrow('not found');
    await vi.waitFor(() => expect(getTaskStatus(client.id, taskId)).toMatchObject({
      state: 'succeeded', result: 'verified', cancellable: false,
    }));
    expect(useConfirmDialogStore.getState().current?.title).toBe('Local action');
    settleConfirmation(true);
    await expect(local).resolves.toBe(true);
    expect(useConfirmDialogStore.getState().current).toBeNull();
  });

  it('honors cancellation while client access is being checked', async () => {
    const access = new EventTarget();
    const checking = new Promise<void>(resolve => access.addEventListener('checked', () => resolve(), { once: true }));
    const apply = vi.fn();
    const { taskId } = startAutomationTask(client, 'Apply parameters', async task => {
      await task.checkAccess();
      apply();
    }, () => checking);
    expect(getTaskStatus(client.id, taskId)).toMatchObject({ state: 'running', cancellable: true });
    cancelTask(client.id, taskId);
    access.dispatchEvent(new Event('checked'));
    await vi.waitFor(() => expect(getTaskStatus(client.id, taskId).state).toBe('cancelled'));
    expect(apply).not.toHaveBeenCalled();
  });

  it('fails before applying the action if client access has ended', async () => {
    const authorize = vi.fn().mockRejectedValue(new Error('Access ended.'));
    const apply = vi.fn();
    const { taskId } = startAutomationTask(client, 'Apply parameters', async task => {
      await task.checkAccess();
      apply();
    }, authorize);
    await vi.waitFor(() => expect(getTaskStatus(client.id, taskId)).toMatchObject({
      state: 'failed', error: 'Access ended.',
    }));
    expect(apply).not.toHaveBeenCalled();
  });

  it('preserves verified partial results as a distinct task outcome', async () => {
    const { taskId } = startAutomationTask(client, 'Apply parameters', async () => {
      finishIncompleteTask('partial', { saved: ['TEST_A'], unconfirmed: ['TEST_B'] });
    }, checkClient);
    await vi.waitFor(() => expect(getTaskStatus(client.id, taskId)).toMatchObject({
      state: 'partial', result: { saved: ['TEST_A'], unconfirmed: ['TEST_B'] }, cancellable: false,
    }));
  });

  it('cancels a revoked task when its worker enters a cancellable stage', async () => {
    const nextStage = new EventTarget();
    const stopWorker = vi.fn();
    const { taskId } = startAutomationTask(client, 'Download log', async task => {
      task.setCancellable(false);
      await new Promise<void>(resolve => nextStage.addEventListener('ready', () => resolve(), { once: true }));
      task.signal.addEventListener('abort', stopWorker, { once: true });
      task.setCancellable(true);
      task.signal.throwIfAborted();
    }, checkClient);
    expect(getTaskStatus(client.id, taskId).cancellable).toBe(false);
    revokeClientTasks(client.id);
    expect(stopWorker).not.toHaveBeenCalled();
    nextStage.dispatchEvent(new Event('ready'));
    await vi.waitFor(() => expect(stopWorker).toHaveBeenCalledOnce());
    expect(() => getTaskStatus(client.id, taskId)).toThrow('not found');
  });
});

describe('waitForState', () => {
  it('unsubscribes on cancellation', async () => {
    const unsubscribe = vi.fn();
    const store = { getState: () => 'loading', subscribe: () => unsubscribe };
    const controller = new AbortController();
    const result = waitForState(store, state => state === 'ready' ? state : undefined, controller.signal);
    controller.abort(new Error('Stopped'));
    await expect(result).rejects.toThrow('Stopped');
    expect(unsubscribe).toHaveBeenCalledOnce();
  });
});
