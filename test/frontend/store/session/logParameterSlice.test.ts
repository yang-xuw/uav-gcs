import { useSessionStore } from '@src/store/useSessionStore';
import { beforeEach, expect, it } from 'vitest';
import { logParameterSnapshots } from '../../fixtures/logParameters.generated';

const snapshot = { ...logParameterSnapshots[0], sessionId: 's' };
const chunk = { ...snapshot, totalCount: snapshot.parameters.length, offset: 0 };
beforeEach(() => {
  useSessionStore.setState(useSessionStore.getInitialState(), true);
  useSessionStore.getState().addSession({ id: 's', name: 'log', parser: { id: 'hlg' }, transport: { kind: 'file', path: '/log.hlg', readOnly: true } });
});

it('publishes one complete snapshot after all chunks and does not create MAVLink parameters or Messages', () => {
  useSessionStore.getState().applyLogParameterSnapshot({ ...chunk, parameters: snapshot.parameters.slice(0, 3) });
  expect(useSessionStore.getState().logParameterSnapshotsBySession.s).toBeUndefined();
  useSessionStore.getState().applyLogParameterSnapshot({ ...chunk, offset: 3, parameters: snapshot.parameters.slice(3) });
  expect(useSessionStore.getState().logParameterSnapshotsBySession.s).toEqual([snapshot]);
  expect(useSessionStore.getState().pendingLogParameterSnapshotBySession.s).toBeUndefined();
  expect(useSessionStore.getState().mavlinkParamsBySession.s).toBeUndefined();
  expect(useSessionStore.getState().decodedGroupsBySession.s).toBeUndefined();
  useSessionStore.getState().applyLogParameterSnapshot(chunk);
  expect(useSessionStore.getState().logParameterSnapshotsBySession.s).toHaveLength(1);
});

it('discards incomplete deliveries on interruption and resets snapshots on a new file load', () => {
  useSessionStore.getState().applyLogParameterSnapshot(chunk);
  useSessionStore.getState().applyLogParameterSnapshot({ ...chunk, snapshotId: '999', parameters: snapshot.parameters.slice(0, 1) });
  useSessionStore.getState().applySessionStatus({ sessionId: 's', status: 'error' });
  expect(useSessionStore.getState().pendingLogParameterSnapshotBySession.s).toBeUndefined();
  expect(useSessionStore.getState().logParameterSnapshotsBySession.s).toHaveLength(1);
  useSessionStore.getState().applySessionStatus({ sessionId: 's', status: 'loading' });
  expect(useSessionStore.getState().logParameterSnapshotsBySession.s).toBeUndefined();
});

it('rejects a gap and ignores deliveries for closed sessions', () => {
  useSessionStore.getState().applyLogParameterSnapshot({ ...chunk, offset: 2, parameters: snapshot.parameters.slice(2) });
  expect(useSessionStore.getState().logParameterSnapshotsBySession.s).toBeUndefined();
  expect(useSessionStore.getState().workspaceErrorsBySession.s).toContain('Incomplete');
  useSessionStore.getState().removeSessionDef('s');
  useSessionStore.getState().applyLogParameterSnapshot(chunk);
  expect(useSessionStore.getState().logParameterSnapshotsBySession.s).toBeUndefined();
});

it('accounts for snapshot storage in the shared file memory budget', () => {
  const before = useSessionStore.getState().cacheEstimatedBytes;
  useSessionStore.getState().applyLogParameterSnapshot(chunk);
  expect(useSessionStore.getState().cacheEstimatedBytes).toBeGreaterThan(before);
  useSessionStore.setState({ cacheBudgetBytes: 1 });
  useSessionStore.getState().applyLogParameterSnapshot({ ...chunk, snapshotId: '999' });
  expect(useSessionStore.getState().cacheErrorsBySession.s).toBeTruthy();
  expect(useSessionStore.getState().logParameterSnapshotsBySession.s).toBeUndefined();
});
