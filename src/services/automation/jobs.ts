import { appendAppLog } from '../../store/useAppLogStore';
import type { AutomationTaskContext } from './types';

type IncompleteState = 'failed' | 'partial' | 'unconfirmed' | 'cancelled';
type JobState = 'running' | 'cancelling' | 'succeeded' | IncompleteState;

interface JobStatus {
  taskId: string;
  label: string;
  state: JobState;
  startedAtMs: number;
  updatedAtMs: number;
  cancellable: boolean;
  progress?: unknown;
  result?: unknown;
  error?: string;
}

interface Job {
  status: JobStatus;
  clientId: string;
  controller: AbortController;
  revoked: boolean;
}

const MAX_RETAINED_JOBS = 100;
const MAX_ACTIVE_JOBS = 16;
const MAX_ACTIVE_JOBS_PER_CLIENT = 4;
const jobs = new Map<string, Job>();

function isActive({ state }: JobStatus): boolean {
  return state === 'running' || state === 'cancelling';
}

function updateStatus(job: Job, changes: Partial<JobStatus>): void {
  job.status = { ...job.status, ...changes, updatedAtMs: Date.now() };
}

function pruneJobs(): void {
  if (jobs.size < MAX_RETAINED_JOBS) return;
  for (const [id, job] of jobs) {
    if (isActive(job.status)) continue;
    jobs.delete(id);
    if (jobs.size < MAX_RETAINED_JOBS) break;
  }
}

class IncompleteTask extends Error {
  readonly state: IncompleteState;
  readonly result: unknown;

  constructor(state: IncompleteState, result: unknown, message?: string) {
    super(message ?? '');
    this.state = state;
    this.result = result;
  }
}

export function finishIncompleteTask(state: IncompleteState, result: unknown, message?: string): never {
  throw new IncompleteTask(state, result, message);
}

export function startAutomationTask(
  client: { id: string; name: string; },
  label: string,
  work: (task: AutomationTaskContext) => Promise<unknown>,
  checkClient: () => Promise<void>,
): { taskId: string; state: 'running'; } {
  const active = Array.from(jobs.values()).filter(job => isActive(job.status));
  if (active.length >= MAX_ACTIVE_JOBS || active.filter(job => job.clientId === client.id).length >= MAX_ACTIVE_JOBS_PER_CLIENT) {
    throw new Error('Too many automation tasks are running. Check their status before starting another.');
  }

  pruneJobs();
  const taskId = crypto.randomUUID();
  const startedAtMs = Date.now();
  const controller = new AbortController();
  const signal = controller.signal;
  const job: Job = {
    status: { taskId, label, state: 'running', startedAtMs, updatedAtMs: startedAtMs, cancellable: true },
    clientId: client.id,
    controller,
    revoked: false,
  };
  jobs.set(taskId, job);

  async function run() {
    try {
      signal.throwIfAborted();
      const result = await work({
        taskId,
        signal,
        update: (progress) => updateStatus(job, { progress }),
        setCancellable: (cancellable) => {
          signal.throwIfAborted();
          if (cancellable && job.revoked) {
            requestTaskCancellation(job, 'MCP client access ended.');
            return;
          }
          updateStatus(job, { cancellable });
        },
        checkAccess: async () => {
          signal.throwIfAborted();
          await checkClient();
          signal.throwIfAborted();
        },
      });
      updateStatus(job, { state: 'succeeded', cancellable: false, result: result ?? null });
    } catch (caught) {
      if (caught instanceof IncompleteTask) {
        updateStatus(job, { state: caught.state, cancellable: false, result: caught.result, error: caught.message || undefined });
      } else {
        const state = signal.aborted ? 'cancelled' : 'failed';
        const error = caught instanceof Error ? caught.message : String(caught);
        updateStatus(job, { state, cancellable: false, error });
      }
    } finally {
      const { state } = job.status;
      appendAppLog({
        level: state === 'failed' || state === 'partial' || state === 'unconfirmed' ? 'warn' : 'info',
        scope: 'mcp',
        message: `${client.name}: ${label} — ${state} (${taskId})`,
      });
      if (job.revoked) jobs.delete(taskId);
    }
  }

  void run();
  return { taskId, state: 'running' };
}

function findJob(clientId: string, id: string): Job {
  const job = jobs.get(id);
  if (!job || job.revoked || job.clientId !== clientId) throw new Error('Automation task not found.');
  return job;
}

export function getTaskStatus(clientId: string, id: string): JobStatus {
  return findJob(clientId, id).status;
}

function requestTaskCancellation(job: Job, message: string): void {
  updateStatus(job, { state: 'cancelling', cancellable: false });
  job.controller.abort(new Error(message));
}

export function cancelTask(clientId: string, id: string): JobStatus {
  const job = findJob(clientId, id);
  if (isActive(job.status) && job.status.state !== 'cancelling') {
    if (!job.status.cancellable) throw new Error('This task cannot be cancelled at its current stage.');
    requestTaskCancellation(job, 'The MCP client requested cancellation.');
  }
  return job.status;
}

export function revokeClientTasks(clientId?: string): void {
  for (const [id, job] of jobs) {
    if (clientId !== undefined && job.clientId !== clientId) continue;
    job.revoked = true;
    if (isActive(job.status)) {
      if (job.status.cancellable) requestTaskCancellation(job, 'MCP client access ended.');
    } else {
      jobs.delete(id);
    }
  }
}

export function waitForDelay(delayMs: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const abort = () => {
      clearTimeout(timer);
      reject(signal?.reason);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', abort);
      resolve();
    }, delayMs);
    signal?.addEventListener('abort', abort, { once: true });
  });
}

export function waitForState<S, T>(
  store: { getState: () => S; subscribe: (listener: (state: S, previous: S) => void) => () => void; },
  read: (state: S) => T | undefined,
  signal: AbortSignal,
  timeoutMs = 30_000,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      unsubscribe();
    };
    const fail = (error: unknown) => {
      cleanup();
      reject(error);
    };
    const abort = () => fail(signal.reason);
    const evaluate = (state: S) => {
      try {
        const value = read(state);
        if (value !== undefined) {
          cleanup();
          resolve(value);
        }
      } catch (error) {
        fail(error);
      }
    };
    signal.throwIfAborted();
    const timer = setTimeout(() => fail(new Error('Timed out waiting for the application to confirm the result.')), timeoutMs);
    const unsubscribe = store.subscribe(evaluate);
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) {
      abort();
      return;
    }
    evaluate(store.getState());
  });
}
