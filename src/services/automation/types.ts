export const AUTOMATION_SCOPES = ['workspace', 'data', 'connection', 'device_read', 'device_maintenance'] as const;

export type AutomationScope = typeof AUTOMATION_SCOPES[number];
export type AutomationArguments = Record<string, unknown>;

export interface AutomationToolDefinition {
  name: string;
  description: string;
  scope?: AutomationScope;
  inputSchema: {
    type: 'object';
    properties?: Record<string, unknown>;
    required?: readonly string[];
    additionalProperties?: boolean;
  };
}

export interface AutomationTool extends AutomationToolDefinition {
  run: (args: AutomationArguments, context: AutomationContext) => unknown | Promise<unknown>;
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
  authorizePath: (path: string, access: 'read' | 'write') => Promise<string>;
  startTask: (
    label: string,
    work: (task: AutomationTaskContext) => Promise<unknown>,
  ) => { taskId: string; state: 'running'; };
}

export interface AutomationClientOptions {
  name: string;
  scopes: AutomationScope[];
  directories: string[];
}

export interface AutomationClient extends AutomationClientOptions {
  id: string;
  revision: number;
}

export interface AutomationPermissionReview {
  id: string;
  scopes: AutomationScope[];
  directories: string[];
}

export interface AutomationPermissionRequest extends AutomationPermissionReview {
  clientId: string;
  reason: string | null;
  state: 'pending' | 'approved' | 'denied' | 'superseded';
}

export interface AutomationStatus {
  endpoint: string | null;
  clients: AutomationClient[];
  defaultDirectory: string | null;
  permissionRequests: AutomationPermissionRequest[];
}

export interface AutomationCall {
  id: string;
  name: string;
  arguments?: unknown;
  clientId: string;
  clientName: string;
}
