export const AUTOMATION_SCOPES = [
  'workspace', 'data', 'connection', 'device_read', 'device_maintenance', 'lan_transfer', 'access',
] as const;

export type AutomationScope = typeof AUTOMATION_SCOPES[number];
export type AutomationArguments = Record<string, unknown>;

/**
 * How a tool changes its environment. `destructive` tools may overwrite or remove data, stop work
 * or act on hardware; `idempotent` tools have no further effect when repeated with the same arguments.
 */
export type AutomationEffect = 'read' | 'additive' | 'idempotent' | 'destructive' | 'destructive-idempotent';

export interface AutomationInputSchema {
  type: 'object';
  properties?: Record<string, unknown>;
  required?: readonly string[];
  additionalProperties?: boolean;
}

export interface AutomationTool {
  name: string;
  description: string;
  scope?: AutomationScope;
  effect: AutomationEffect;
  inputSchema: AutomationInputSchema;
  run: (args: AutomationArguments, context: AutomationContext) => unknown | Promise<unknown>;
}

/** MCP tool annotations; all of them are hints to the client. */
export interface AutomationToolAnnotations {
  readOnlyHint: boolean;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
  openWorldHint: boolean;
}

/** The catalog entry registered with the native MCP server. */
export interface AutomationToolDefinition {
  name: string;
  description: string;
  scope?: AutomationScope;
  annotations: AutomationToolAnnotations;
  inputSchema: AutomationInputSchema;
}

export interface AutomationNavigation {
  selectSection: (section: 'live' | 'logs' | 'tools') => void;
  selectTool: (tool: 'overview' | 'firmware' | 'cdc-firmware' | 'diagnostics') => void;
  openSettings: () => void;
}

export interface AutomationTaskContext {
  taskId: string;
  signal: AbortSignal;
  update: (progress: unknown) => void;
  checkAccess: () => Promise<void>;
  setCancellable: (cancellable: boolean) => void;
}

export interface AutomationContext extends AutomationNavigation {
  clientId: string;
  clientName: string;
  signal: AbortSignal;
  /** Canonical absolute path; reads require a regular file, writes an existing parent directory. */
  resolvePath: (path: string, access: 'read' | 'write') => Promise<string>;
  startTask: (
    label: string,
    work: (task: AutomationTaskContext) => Promise<unknown>,
  ) => { taskId: string; state: 'running'; };
}

export interface AutomationClientOptions {
  name: string;
  scopes: AutomationScope[];
}

export interface AutomationClient extends AutomationClientOptions {
  id: string;
  revision: number;
}

export interface AutomationPermissionRequest {
  id: string;
  scopes: AutomationScope[];
  clientId: string;
  reason: string | null;
  state: 'pending' | 'approved' | 'denied' | 'superseded';
}

export interface AutomationStatus {
  endpoint: string | null;
  clients: AutomationClient[];
  permissionRequests: AutomationPermissionRequest[];
}

export interface AutomationCall {
  id: string;
  name: string;
  arguments?: unknown;
  clientId: string;
  clientName: string;
}
