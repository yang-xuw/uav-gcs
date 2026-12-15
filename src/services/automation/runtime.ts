import Ajv, { type ValidateFunction } from 'ajv';
import { invoke } from '@tauri-apps/api/core';
import { appendAppLog } from '../../store/useAppLogStore';
import { applicationTools } from './applicationTools';
import { getAutomationStatus } from './bridge';
import { deviceTools } from './deviceTools';
import { cancelTask, getTaskStatus, revokeClientTasks, startAutomationTask } from './jobs';
import { lanTransferTools } from './lanTransfer';
import type {
  AutomationArguments, AutomationCall, AutomationEffect, AutomationNavigation, AutomationScope, AutomationTool,
  AutomationToolAnnotations, AutomationToolDefinition,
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
    effect: 'read',
    inputSchema: taskInputSchema,
    run: ({ taskId }, { clientId }) => getTaskStatus(clientId, taskId as string),
  },
  {
    name: 'task_cancel',
    description: 'Request cancellation of an automation task you started, such as an actuator test or repeat transmission. Check task_status for the final result.',
    effect: 'destructive-idempotent',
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

// Tools in these scopes reach devices, other computers or the operating system.
const openWorldScopes: ReadonlySet<AutomationScope> = new Set(['connection', 'device_read', 'device_maintenance', 'lan_transfer']);

function toolAnnotations(effect: AutomationEffect, scope: AutomationScope | undefined): AutomationToolAnnotations {
  const openWorldHint = scope !== undefined && openWorldScopes.has(scope);
  if (effect === 'read') return { readOnlyHint: true, openWorldHint };
  return {
    readOnlyHint: false,
    destructiveHint: effect === 'destructive' || effect === 'destructive-idempotent',
    idempotentHint: effect === 'idempotent' || effect === 'destructive-idempotent',
    openWorldHint,
  };
}

export const toolDefinitions = [...applicationTools, ...deviceTools, ...lanTransferTools, ...taskTools].map(
  ({ run, effect, ...definition }): AutomationToolDefinition => {
    if (tools.has(definition.name)) throw new Error(`Duplicate automation tool ${definition.name}.`);
    const inputSchema = { additionalProperties: false, ...definition.inputSchema };
    const validate = validator.compile<AutomationArguments>(inputSchema);
    tools.set(definition.name, { run, scope: definition.scope, validate });
    return { ...definition, annotations: toolAnnotations(effect, definition.scope), inputSchema };
  },
);

export { revokeClientTasks };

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
      resolvePath: async (path, access) => {
        signal.throwIfAborted();
        const resolved = await invoke<string>('mcp_resolve_path', { path, access });
        signal.throwIfAborted();
        return resolved;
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
