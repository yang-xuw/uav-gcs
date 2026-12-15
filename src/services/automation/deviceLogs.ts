import type { RemoteLogDeleteProgress, RemoteLogDownloadProgress, RemoteLogEntry } from '../../models/session';
import type { SessionState } from '../../store/session/types';
import { useSessionStore } from '../../store/useSessionStore';
import {
  cancelMavlinkRemoteLogDownload, deleteMavlinkRemoteLogs, downloadMavlinkRemoteLog, refreshMavlinkRemoteLogs, type RemoteLogTarget,
} from '../SessionBridge';
import { trackDeviceOperation } from './deviceProgress';
import { deviceIdentity, deviceSchema, integerInput, pageInputs, pageOf, pagingProperties, requireDevice, stringInput,
  type DeviceIdentity } from './deviceTarget';
import { finishIncompleteTask } from './jobs';
import type { AutomationTaskContext, AutomationTool } from './types';

const MAX_LOG_ID = 0xffffffff;
const MAX_DELETE_LOGS = 4096;
const activeOperations = new Set<string>();
const logProperties = {
  logId: { type: 'integer', minimum: 0, maximum: MAX_LOG_ID },
  fileName: { type: 'string', minLength: 1 },
  sizeBytes: { type: 'integer', minimum: 0 },
};
const logFields = ['logId', 'fileName', 'sizeBytes'];
type LogIdentity = Pick<RemoteLogEntry, 'logId' | 'fileName' | 'sizeBytes'>;

async function withDeviceLogs<T>(identity: DeviceIdentity, work: () => Promise<T>) {
  const key = JSON.stringify([identity.sessionId, identity.generation, identity.peerId]);
  if (activeOperations.has(key)) throw new Error('Wait for the current vehicle log operation to finish.');
  activeOperations.add(key);
  try {
    return await work();
  } finally {
    activeOperations.delete(key);
  }
}

function readLogIdentity(value: unknown): LogIdentity {
  if (value === null || typeof value !== 'object' || !('logId' in value) || !('fileName' in value) || !('sizeBytes' in value)) {
    throw new Error('Provide a log ID, exact filename, and size from the current catalog.');
  }
  return {
    logId: integerInput(value.logId, 'logId', 0, MAX_LOG_ID),
    fileName: stringInput(value.fileName, 'filename'),
    sizeBytes: integerInput(value.sizeBytes, 'sizeBytes', 0),
  };
}

function matchesSource(entry: Pick<RemoteLogEntry, 'peerId' | 'systemId' | 'componentId'>, identity: DeviceIdentity) {
  return entry.peerId === identity.peerId && entry.systemId === identity.systemId && entry.componentId === identity.componentId;
}

function downloadActive(download: RemoteLogDownloadProgress | undefined) {
  return download?.state === 'downloading' || download?.state === 'retrying';
}

function deletionActive(deletion: RemoteLogDeleteProgress | undefined) {
  return deletion?.state === 'deleting' || deletion?.state === 'refreshing';
}

function deviceLogState(identity: DeviceIdentity, state: SessionState = useSessionStore.getState()) {
  const { sessionId, peerId, peerConnectedAtMs, generation, systemId, componentId } = identity;
  const device = requireDevice(identity, state, 'logs');
  const key = peerId ?? 'local';
  const target: RemoteLogTarget = { generation, systemId, componentId, peerConnectedAtMs, protocol: device.family === 'hammer' ? 'ftp' : 'standard' };
  const catalog = state.remoteLogCatalogBySession[sessionId] ?? [];
  const download = state.remoteLogDownloadsBySession[sessionId]?.[key];
  const deletion = state.remoteLogDeletesBySession[sessionId]?.[key];
  return { catalog, target, download, deletion };
}

function requireIdleLogs(identity: DeviceIdentity) {
  const current = deviceLogState(identity);
  if (current.download?.state === 'listing' || downloadActive(current.download) || deletionActive(current.deletion)) {
    throw new Error('Wait for the current vehicle log operation to finish.');
  }
  return current;
}

function requireCurrentLogs(identity: DeviceIdentity, logs: LogIdentity[]) {
  const current = requireIdleLogs(identity);
  for (const log of logs) {
    const entry = current.catalog.find(entry => matchesSource(entry, identity) && entry.logId === log.logId);
    if (!entry || entry.sizeBytes !== log.sizeBytes || entry.fileName !== log.fileName) {
      throw new Error(`Log ${log.logId} no longer matches the requested file. Read the vehicle catalog again.`);
    }
  }
  return current;
}

async function refreshLogs(identity: DeviceIdentity, task: AutomationTaskContext, offset: number, limit: number) {
  const { sessionId, peerId } = identity;
  const prior = requireIdleLogs(identity);
  task.setCancellable(false);
  task.update({ state: 'starting' });
  await refreshMavlinkRemoteLogs(sessionId, peerId, prior.target);
  const status = await trackDeviceOperation(task, state => {
    const { download, catalog } = deviceLogState(identity, state);
    if (!download || download === prior.download || !matchesSource(download, identity)) return;
    if (download.state === 'listing') return { progress: download, active: true };
    if (download.state === 'error') return { progress: download, active: false };
    if (download.state === 'idle' && catalog !== prior.catalog) return { progress: download, active: false };
  }, 5 * 60_000);
  const entries = status.state === 'idle' ? deviceLogState(identity).catalog.filter(entry => matchesSource(entry, identity)) : [];
  const result = { status, ...pageOf(entries, offset, limit) };
  if (status.state === 'error') finishIncompleteTask('failed', result, status.message);
  return result;
}

async function downloadLog(identity: DeviceIdentity, task: AutomationTaskContext, log: LogIdentity) {
  const { sessionId, peerId } = identity;
  const prior = requireCurrentLogs(identity, [log]);
  task.setCancellable(false);
  task.update({ state: 'starting', log });
  await downloadMavlinkRemoteLog(sessionId, log.logId, peerId, prior.target);

  const currentDownload = (state: SessionState) => {
    const { download } = deviceLogState(identity, state);
    return download && download !== prior.download && download.logId === log.logId
      && matchesSource(download, identity) && download.state !== 'listing' && download.state !== 'idle' ? download : undefined;
  };
  const result = await trackDeviceOperation(task, state => {
    const progress = currentDownload(state);
    if (progress) return { progress, active: downloadActive(progress) };
  }, 30 * 60_000, async () => {
    if (downloadActive(currentDownload(useSessionStore.getState()))) {
      await cancelMavlinkRemoteLogDownload(sessionId, peerId, { ...prior.target, logId: log.logId });
    }
  });
  if (result.state === 'cancelled') finishIncompleteTask('cancelled', result, result.message);
  if (result.state === 'partial') finishIncompleteTask('partial', result, result.message);
  if (result.state !== 'complete') finishIncompleteTask('failed', result, result.message);
  return result;
}

async function deleteLogs(identity: DeviceIdentity, task: AutomationTaskContext, logs: LogIdentity[]) {
  const logIds = logs.map(log => log.logId);
  return withDeviceLogs(identity, async () => {
    const current = requireCurrentLogs(identity, logs);
    task.setCancellable(false);
    task.update({ state: 'starting', logs });
    await deleteMavlinkRemoteLogs(identity.sessionId, logIds, identity.peerId, current.target);
    const targets = new Set(logIds);
    const result = await trackDeviceOperation(task, state => {
      const { deletion } = deviceLogState(identity, state);
      if (!deletion || deletion === current.deletion || deletion.totalCount !== logs.length) return;
      // Legacy delete progress is link-scoped. The native adapter serializes deletion and checks the catalog's target.
      if (deletion.systemId !== undefined && !matchesSource(deletion, identity)) return;
      if (deletion.currentLogId !== undefined && !targets.has(deletion.currentLogId)
        || deletion.deletedLogIds.some(id => !targets.has(id)) || deletion.failures.some(failure => !targets.has(failure.logId))) return;
      return { progress: deletion, active: deletionActive(deletion) };
    }, 30 * 60_000);
    if (result.state !== 'complete') {
      finishIncompleteTask(result.deletedLogIds.length ? 'partial' : 'failed', result, result.message);
    }
    return result;
  });
}

export const logTools: AutomationTool[] = [
  {
    name: 'device_log_catalog',
    description: 'Read cached vehicle log entries and current transfer status for one live MAVLink target.',
    scope: 'device_read',
    effect: 'read',
    inputSchema: deviceSchema(pagingProperties),
    run(args) {
      const identity = deviceIdentity(args);
      const { offset, limit } = pageInputs(args);
      const { catalog, download, deletion } = deviceLogState(identity);
      return { ...pageOf(catalog.filter(entry => matchesSource(entry, identity)), offset, limit),
        transfer: download && matchesSource(download, identity) ? download : null,
        deletion: deletion && matchesSource(deletion, identity) ? deletion : null };
    },
  },
  {
    name: 'device_log_refresh',
    description: 'Request a fresh vehicle log catalog using the native MAVLink LOG or Hammer FTP flow.',
    scope: 'device_read',
    effect: 'read',
    inputSchema: deviceSchema(pagingProperties),
    run(args, context) {
      const identity = deviceIdentity(args);
      const { offset, limit } = pageInputs(args);
      return context.startTask('Refresh vehicle log catalog', task => withDeviceLogs(identity, () => refreshLogs(identity, task, offset, limit)));
    },
  },
  {
    name: 'device_log_download',
    description: 'Download one exact vehicle log from the current catalog into the app log directory. Poll for the confirmed transfer state and local path.',
    scope: 'device_read',
    effect: 'additive',
    inputSchema: deviceSchema(logProperties, logFields),
    run(args, context) {
      const identity = deviceIdentity(args);
      const log = readLogIdentity(args);
      return context.startTask('Download vehicle log', task => withDeviceLogs(identity, () => downloadLog(identity, task, log)));
    },
  },
  {
    name: 'device_log_download_stop',
    description: 'Stop downloading a specified vehicle log on the exact connected device. Read the active logId with device_log_catalog.',
    scope: 'device_read',
    effect: 'idempotent',
    inputSchema: deviceSchema({ logId: logProperties.logId }, ['logId']),
    async run(args, context) {
      const identity = deviceIdentity(args);
      const logId = integerInput(args.logId, 'logId', 0, MAX_LOG_ID);
      const { target, download } = deviceLogState(identity);
      if (!download || !downloadActive(download) || download.logId !== logId || !matchesSource(download, identity)) {
        throw new Error('The selected log download is no longer active.');
      }
      context.signal.throwIfAborted();
      await cancelMavlinkRemoteLogDownload(identity.sessionId, identity.peerId, { ...target, logId });
      return { logId, cancellationRequested: true };
    },
  },
  {
    name: 'device_log_delete',
    description: 'Permanently delete explicitly selected vehicle logs using their exact current catalog identity.',
    scope: 'device_maintenance',
    effect: 'destructive-idempotent',
    inputSchema: deviceSchema({ logs: { type: 'array', minItems: 1, maxItems: MAX_DELETE_LOGS,
      items: { type: 'object', properties: logProperties, required: logFields, additionalProperties: false } } }, ['logs']),
    run(args, context) {
      const identity = deviceIdentity(args);
      if (!Array.isArray(args.logs) || args.logs.length === 0 || args.logs.length > MAX_DELETE_LOGS) {
        throw new Error(`Select between 1 and ${MAX_DELETE_LOGS} vehicle logs from the current catalog.`);
      }
      const logs = args.logs.map(readLogIdentity);
      if (new Set(logs.map(log => log.logId)).size !== logs.length) throw new Error('Select each log only once.');
      return context.startTask('Delete selected vehicle logs', task => deleteLogs(identity, task, logs));
    },
  },
];
