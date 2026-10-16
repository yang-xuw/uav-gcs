import type { BufferLimits, SessionConfig } from './session';

export const MIB = 1024 * 1024;
export const DEFAULT_CACHE_BUDGET_BYTES = 512 * MIB;
export const DEFAULT_SESSION_CACHE_BYTES = 128 * MIB;
export const DEFAULT_MAX_RAW_FRAMES = 10000;
export const MIN_RAW_FRAMES = 100;
export const MAX_RAW_FRAMES = 100000;
export const DEFAULT_MAX_SAMPLES_PER_CHANNEL = 5000000;
export const MIN_SAMPLES_PER_CHANNEL = 100;
export const MAX_SAMPLES_PER_CHANNEL = 5000000;
export const DEFAULT_MAX_DECODED_MESSAGES = 500;
export const DEFAULT_MAX_LOGS = 500;

export type ResolvedBufferLimits = Required<BufferLimits>;

function bounded(value: unknown, fallback: number, min: number, max: number): number {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.max(min, Math.min(max, Math.trunc(value))) : fallback;
}

export function normalizeBufferLimits(value?: BufferLimits): ResolvedBufferLimits {
  return {
    rawFrames: bounded(value?.rawFrames, DEFAULT_MAX_RAW_FRAMES, MIN_RAW_FRAMES, MAX_RAW_FRAMES),
    numericSamplesPerChannel: bounded(value?.numericSamplesPerChannel, DEFAULT_MAX_SAMPLES_PER_CHANNEL, MIN_SAMPLES_PER_CHANNEL, MAX_SAMPLES_PER_CHANNEL),
    decodedMessages: bounded(value?.decodedMessages, DEFAULT_MAX_DECODED_MESSAGES, 1, 10000),
    logs: bounded(value?.logs, DEFAULT_MAX_LOGS, 1, 10000),
    memoryBytes: bounded(value?.memoryBytes, DEFAULT_SESSION_CACHE_BYTES, 16 * MIB, DEFAULT_CACHE_BUDGET_BYTES),
  };
}

export const DEFAULT_BUFFER_LIMITS = normalizeBufferLimits();

const limitsCache = new WeakMap<SessionConfig, ResolvedBufferLimits>();
export function sessionBufferLimits(config?: SessionConfig): ResolvedBufferLimits {
  if (!config) return DEFAULT_BUFFER_LIMITS;
  let limits = limitsCache.get(config);
  if (!limits) {
    limits = normalizeBufferLimits(config.limits);
    limitsCache.set(config, limits);
  }
  return limits;
}

export function normalizeChannelSampleLimit(value: number | undefined): number {
  return normalizeBufferLimits({ numericSamplesPerChannel: value }).numericSamplesPerChannel;
}
