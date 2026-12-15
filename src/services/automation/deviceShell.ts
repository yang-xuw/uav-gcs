import { useSessionStore } from '../../store/useSessionStore';
import { openMavlinkShell, writeMavlinkShell } from '../mavlink/px4/shell';
import {
  deviceIdentity, deviceSchema, integerInput, requireDevice, requireMavlinkConnection, stringInput, type DeviceIdentity,
} from './deviceTarget';
import { requestShellTarget, sameDeviceIdentity, useDeviceViewStore, type ShellView } from './deviceViews';
import { finishIncompleteTask, waitForState } from './jobs';
import type { AutomationContext, AutomationTaskContext, AutomationTool } from './types';

const prompt = /(?:^|[\r\n])nsh>[ \t]*$/;
const MAX_OUTPUT_CHARACTERS = 24_000;
// A temporary exclusive shell holds the link for at most 30 s; leave time to open it.
const MAX_COMMAND_TIMEOUT_MS = 20_000;
const MAX_OUTPUT_CHUNKS = 100;
const textEncoder = new TextEncoder();
const shellKeys = { interrupt: 0x03, escape: 0x1b, tab: 0x09, enter: 0x0a } as const;

function commandResult(command: string, text: string, shell: 'panel' | 'temporary', completed: boolean) {
  return { command, shell, completed, text: text.slice(-MAX_OUTPUT_CHARACTERS), truncated: text.length > MAX_OUTPUT_CHARACTERS };
}

function shellText(input: unknown) {
  const text = stringInput(input, 'shell text', 4096);
  if (Array.from(text).some(char => {
    const code = char.charCodeAt(0);
    return code < 32 && !['\t', '\r', '\n'].includes(char) || code === 127;
  })) throw new Error('Shell text accepts printable characters, tabs, and line endings.');
  // NSH ends lines with LF.
  return text.replace(/\r\n?/g, '\n');
}

/** The PX4 Shell panel's open shell on exactly this device, if any. */
function panelShell(identity: DeviceIdentity): ShellView | undefined {
  const view = useDeviceViewStore.getState().shellViews[identity.sessionId];
  return view && view.opened && !view.error && sameDeviceIdentity(view.identity, identity) ? view : undefined;
}

function lastSequence(sessionId: string, shellId: string) {
  return useSessionStore.getState().mavlinkShellOutputBySession[sessionId]?.findLast(chunk => chunk.shellId === shellId)?.sequence ?? 0;
}

/** Resolves with the text after `after` once NSH prints its prompt, optionally after other output. */
function waitForPrompt(identity: DeviceIdentity, shellId: string, after: number, expectOutput: boolean, timeoutMs: number,
  signal: AbortSignal, onText: (text: string) => void) {
  return waitForState(useSessionStore, state => {
    requireMavlinkConnection(identity, state);
    const chunks = (state.mavlinkShellOutputBySession[identity.sessionId] ?? [])
      .filter(chunk => chunk.shellId === shellId && chunk.sequence > after);
    if (!chunks.length) return;
    const text = new TextDecoder().decode(Uint8Array.from(chunks.flatMap(chunk => chunk.data)));
    onText(text);
    const terminal = text.trimEnd();
    const end = prompt.exec(terminal);
    if (!end) return;
    if (expectOutput && !terminal.slice(0, end.index).split(/[\r\n]+/)
      .some(line => line.trim() && line.trim() !== 'nsh>')) return;
    return text;
  }, signal, timeoutMs);
}

function failedCommand(text: string) {
  return /command not found|unknown command/i.test(text);
}

async function runInPanelShell(identity: DeviceIdentity, view: ShellView, command: string, timeoutMs: number, task: AutomationTaskContext) {
  let text = '';
  const after = lastSequence(identity.sessionId, view.shellId);
  task.update({ phase: 'running', command, shell: 'panel' });
  await writeMavlinkShell(identity, view.shellId, Array.from(textEncoder.encode(`${command}\n`)));
  try {
    await waitForPrompt(identity, view.shellId, after, true, timeoutMs, task.signal, value => { text = value; });
  } catch (error) {
    if (task.signal.aborted) throw error;
    finishIncompleteTask('unconfirmed', commandResult(command, text, 'panel', false),
      'NSH did not return to its prompt. The command may still be running; send the interrupt key with device_px4_shell_send to stop it.');
  }
  if (failedCommand(text)) finishIncompleteTask('failed', commandResult(command, text, 'panel', true), 'The controller does not provide this command.');
  return commandResult(command, text, 'panel', true);
}

async function runInTemporaryShell(identity: DeviceIdentity, command: string, timeoutMs: number, task: AutomationTaskContext) {
  const shell = openMavlinkShell(identity, task.taskId, { exclusive: true, signal: task.signal });
  let opened = false;
  let completed = false;
  let text = '';
  try {
    task.update({ phase: 'opening', shell: 'temporary' });
    opened = await shell.opened;
    if (!opened) throw new Error('The PX4 shell connection changed.');
    await waitForPrompt(identity, shell.shellId, 0, false, 8_000, task.signal, () => {});
    await task.checkAccess();
    requireDevice(identity, undefined, 'shell');
    const after = lastSequence(identity.sessionId, shell.shellId);
    task.update({ phase: 'running', command, shell: 'temporary' });
    await shell.write(Array.from(textEncoder.encode(`${command}\n`)));
    await waitForPrompt(identity, shell.shellId, after, true, timeoutMs, task.signal, value => { text = value; });
    completed = true;
  } catch (error) {
    if (task.signal.aborted || !opened) throw error;
    finishIncompleteTask('unconfirmed', commandResult(command, text, 'temporary', false), error instanceof Error ? error.message : String(error));
  } finally {
    await shell.close().catch(error => {
      if (completed) finishIncompleteTask('unconfirmed', commandResult(command, text, 'temporary', true), `Could not close the temporary shell: ${String(error)}`);
      task.update({ phase: 'close_unconfirmed', command, error: String(error) });
    });
  }
  if (failedCommand(text)) finishIncompleteTask('failed', commandResult(command, text, 'temporary', true), 'The controller does not provide this command.');
  return commandResult(command, text, 'temporary', true);
}

/** Shows the PX4 Shell for this device and waits until the panel holds an open shell. */
async function openPanelShell(identity: DeviceIdentity, context: AutomationContext): Promise<ShellView> {
  const existing = panelShell(identity);
  if (existing) return existing;
  requestShellTarget(identity);
  const state = useSessionStore.getState();
  state.setSelectedPeer(identity.sessionId, identity.peerId ?? null);
  state.openSessionDynamicPanel(identity.sessionId, 'mavlink-shell');
  context.selectSection('live');
  state.setActiveSession(identity.sessionId);
  return waitForState(useDeviceViewStore, ({ shellViews }) => {
    requireMavlinkConnection(identity);
    const view = shellViews[identity.sessionId];
    if (view?.error && sameDeviceIdentity(view.identity, identity)) throw new Error(view.error);
    return panelShell(identity);
  }, context.signal, 10_000);
}

export const shellTools: AutomationTool[] = [
  {
    name: 'device_px4_shell_run',
    description: 'Run one NSH command on an explicit PX4 target and return its output once the prompt returns. Uses the PX4 Shell panel when it is open on this device, so the operator sees the command; otherwise a temporary shell is opened and closed.',
    scope: 'device_maintenance',
    effect: 'destructive',
    inputSchema: deviceSchema({
      command: { type: 'string', minLength: 1, maxLength: 4096 },
      timeoutMs: { type: 'integer', minimum: 100, maximum: MAX_COMMAND_TIMEOUT_MS, default: 12_000 },
    }, ['command']),
    run(args, context) {
      const identity = deviceIdentity(args);
      requireDevice(identity, undefined, 'shell');
      const command = shellText(args.command).replace(/\n+$/, '');
      if (!command || command.includes('\n')) throw new Error('Supply a single NSH command line.');
      const timeoutMs = integerInput(args.timeoutMs ?? 12_000, 'timeoutMs', 100, MAX_COMMAND_TIMEOUT_MS);
      return context.startTask('Run PX4 shell command', async task => {
        await task.checkAccess();
        requireDevice(identity, undefined, 'shell');
        const view = panelShell(identity);
        return view ? runInPanelShell(identity, view, command, timeoutMs, task) : runInTemporaryShell(identity, command, timeoutMs, task);
      });
    },
  },
  {
    name: 'device_px4_shell_send',
    description: 'Type text or one control key into the interactive PX4 Shell for an explicit PX4 target, opening the PX4 Shell panel if needed. Text may contain several lines. Read the result with device_px4_shell_output.',
    scope: 'device_maintenance',
    effect: 'destructive',
    inputSchema: deviceSchema({
      text: { type: 'string', minLength: 1, maxLength: 4096 },
      key: { type: 'string', enum: Object.keys(shellKeys) },
    }),
    async run(args, context) {
      const identity = deviceIdentity(args);
      requireDevice(identity, undefined, 'shell');
      if ((args.text === undefined) === (args.key === undefined)) throw new Error('Specify either text or one control key.');
      const key = Object.entries(shellKeys).find(([name]) => name === args.key);
      if (args.key !== undefined && !key) throw new Error('Select a supported control key.');
      const bytes = key ? [key[1]] : Array.from(textEncoder.encode(shellText(args.text)));
      const view = await openPanelShell(identity, context);
      context.signal.throwIfAborted();
      await writeMavlinkShell(identity, view.shellId, bytes);
      return { shellId: view.shellId, bytesWritten: bytes.length };
    },
  },
  {
    name: 'device_px4_shell_output',
    description: 'Read recent output and status of the PX4 Shell panel for the exact device.',
    scope: 'device_read',
    effect: 'read',
    inputSchema: deviceSchema({ limit: { type: 'integer', minimum: 1, maximum: MAX_OUTPUT_CHUNKS, default: 30 } }),
    run(args) {
      const identity = deviceIdentity(args);
      requireDevice(identity, undefined, 'shell');
      const view = useDeviceViewStore.getState().shellViews[identity.sessionId];
      if (!view || !sameDeviceIdentity(view.identity, identity)) return { opened: false, error: null, chunks: [], text: '' };
      const limit = integerInput(args.limit ?? 30, 'limit', 1, MAX_OUTPUT_CHUNKS);
      const chunks = (useSessionStore.getState().mavlinkShellOutputBySession[identity.sessionId] ?? [])
        .filter(chunk => chunk.shellId === view.shellId).slice(-limit);
      const text = new TextDecoder().decode(Uint8Array.from(chunks.flatMap(chunk => chunk.data)));
      return { opened: view.opened, error: view.error, chunks, text };
    },
  },
];
