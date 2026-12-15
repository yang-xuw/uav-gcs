import type { SessionConfig } from '../../models/session';
import type { SessionState } from '../../store/session/types';
import { useSessionStore } from '../../store/useSessionStore';
import type { AutomationArguments, AutomationEffect, AutomationScope, AutomationTool } from './types';

export const identifier = { type: 'string', minLength: 1, maxLength: 512 };
export const pathProperty = { type: 'string', minLength: 1, maxLength: 4096, pattern: '^[^\\u0000]+$' };
export const generationProperty = { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER };
export const peerProperty = { anyOf: [identifier, { type: 'null' }], description: 'A peer ID, or null for all peers.' };
export const sessionProperties = { sessionId: identifier, generation: generationProperty };
export const sessionRequired = ['sessionId', 'generation'] as const;

export function applicationTool(
  name: string, scope: AutomationScope, effect: AutomationEffect, description: string,
  properties: Record<string, unknown>, required: readonly string[], run: AutomationTool['run'],
): AutomationTool {
  return { name, scope, effect, description, inputSchema: { type: 'object', properties, required, additionalProperties: false }, run };
}

export function stringArg(args: AutomationArguments, key: string): string {
  const value = args[key];
  if (typeof value !== 'string') throw new Error(`${key} must be a string.`);
  return value;
}

export function objectArg(value: unknown, key: string): AutomationArguments {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${key} must be an object.`);
  return Object.fromEntries(Object.entries(value));
}

export function numberArg(args: AutomationArguments, key: string): number {
  const value = args[key];
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(`${key} must be a finite number.`);
  return value;
}

export function booleanArg(args: AutomationArguments, key: string): boolean {
  const value = args[key];
  if (typeof value !== 'boolean') throw new Error(`${key} must be a boolean.`);
  return value;
}

export function enumArg<const T extends string>(args: AutomationArguments, key: string, choices: readonly T[]): T {
  const value = choices.find(choice => choice === args[key]);
  if (value === undefined) throw new Error(`${key} must be one of ${choices.join(', ')}.`);
  return value;
}

export function stringList(value: unknown, key: string): string[] {
  if (!Array.isArray(value)) throw new Error(`${key} must be an array.`);
  return value.map(item => stringArg({ item }, 'item'));
}

export function peerArg(args: AutomationArguments): string | null {
  return args.peerId == null ? null : stringArg(args, 'peerId');
}

export interface ApplicationTarget {
  state: SessionState;
  config: SessionConfig;
  sessionId: string;
  generation: number;
}

export function readSessionTarget(args: AutomationArguments, state = useSessionStore.getState()): ApplicationTarget {
  const sessionId = stringArg(args, 'sessionId');
  const generation = numberArg(args, 'generation');
  if (!Object.hasOwn(state.sessionsById, sessionId)) throw new Error('The session no longer exists.');
  const config = state.sessionsById[sessionId];
  if ((state.sessionGenerationById[sessionId] ?? 0) !== generation) {
    throw new Error('The session generation changed. List sessions again.');
  }
  return { state, config, sessionId, generation };
}

export function currentSessionTarget(target: ApplicationTarget): ApplicationTarget {
  const current = readSessionTarget({ sessionId: target.sessionId, generation: target.generation });
  if (current.config !== target.config) throw new Error('The session configuration changed during this operation.');
  return current;
}

export function sessionTimestampBasis(config: SessionConfig): 'unix' | 'source' | 'recorded' {
  if (config.transport.kind !== 'file') return 'unix';
  // Older UGS snapshots do not persist the original clock type.
  return config.transport.path.toLowerCase().endsWith('.ugs') ? 'recorded' : 'source';
}

export const offsetProperty = { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER };
export const pageProperties = { offset: offsetProperty, limit: { type: 'integer', minimum: 1, maximum: 100 } };

export function pageWindow(args: AutomationArguments, limit = 50): { offset: number; limit: number } {
  return {
    offset: args.offset === undefined ? 0 : numberArg(args, 'offset'),
    limit: args.limit === undefined ? limit : numberArg(args, 'limit'),
  };
}

export function arrayPage<T>(items: readonly T[], args: AutomationArguments) {
  const { offset, limit } = pageWindow(args);
  const end = Math.min(items.length, offset + limit);
  return { offset, total: items.length, items: items.slice(offset, end), nextOffset: end < items.length ? end : null };
}

/** Keep paging work and serialized output bounded even when filters are highly selective. */
export function boundedPage<T, R>(
  source: { length: number; at: (index: number) => T | undefined }, args: AutomationArguments,
  project: (item: T, index: number) => R | undefined,
  bounds: { start?: number; end?: number } = {},
) {
  const { offset, limit } = pageWindow(args);
  const end = bounds.end ?? source.length;
  const start = Math.max(bounds.start ?? 0, offset);
  const scanEnd = Math.min(end, start + 8192);
  const items: R[] = [];
  const encoder = new TextEncoder();
  let size = 0;
  let index = start;
  for (; index < scanEnd && items.length < limit; index++) {
    const input = source.at(index);
    if (input === undefined) continue;
    const item = project(input, index);
    if (item === undefined) continue;
    const bytes = encoder.encode(JSON.stringify(item)).length + 1;
    if (bytes > 192 * 1024) throw new Error('A record exceeded the inline response limit. Use a narrower selection or export.');
    if (size + bytes > 192 * 1024) break;
    items.push(item);
    size += bytes;
  }
  return { offset: start, retainedCount: source.length, items, nextOffset: index < end ? index : null };
}
