import { save } from '@tauri-apps/plugin-dialog';
import type { LogParameterSnapshot } from '../models/logParameters';
import { createParameterProfile } from './mavlink/hammer/parameters/profile';
import { writeParameterProfileFile } from './SessionBridge';

export function snapshotTime(timestampUs: string): string {
  const time = BigInt(timestampUs);
  return `${time / 1_000_000n}.${(time % 1_000_000n).toString().padStart(6, '0')} s`;
}

function serializeLogParameters(snapshot: LogParameterSnapshot): string {
  return `${JSON.stringify(createParameterProfile(snapshot.parameters, null, 'all'), null, 2)}\n`;
}

export async function writeLogParameters(path: string, snapshot: LogParameterSnapshot): Promise<void> {
  await writeParameterProfileFile(path, serializeLogParameters(snapshot));
}

/** Capture the complete selected snapshot before opening the asynchronous file dialog. */
export async function exportLogParameters(snapshot: LogParameterSnapshot, current: () => boolean): Promise<string | null> {
  const content = serializeLogParameters(snapshot);
  const path = await save({ title: 'Export log parameters',
    defaultPath: `hlg-parameters-${snapshot.timestampUs}.json`, filters: [{ name: 'Parameter files', extensions: ['json'] }] });
  if (!path || !current()) return null;
  await writeParameterProfileFile(path, content);
  return path;
}
