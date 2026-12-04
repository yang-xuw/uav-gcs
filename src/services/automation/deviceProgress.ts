import type { SessionState } from '../../store/session/types';
import { useSessionStore } from '../../store/useSessionStore';
import { finishIncompleteTask, waitForState } from './jobs';
import type { AutomationTaskContext } from './types';

/** Observe native operations until a terminal event, including after requesting worker cancellation. */
export async function trackDeviceOperation<T>(
  task: AutomationTaskContext,
  read: (state: SessionState) => { progress: T; active: boolean; } | undefined,
  inactivityMs: number,
  cancel?: () => Promise<void>,
): Promise<T> {
  const observer = new AbortController();
  let last: T | undefined;
  let active = false;
  let cancellationSubmitted = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const waitForProgress = () => {
    clearTimeout(timer);
    timer = setTimeout(() => observer.abort(new Error('No device progress was reported before the timeout.')), inactivityMs);
  };
  const requestCancellation = () => {
    if (!cancel || !active || cancellationSubmitted || !task.signal.aborted) return;
    cancellationSubmitted = true;
    void cancel().catch(error => task.update({ progress: last, cancellationError: String(error) }));
  };
  try {
    if (cancel) {
      task.signal.addEventListener('abort', requestCancellation, { once: true });
      task.setCancellable(true);
    }
    waitForProgress();
    return await waitForState(useSessionStore, state => {
      const status = read(state);
      if (!status) return;
      active = status.active;
      if (status.progress !== last) {
        task.update(status.progress);
        waitForProgress();
      }
      last = status.progress;
      if (!active) return status.progress;
      requestCancellation();
    }, observer.signal, 2_147_483_647);
  } catch (error) {
    finishIncompleteTask('unconfirmed', last ?? null, error instanceof Error ? error.message : String(error));
  } finally {
    clearTimeout(timer);
    task.signal.removeEventListener('abort', requestCancellation);
  }
}
