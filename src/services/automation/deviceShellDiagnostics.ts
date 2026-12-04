import { useSessionStore } from '../../store/useSessionStore';
import { openMavlinkShell } from '../mavlink/px4/shell';
import { deviceIdentity, deviceSchema, requireDevice, requireMavlinkConnection, stringInput, type DeviceIdentity } from './deviceTarget';
import { finishIncompleteTask, waitForState } from './jobs';
import type { AutomationTaskContext, AutomationTool } from './types';

const commands = {
  version: 'ver all',
  memory: 'free',
  tasks: 'ps',
  commander: 'commander status',
  sensors: 'sensors status',
} as const;

const prompt = /(?:^|[\r\n])nsh>[ \t]*$/;
const MAX_OUTPUT_CHARACTERS = 24_000;

function diagnosticResult(command: string, text: string) {
  return { command, text: text.slice(0, MAX_OUTPUT_CHARACTERS), truncated: text.length > MAX_OUTPUT_CHARACTERS };
}

async function runDiagnostic(identity: DeviceIdentity, command: string, task: AutomationTaskContext) {
  await task.checkAccess();
  requireDevice(identity, undefined, 'shell');
  const shell = openMavlinkShell(identity, task.taskId, { exclusive: true, signal: task.signal });
  let opened = false;
  let completed = false;
  let text = '';
  const waitForPrompt = (after: number, expectOutput: boolean, timeoutMs: number) =>
    waitForState(useSessionStore, state => {
      requireMavlinkConnection(identity, state);
      const chunks = (state.mavlinkShellOutputBySession[identity.sessionId] ?? [])
        .filter(chunk => chunk.shellId === shell.shellId && chunk.sequence > after);
      if (!chunks.length) return;
      text = new TextDecoder().decode(Uint8Array.from(chunks.flatMap(chunk => chunk.data)));
      const terminal = text.trimEnd();
      const end = prompt.exec(terminal);
      if (!end) return;
      if (expectOutput && !terminal.slice(0, end.index).split(/[\r\n]+/)
        .some(line => line.trim() && line.trim() !== 'nsh>')) return;
      return chunks[chunks.length - 1].sequence;
    }, task.signal, timeoutMs);
  try {
    task.update({ phase: 'opening' });
    opened = await shell.opened;
    if (!opened) throw new Error('The PX4 shell connection changed.');
    await waitForPrompt(0, false, 8_000);
    await task.checkAccess();
    requireDevice(identity, undefined, 'shell');
    const sequence = (useSessionStore.getState().mavlinkShellOutputBySession[identity.sessionId]?.findLast(chunk =>
      chunk.shellId === shell.shellId)?.sequence) ?? 0;
    text = '';
    task.update({ phase: 'reading', command });
    await shell.write(Array.from(new TextEncoder().encode(`${command}\n`)));
    await waitForPrompt(sequence, true, 12_000);
    completed = true;
  } catch (error) {
    if (task.signal.aborted || !opened) throw error;
    finishIncompleteTask('unconfirmed', diagnosticResult(command, text), error instanceof Error ? error.message : String(error));
  } finally {
    await shell.close().catch(error => {
      if (completed) finishIncompleteTask('unconfirmed', diagnosticResult(command, text), `Could not close diagnostic shell: ${String(error)}`);
      task.update({ phase: 'close_unconfirmed', command, error: String(error) });
    });
  }
  if (/command not found|unknown command/i.test(text)) {
    finishIncompleteTask('failed', diagnosticResult(command, text), 'The controller does not provide this diagnostic.');
  }
  return diagnosticResult(command, text);
}

export const shellDiagnostics: AutomationTool = {
  name: 'device_px4_shell_diagnostics',
  description: 'Run one built-in PX4 NSH diagnostic on an explicit PX4 target. Creates a temporary shell, waits for its output and closes it. An active interactive shell keeps its ownership.',
  scope: 'device_maintenance',
  inputSchema: deviceSchema({ diagnostic: { type: 'string', enum: Object.keys(commands) } }, ['diagnostic']),
  run(args, context) {
    const identity = deviceIdentity(args);
    requireDevice(identity, undefined, 'shell');
    const diagnostic = stringInput(args.diagnostic, 'diagnostic');
    const choice = Object.entries(commands).find(([name]) => name === diagnostic);
    if (!choice) throw new Error('Select a supported PX4 diagnostic.');
    return context.startTask('Read PX4 shell diagnostics', task => runDiagnostic(identity, choice[1], task));
  },
};
