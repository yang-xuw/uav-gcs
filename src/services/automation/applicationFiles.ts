import type { AutomationContext, AutomationTaskContext } from './types';

const activeOutputs = new Set<string>();

export function requireExtension(path: string, extensions: readonly string[]): void {
  if (!extensions.some(extension => path.toLowerCase().endsWith(`.${extension}`))) {
    throw new Error(`Choose a file with one of these extensions: ${extensions.map(extension => `.${extension}`).join(', ')}.`);
  }
}

/** Serialize automation writes to the same authorized destination. */
export async function writeAuthorizedOutput<T>(
  context: AutomationContext,
  task: AutomationTaskContext,
  path: string,
  extensions: readonly string[],
  write: (authorized: string) => Promise<T>,
): Promise<T> {
  requireExtension(path, extensions);
  const authorized = await context.authorizePath(path, 'write');
  requireExtension(authorized, extensions);
  if (activeOutputs.has(authorized)) throw new Error('The output file is already in use by an automation task.');
  activeOutputs.add(authorized);
  try {
    task.signal.throwIfAborted();
    return await write(authorized);
  } finally {
    activeOutputs.delete(authorized);
  }
}
