import { beforeEach, describe, expect, it } from 'vitest';
import { useSessionStore } from './useSessionStore';

describe('session repeat send state', () => {
  beforeEach(() => {
    useSessionStore.setState({
      repeatSendBySession: {},
      workspaceErrorsBySession: {},
      sessionStatusById: {},
    });
  });

  it('retains active progress until the backend reports completion', () => {
    const store = useSessionStore.getState();
    store.applySessionRepeatSend({
      sessionId: 'session-a',
      runId: 7,
      status: 'started',
      sentCount: 0,
      totalCount: 100,
    });
    store.applySessionRepeatSend({
      sessionId: 'session-a',
      runId: 7,
      status: 'progress',
      sentCount: 42,
      totalCount: 100,
    });

    expect(useSessionStore.getState().repeatSendBySession['session-a']).toMatchObject({
      runId: 7,
      sentCount: 42,
      totalCount: 100,
    });

    store.applySessionRepeatSend({
      sessionId: 'session-a',
      runId: 7,
      status: 'complete',
      sentCount: 100,
      totalCount: 100,
    });
    expect(useSessionStore.getState().repeatSendBySession['session-a']).toBeUndefined();
  });

  it('does not let a stale terminal event clear a newer run', () => {
    const store = useSessionStore.getState();
    store.applySessionRepeatSend({
      sessionId: 'session-a',
      runId: 8,
      status: 'started',
      sentCount: 0,
    });
    store.applySessionRepeatSend({
      sessionId: 'session-a',
      runId: 7,
      status: 'stopped',
      sentCount: 12,
    });

    expect(useSessionStore.getState().repeatSendBySession['session-a']?.runId).toBe(8);
  });

  it('clears the run and exposes backend failures in the session workspace', () => {
    const store = useSessionStore.getState();
    store.applySessionRepeatSend({
      sessionId: 'session-a',
      runId: 9,
      status: 'started',
      sentCount: 0,
    });
    store.applySessionRepeatSend({
      sessionId: 'session-a',
      runId: 9,
      status: 'error',
      sentCount: 3,
      message: 'transport closed',
    });

    const state = useSessionStore.getState();
    expect(state.repeatSendBySession['session-a']).toBeUndefined();
    expect(state.workspaceErrorsBySession['session-a']).toBe('transport closed');
  });
});

