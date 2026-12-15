import { useAppLogStore } from '../../store/useAppLogStore';
import { useSessionStore } from '../../store/useSessionStore';
import { filterDiagnostics, formatDiagnostics } from '../appDiagnostics';
import { getAppRuntimeInfo, saveDiagnosticsLog } from '../SessionBridge';
import { applicationTool, boundedPage, enumArg, pageProperties, pathProperty, stringArg } from './applicationArguments';
import { writeAutomationOutput } from './applicationFiles';
import type { AutomationArguments, AutomationTool } from './types';

const levels = ['all', 'debug', 'info', 'warn', 'error'] as const;
const diagnosticsFilter = { level: { enum: levels }, query: { type: 'string', maxLength: 256 } };

function diagnosticsEntries(args: AutomationArguments) {
  return filterDiagnostics(useAppLogStore.getState().entries, args.query === undefined ? '' : stringArg(args, 'query'),
    args.level === undefined ? 'all' : enumArg(args, 'level', levels));
}

export const applicationDiagnostics: AutomationTool[] = [
  applicationTool('app_runtime', 'data', 'read', 'Read the application build, platform and current diagnostics and memory summary.', {}, [], async () => {
    const runtime = await getAppRuntimeInfo();
    const { cacheBudgetBytes, cacheEstimatedBytes, memoryMonitorError, resourceStats } = useSessionStore.getState();
    return { ...runtime, diagnosticsCount: useAppLogStore.getState().entries.length,
      resources: { cacheBudgetBytes, cacheEstimatedBytes, memoryMonitorError, delivery: resourceStats } };
  }),

  applicationTool('diagnostics_list', 'data', 'read', 'List recent application diagnostics with optional level and text filters. Page offsets are relative to the currently retained buffer.',
    { ...diagnosticsFilter, ...pageProperties }, [], args => {
      const page = boundedPage(diagnosticsEntries(args), args, entry => ({
        ...entry, scope: entry.scope.slice(0, 256), message: entry.message.slice(0, 512),
        truncated: entry.scope.length > 256 || entry.message.length > 512,
      }));
      return { ...page, timestampBasis: 'unix', timestampUnit: 'ms' };
    }),

  applicationTool('diagnostics_clear', 'data', 'destructive-idempotent', 'Clear retained application diagnostics.',
    {}, [], () => {
      const { entries, clear } = useAppLogStore.getState();
      clear();
      return { cleared: entries.length };
    }),

  applicationTool('diagnostics_export', 'data', 'destructive-idempotent', 'Export the matching retained application diagnostic entries to a .log or .txt file at an absolute path.',
    { ...diagnosticsFilter, path: pathProperty }, ['path'], (args, context) => {
      const entries = diagnosticsEntries(args);
      if (!entries.length) throw new Error('No diagnostics match the filter.');
      const requestedPath = stringArg(args, 'path');
      return context.startTask('Export diagnostics', task => writeAutomationOutput(context, task, requestedPath, ['log', 'txt'], async path => {
        const content = formatDiagnostics(entries);
        task.setCancellable(false);
        await saveDiagnosticsLog(path, content);
        return { path, written: entries.length };
      }));
    }),
];
