import { RawFrameBuffer } from '@src/data/RawFrameBuffer';
import { beforeEach, describe, expect, it } from 'vitest';
import type { RawFrameEvent, SessionConfig } from '@src/models/session';
import { useSessionStore } from '@src/store/useSessionStore';

function rawFrame(sessionId: string): RawFrameEvent {
  return {
    sessionId,
    frameId: '1',
    timestampMs: 1,
    direction: 'rx',
    sizeBytes: 1,
    textPreview: 'A',
    hexPreview: '41',
    truncated: false,
  };
}

function liveSession(id: string, parserId: string): SessionConfig {
  return {
    id,
    name: id,
    transport: { kind: 'serial', port: 'COM1', baudRate: 115200 },
    parser: { id: parserId },
  };
}

describe('terminal connection state', () => {
  beforeEach(() => {
    useSessionStore.setState({
      sessionsById: {
        terminal: liveSession('terminal', 'terminal'),
        raw: liveSession('raw', 'raw'),
      },
      rawFramesBySession: {
        terminal: RawFrameBuffer.empty.append([rawFrame('terminal')]),
        raw: RawFrameBuffer.empty.append([rawFrame('raw')]),
      },
      sessionStatusById: {},
    });
  });

  it('starts each terminal reconnection with a fresh byte stream', () => {
    useSessionStore.getState().applySessionStatus({
      sessionId: 'terminal',
      status: 'connecting',
    });

    expect(useSessionStore.getState().rawFramesBySession.terminal).toHaveLength(0);
  });

  it('keeps the existing raw-console reconnect history behavior', () => {
    useSessionStore.getState().applySessionStatus({
      sessionId: 'raw',
      status: 'connecting',
    });

    expect(useSessionStore.getState().rawFramesBySession.raw).toHaveLength(1);
  });
});

describe('session repeat send state', () => {
  beforeEach(() => {
    useSessionStore.setState({
      sessionsById: { 'session-a': liveSession('session-a', 'mavlink') },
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

describe('MAVLink autopilot version state', () => {
  beforeEach(() => {
    useSessionStore.setState({
      sessionsById: { 'session-a': liveSession('session-a', 'mavlink') },
      mavlinkAutopilotVersionsBySession: {},
    });
  });

  it('keeps firmware versions isolated by peer and target', () => {
    const store = useSessionStore.getState();
    store.applyMavlinkAutopilotVersions([
      {
        sessionId: 'session-a',
        peerId: 'peer-a',
        systemId: 1,
        componentId: 1,
        flightSwVersion: 0x010f04c0,
        major: 1,
        minor: 15,
        patch: 4,
        versionType: 192,
        vendorId: 0,
        productId: 0,
        timestampMs: 100,
      },
      {
        sessionId: 'session-a',
        peerId: 'peer-b',
        systemId: 1,
        componentId: 1,
        flightSwVersion: 0x011000c0,
        major: 1,
        minor: 16,
        patch: 0,
        versionType: 192,
        vendorId: 0,
        productId: 0,
        timestampMs: 101,
      },
    ]);

    const versions = useSessionStore.getState().mavlinkAutopilotVersionsBySession['session-a'];
    expect(Object.values(versions)).toHaveLength(2);
    expect(versions['peer-a:1/1'].minor).toBe(15);
    expect(versions['peer-b:1/1'].minor).toBe(16);
  });
});
