import type { AutomationContext, AutomationTaskContext } from './types';

const activeOutputs = new Set<string>();

export function requireExtension(path: string, extensions: readonly string[]): void {
  if (!extensions.some(extension => path.toLowerCase().endsWith(`.${extension}`))) {
    throw new Error(`Choose a file with one of these extensions: ${extensions.map(extension => `.${extension}`).join(', ')}.`);
  }
}

/** Serialize automation writes to the same destination. */
export async function writeAutomationOutput<T>(
  context: AutomationContext,
  task: AutomationTaskContext,
  path: string,
  extensions: readonly string[],
  write: (resolved: string) => Promise<T>,
): Promise<T> {
  requireExtension(path, extensions);
  const resolved = await context.resolvePath(path, 'write');
  requireExtension(resolved, extensions);
  if (activeOutputs.has(resolved)) throw new Error('The output file is already in use by an automation task.');
  activeOutputs.add(resolved);
  try {
    task.signal.throwIfAborted();
    return await write(resolved);
  } finally {
    activeOutputs.delete(resolved);
  }
}
