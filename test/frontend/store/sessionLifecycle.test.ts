import { beforeEach, describe, expect, it } from 'vitest';
import type { RemoteLogEntry, SessionConfig } from '@src/models/session';
import { filterRemoteLogDownloadByPeer } from '@src/store/session/peerFilters';
import { useSessionStore } from '@src/store/useSessionStore';
import { sampleBatches } from '../fixtures/channelSamples';

const session: SessionConfig = {
  id: 'session', name: 'Test', parser: { id: 'mavlink' },
  transport: { kind: 'udp', localHost: '127.0.0.1', localPort: 14550 },
};
function log(peerId: string, logId: number): RemoteLogEntry {
  return {
    sessionId: session.id,
    peerId,
    logId,
    fileName: `${logId}.ulg`,
    sizeBytes: 100,
    numLogs: 1,
    lastLogNum: logId,
  };
}

beforeEach(() => {
  useSessionStore.setState(useSessionStore.getInitialState(), true);
  useSessionStore.getState().addSession(session);
});

describe('remote log snapshots', () => {
  it('retains download progress separately for peers with identical log IDs', () => {
    const progress = {
      sessionId: 'session',
      logId: 1,
      state: 'downloading' as const,
      expectedSizeBytes: 100,
      receivedSizeBytes: 20,
      missingRanges: [],
    };
    useSessionStore.getState().applyRemoteLogDownloadProgress([
      { ...progress, peerId: 'a' },
      { ...progress, peerId: 'b', receivedSizeBytes: 50 },
    ]);
    const byPeer = useSessionStore.getState().remoteLogDownloadsBySession.session;
    expect(filterRemoteLogDownloadByPeer(byPeer, 'a')?.receivedSizeBytes).toBe(20);
    expect(filterRemoteLogDownloadByPeer(byPeer, 'b')?.receivedSizeBytes).toBe(50);
  });
  it('replaces only the peer named in the snapshot and retains downloaded paths', () => {
    const a = { ...log('a', 1), localPath: '/logs/1.ulg' };
    const b = log('b', 2);
    useSessionStore.setState({ remoteLogCatalogBySession: { session: [a, b] } });
    useSessionStore.getState().applyRemoteLogCatalog({ sessionId: 'session', peerId: 'a', entries: [log('a', 1)] });
    expect(useSessionStore.getState().remoteLogCatalogBySession.session).toEqual([b, a]);
  });

  it('an empty snapshot clears the selected peer without clearing other peers', () => {
    const b = log('b', 2);
    useSessionStore.setState({ remoteLogCatalogBySession: { session: [log('a', 1), b] } });
    useSessionStore.getState().applyRemoteLogCatalog({ sessionId: 'session', peerId: 'a', entries: [] });
    expect(useSessionStore.getState().remoteLogCatalogBySession.session).toEqual([b]);
  });

  it('does not attach an old local file when a catalog id is reused for another file or vehicle', () => {
    const previous = { ...log('a', 1), systemId: 7, componentId: 2, localPath: '/logs/old.HLG' };
    for (const change of [{ fileName: 'new.hlg' }, { sizeBytes: 200 }, { systemId: 8 }]) {
      useSessionStore.setState({ remoteLogCatalogBySession: { session: [previous] } });
      const entry = { ...log('a', 1), systemId: 7, componentId: 2 };
      useSessionStore.getState().applyRemoteLogCatalog({ sessionId: 'session', peerId: 'a', entries: [{ ...entry, ...change }] });
      expect(useSessionStore.getState().remoteLogCatalogBySession.session[0].localPath).toBeUndefined();
    }
  });

  it('interrupts active transfers when a peer disconnects and clears its old catalog on reconnect', () => {
    const peer = { peerId: 'a', peerAddr: '127.0.0.1:1', connected: true, connectedAtMs: 1, rxBytes: 0, txBytes: 0 };
    useSessionStore.getState().applySessionPeers('session', [peer]);
    useSessionStore.setState({ remoteLogCatalogBySession: { session: [log('a', 1)] } });
    useSessionStore.getState().applyRemoteLogDownloadProgress([{ sessionId: 'session', peerId: 'a', logId: 1,
      state: 'downloading', expectedSizeBytes: 100, receivedSizeBytes: 10, missingRanges: [] }]);
    useSessionStore.getState().applySessionPeers('session', [{ ...peer, connected: false }]);
    expect(useSessionStore.getState().remoteLogDownloadsBySession.session.a.state).toBe('error');
    useSessionStore.getState().applySessionPeers('session', [{ ...peer, connectedAtMs: 3 }]);
    expect(useSessionStore.getState().remoteLogDownloadsBySession.session.a).toBeUndefined();
    expect(useSessionStore.getState().remoteLogCatalogBySession.session).toEqual([]);
  });
});

describe('closed session events', () => {
  it('does not recreate buffers or runtime state when queued events arrive after removal', () => {
    const store = useSessionStore.getState();
    store.removeSessionDef('session');
    store.applyChannelSamples(sampleBatches([{ sessionId: 'session', channelKey: 'value', timestampMs: 1, value: 2 }]));
    store.applyRawFrames([{
      sessionId: 'session',
      frameId: '1',
      timestampMs: 1,
      direction: 'rx',
      sizeBytes: 1,
      hexPreview: '41',
      textPreview: 'A',
      truncated: false,
    }]);
    store.applySessionStatus({ sessionId: 'session', status: 'idle' });
    store.applySessionPeers('session', []);
    store.applyLogs([{ sessionId: 'session', timestampMs: 1, level: 'info', message: 'late' }]);
    const state = useSessionStore.getState();
    expect(state.channelSamplesBySession.session).toBeUndefined();
    expect(state.rawFramesBySession.session).toBeUndefined();
    expect(state.sessionStatusById.session).toBeUndefined();
    expect(state.peersBySession.session).toBeUndefined();
    expect(state.logsBySession.session).toBeUndefined();
  });
});
