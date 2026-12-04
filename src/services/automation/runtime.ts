import Ajv, { type ValidateFunction } from 'ajv';
import { invoke } from '@tauri-apps/api/core';
import { appendAppLog } from '../../store/useAppLogStore';
import { applicationTools } from './applicationTools';
import { getAutomationStatus } from './bridge';
import { revokeDeviceHandoffs } from './deviceHandoffs';
import { deviceTools } from './deviceTools';
import { cancelTask, getTaskStatus, revokeClientTasks, startAutomationTask } from './jobs';
import type {
  AutomationArguments, AutomationCall, AutomationNavigation, AutomationTool, AutomationToolDefinition,
} from './types';

const taskInputSchema = {
  type: 'object',
  properties: { taskId: { type: 'string', minLength: 1, maxLength: 128 } },
  required: ['taskId'],
} as const;

const taskTools: AutomationTool[] = [
  {
    name: 'task_status',
    description: 'Get the status, result, and cancellation availability of an automation task you started in uav-gcs.',
    inputSchema: taskInputSchema,
    run: ({ taskId }, { clientId }) => getTaskStatus(clientId, taskId as string),
  },
  {
    name: 'task_cancel',
    description: 'Request cancellation of an automation task you started. Check task_status for the final result.',
    inputSchema: taskInputSchema,
    run: ({ taskId }, { clientId }) => cancelTask(clientId, taskId as string),
  },
];

const validator = new Ajv({ ownProperties: true, allowUnionTypes: true });
const tools = new Map<string, {
  run: AutomationTool['run'];
  scope: AutomationTool['scope'];
  validate: ValidateFunction<AutomationArguments>;
}>();

export const toolDefinitions = [...applicationTools, ...deviceTools, ...taskTools].map(
  ({ run, ...definition }): AutomationToolDefinition => {
    if (tools.has(definition.name)) throw new Error(`Duplicate automation tool ${definition.name}.`);
    const inputSchema = { additionalProperties: false, ...definition.inputSchema };
    const validate = validator.compile<AutomationArguments>(inputSchema);
    tools.set(definition.name, { run, scope: definition.scope, validate });
    return { ...definition, inputSchema };
  },
);

export function revokeTasks(clientId?: string): void {
  revokeClientTasks(clientId);
  revokeDeviceHandoffs(clientId);
}

export async function executeTool(call: AutomationCall, navigation: AutomationNavigation, signal: AbortSignal): Promise<unknown> {
  const tool = tools.get(call.name);
  if (!tool) throw new Error('Unknown uav-gcs tool.');
  const args = call.arguments === undefined ? {} : call.arguments;
  if (!tool.validate(args)) throw new Error(`Invalid tool arguments. ${validator.errorsText(tool.validate.errors)}`);
  signal.throwIfAborted();

  const checkClient = async () => {
    const { clients, endpoint } = await getAutomationStatus();
    const client = clients.find(candidate => candidate.id === call.clientId);
    if (!endpoint || !client || (tool.scope && !client.scopes.includes(tool.scope))) {
      throw new Error('MCP client access ended.');
    }
  };

  const writeActivity = (action: string, level: 'info' | 'warn') => appendAppLog({
    level, scope: 'mcp', message: `${call.clientName}: ${call.name} ${action}`,
  });

  try {
    await checkClient();
    signal.throwIfAborted();
    if (call.name !== 'task_status') writeActivity('requested', 'info');
    const result = await tool.run(args, {
      ...navigation,
      clientId: call.clientId,
      clientName: call.clientName,
      signal,
      authorizePath: async (path, access) => {
        signal.throwIfAborted();
        const authorized = await invoke<string>('mcp_validate_path', { clientId: call.clientId, path, access });
        signal.throwIfAborted();
        return authorized;
      },
      startTask: (label, work) => {
        signal.throwIfAborted();
        return startAutomationTask({ id: call.clientId, name: call.clientName }, label, work, checkClient);
      },
    });
    return result;
  } catch (error) {
    if (!signal.aborted) writeActivity('failed', 'warn');
    throw error;
  }
}
