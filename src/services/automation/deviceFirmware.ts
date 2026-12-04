import type { CdcFirmwareAction, CdcFirmwareSnapshot } from '../../models/cdcFirmware';
import { useSessionStore } from '../../store/useSessionStore';
import { cancelCdcFirmwareTask, getCdcFirmwareStatus, inspectCdcFirmwarePackage, startCdcFirmwareTask } from '../CdcFirmwareBridge';
import { inspectDocumentPath } from '../SessionBridge';
import { cancelBootloaderFlash, flashBootloaderFirmware, getBootloaderFlashStatus, type FlashStatus } from '../TauriBridge';
import { objectArg } from './applicationArguments';
import { stageFirmwareDraft, useDeviceHandoffStore } from './deviceHandoffs';
import { deviceIdentity, deviceSchema, integerInput, requireDevice, stringInput, toolSchema, type DeviceIdentity } from './deviceTarget';
import { finishIncompleteTask, waitForDelay } from './jobs';
import type { AutomationArguments, AutomationContext, AutomationTaskContext, AutomationTool } from './types';

const familySchema = { type: 'string', enum: ['px4', 'cdc'] };
const pathSchema = { type: 'string', minLength: 1, maxLength: 4096 };
const portSchema = { type: 'string', minLength: 1, maxLength: 1024 };
const cdcTargetProperties = {
  port: { ...portSchema, description: 'An explicit bootloader port.' },
  sourcePort: { ...portSchema, description: 'A running USB serial port to follow through reset.' },
  target: { ...deviceSchema(), description: 'The target returned by device_list for a Hammer connected directly by USB serial.' },
};
const MAX_BOARD_ID = 0xffffffff;

type CdcSelection = { port: string; } | { sourcePort: string; } | { target: DeviceIdentity; };

function cdcSelection(args: AutomationArguments): CdcSelection {
  if ([args.port, args.sourcePort, args.target].filter(value => value !== undefined).length !== 1) {
    throw new Error('Select one CDC bootloader port, running USB serial port, or connected Hammer target.');
  }
  if (args.port !== undefined) return { port: stringInput(args.port, 'bootloader port', 1024) };
  if (args.sourcePort !== undefined) return { sourcePort: stringInput(args.sourcePort, 'running USB serial port', 1024) };
  return { target: deviceIdentity(objectArg(args.target, 'target')) };
}

function startSelectedCdcTask(
  action: CdcFirmwareAction, selection: CdcSelection, path: string | null, taskId: string, revision?: number,
) {
  if ('port' in selection) return startCdcFirmwareTask(action, selection.port, path, taskId, revision);
  let sourcePort: string;
  if ('sourcePort' in selection) sourcePort = selection.sourcePort;
  else {
    const state = useSessionStore.getState();
    const device = requireDevice(selection.target, state);
    const transport = state.sessionsById[selection.target.sessionId].transport;
    if (device.family !== 'hammer' || transport.kind !== 'serial') {
      throw new Error('Select a confirmed Hammer device on a direct USB serial connection.');
    }
    sourcePort = transport.port;
  }
  return startCdcFirmwareTask(action, null, path, taskId, revision, sourcePort);
}

function firmwareFamily(value: unknown) {
  if (value !== 'px4' && value !== 'cdc') throw new Error('Select px4 or cdc firmware.');
  return value;
}
type FirmwareFamily = ReturnType<typeof firmwareFamily>;

async function authorizedFirmwarePath(input: unknown, family: FirmwareFamily, context: AutomationContext) {
  const path = await context.authorizePath(stringInput(input, 'firmware path', 4096), 'read');
  const suffix = family === 'px4' ? '.bin' : '.pkg';
  if (!path.toLowerCase().endsWith(suffix)) throw new Error(`Select a ${suffix} firmware file.`);
  return path;
}

async function inspectFirmware(pathInput: unknown, family: FirmwareFamily, context: AutomationContext) {
  const path = await authorizedFirmwarePath(pathInput, family, context);
  if (family === 'cdc') return { kind: family, path, packageInfo: await inspectCdcFirmwarePackage(path) } as const;
  const info = await inspectDocumentPath(path);
  if (!info.exists || !info.isFile) throw new Error('The firmware image does not exist or is unavailable.');
  return { kind: family, path } as const;
}

/** Task status for automation clients, with only the most recent log lines. */
function recentProgress<T extends { logs: unknown[] }>(snapshot: T): T {
  return { ...snapshot, logs: snapshot.logs.slice(-30) };
}

const px4CanCancel = (snapshot: FlashStatus) => snapshot.stage !== 'verifying' && snapshot.stage !== 'booting';
const cdcCanCancel = (snapshot: CdcFirmwareSnapshot) => !snapshot.committed && !snapshot.cancelRequested
  && snapshot.stage !== 'rebooting' && snapshot.stage !== 'cancelling';

async function monitorFirmware<T extends FlashStatus>(
  task: AutomationTaskContext,
  read: () => Promise<T | null>,
  cancel: (taskId: string) => Promise<void>,
  canCancel: (snapshot: T) => boolean,
  summarize: (snapshot: T) => FlashStatus = snapshot => snapshot,
): Promise<T> {
  let last: FlashStatus | null = null;
  let cancelRequested = false;
  while (true) {
    const snapshot = await read().catch(error => finishIncompleteTask('unconfirmed', last, String(error)));
    if (!snapshot || snapshot.taskId !== task.taskId) {
      finishIncompleteTask('unconfirmed', last, 'The native firmware task is no longer available.');
    }
    if (snapshot.revision !== last?.revision) {
      last = summarize(snapshot);
      task.update(last);
    }
    if (!snapshot.running) return snapshot;

    const cancellable = canCancel(snapshot);
    if (!task.signal.aborted) task.setCancellable(cancellable);
    if (task.signal.aborted && cancellable && !cancelRequested) {
      cancelRequested = true;
      await cancel(task.taskId).catch(error => task.update({ ...last, cancellationError: String(error) }));
    }
    await waitForDelay(250, task.signal.aborted ? undefined : task.signal).catch(() => {});
  }
}

async function updatePx4(task: AutomationTaskContext, port: string, path: string, boardId: number) {
  await task.checkAccess();
  task.setCancellable(false);
  await flashBootloaderFirmware(port, path, boardId, task.taskId);
  const result = await monitorFirmware(task, getBootloaderFlashStatus, cancelBootloaderFlash, px4CanCancel, recentProgress);
  if (result.stage === 'cancelled') finishIncompleteTask('cancelled', result, result.message);
  if (result.stage !== 'done') finishIncompleteTask('failed', result, result.message);
  return result;
}

async function updateCdc(task: AutomationTaskContext, selection: CdcSelection, path: string) {
  await task.checkAccess();
  task.setCancellable(false);
  await startSelectedCdcTask('update', selection, path, task.taskId);
  const status = await monitorFirmware(task, getCdcFirmwareStatus, cancelCdcFirmwareTask, cdcCanCancel, recentProgress);
  const result = recentProgress(status);
  if (status.committed) {
    if (!status.rebootConfirmed) finishIncompleteTask('partial', result, status.message);
    return result;
  }
  if (status.stage === 'cancelled') finishIncompleteTask('cancelled', result, status.message);
  if (status.stage === 'warning') finishIncompleteTask('unconfirmed', result, status.message);
  finishIncompleteTask('failed', result, status.message);
}

async function maintainCdc(
  task: AutomationTaskContext, action: Exclude<CdcFirmwareAction, 'update'>, selection: CdcSelection, expectedRevision?: number,
) {
  await task.checkAccess();
  task.setCancellable(false);
  await startSelectedCdcTask(action, selection, null, task.taskId, expectedRevision);
  const status = await monitorFirmware(task, getCdcFirmwareStatus, cancelCdcFirmwareTask, cdcCanCancel, recentProgress);
  const result = recentProgress(status);
  if (action === 'inspect' && status.stage === 'ready' && status.device) return result;
  if (action === 'abort' && status.stage === 'cancelled' && !status.cancelRequested) return result;
  if (action === 'reboot' && status.rebootConfirmed) return result;
  if (status.stage === 'cancelled') finishIncompleteTask('cancelled', result, status.message);
  if (status.stage === 'warning') finishIncompleteTask('unconfirmed', result, status.message);
  finishIncompleteTask('failed', result, status.message);
}

async function cancelFirmware(family: FirmwareFamily, taskId: string, signal: AbortSignal) {
  const cancel = async <T extends FlashStatus>(status: T | null, canCancel: (current: T) => boolean, send: (id: string) => Promise<void>) => {
    if (!status?.running || status.taskId !== taskId) throw new Error('The selected firmware task is no longer running.');
    if (!canCancel(status)) throw new Error('This firmware task cannot be cancelled at its current stage.');
    signal.throwIfAborted();
    await send(taskId);
  };
  if (family === 'cdc') await cancel(await getCdcFirmwareStatus(), cdcCanCancel, cancelCdcFirmwareTask);
  else await cancel(await getBootloaderFlashStatus(), px4CanCancel, cancelBootloaderFlash);
  return { family, taskId, cancellationRequested: true };
}

export const firmwareTools: AutomationTool[] = [
  {
    name: 'device_firmware_inspect',
    description: 'Inspect a permitted CDC package or check a PX4 image file. With no path, read detected bootloader and upgrade status.',
    scope: 'device_read',
    inputSchema: toolSchema({ family: familySchema, path: pathSchema }, ['family']),
    async run(args, context) {
      const family = firmwareFamily(args.family);
      if (args.path !== undefined) return inspectFirmware(args.path, family, context);
      if (family === 'cdc') return recentProgress(await getCdcFirmwareStatus());
      const status = await getBootloaderFlashStatus();
      const progress = status ? recentProgress(status) : null;
      const device = useDeviceHandoffStore.getState().px4Bootloader;
      return { device, progress, running: progress?.running ?? false };
    },
  },
  {
    name: 'device_firmware_maintenance',
    description: 'Inspect a CDC bootloader at port or track a running USB device by sourcePort or Hammer target. For tracking, wait for stage waiting before resetting. Abort and reboot use port and the current CDC revision. Cancel an active firmware task by taskId.',
    scope: 'device_maintenance',
    inputSchema: toolSchema({ family: familySchema, action: { type: 'string', enum: ['inspect', 'abort', 'reboot', 'cancel'] },
      ...cdcTargetProperties, revision: { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
      taskId: { type: 'string', minLength: 1, maxLength: 128 } }, ['family', 'action']),
    run(args, context) {
      const family = firmwareFamily(args.family);
      if (args.action === 'cancel') {
        if (args.port !== undefined || args.sourcePort !== undefined || args.target !== undefined || args.revision !== undefined) {
          throw new Error('Select a firmware task by its native taskId.');
        }
        return cancelFirmware(family, stringInput(args.taskId, 'taskId', 128), context.signal);
      }
      if (family !== 'cdc' || (args.action !== 'inspect' && args.action !== 'abort' && args.action !== 'reboot')) {
        throw new Error('Select inspect, abort or reboot for a CDC bootloader.');
      }
      if (args.taskId !== undefined || (args.action === 'inspect' && args.revision !== undefined)) {
        throw new Error('Select a CDC port and supply a revision only for abort or reboot.');
      }
      const action = args.action;
      const selection = cdcSelection(args);
      if (action !== 'inspect' && !('port' in selection)) throw new Error('Supply the bootloader port for abort or reboot.');
      const revision = action === 'inspect' ? undefined : integerInput(args.revision, 'revision', 0);
      return context.startTask(`${action} CDC bootloader`, task => maintainCdc(task, action, selection, revision));
    },
  },
  {
    name: 'device_firmware_prepare',
    description: 'Validate and stage a permitted firmware file for later use in the firmware panel.',
    scope: 'device_maintenance',
    inputSchema: toolSchema({ family: familySchema, path: pathSchema, port: portSchema }, ['family', 'path']),
    async run(args, context) {
      const family = firmwareFamily(args.family);
      const port = args.port === undefined ? null : stringInput(args.port, 'serial port');
      const inspected = await inspectFirmware(args.path, family, context);
      context.signal.throwIfAborted();
      const draft = { id: crypto.randomUUID(), clientId: context.clientId, clientName: context.clientName, ...inspected, port };
      stageFirmwareDraft(draft);
      context.selectTool(family === 'cdc' ? 'cdc-firmware' : 'firmware');
      return { draftId: draft.id, state: 'awaiting_operator', ...inspected, port };
    },
  },
  {
    name: 'device_firmware_update',
    description: 'Upgrade from a permitted file. PX4 requires port and boardId. For CDC .pkg files, supply a bootloader port, running USB sourcePort, or Hammer target. When tracking, wait for stage waiting before resetting. task_status reports the confirmed portName and transfer progress.',
    scope: 'device_maintenance',
    inputSchema: toolSchema({ family: familySchema, path: pathSchema, ...cdcTargetProperties,
      boardId: { type: 'integer', minimum: 1, maximum: MAX_BOARD_ID } }, ['family', 'path']),
    async run(args, context) {
      const family = firmwareFamily(args.family);
      if (family === 'px4') {
        if (args.sourcePort !== undefined || args.target !== undefined) throw new Error('Supply an explicit PX4 bootloader port.');
        const port = stringInput(args.port, 'serial port');
        const boardId = integerInput(args.boardId, 'boardId', 1, MAX_BOARD_ID);
        const path = await authorizedFirmwarePath(args.path, family, context);
        context.signal.throwIfAborted();
        return context.startTask('Flash PX4 firmware', task => updatePx4(task, port, path, boardId));
      }
      if (args.boardId !== undefined) throw new Error('CDC firmware targets come from the package.');
      const selection = cdcSelection(args);
      const path = await authorizedFirmwarePath(args.path, family, context);
      context.signal.throwIfAborted();
      return context.startTask('Update CDC firmware', task => updateCdc(task, selection, path));
    },
  },
];
