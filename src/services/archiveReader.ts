import type { SessionArchiveV1 } from './archiveFormat';
import { parseSessionArchive } from './archiveSchema';

export async function readArchive(archiveJson: string): Promise<SessionArchiveV1> {
  if (typeof Worker === 'undefined') return parseSessionArchive(archiveJson);
  const worker = new Worker(new URL('./archiveReader.worker.ts', import.meta.url), { type: 'module' });
  try {
    return await new Promise<SessionArchiveV1>((resolve, reject) => {
      worker.onmessage = (event: MessageEvent<{ archive?: SessionArchiveV1; error?: string; }>) => {
        if (event.data.archive) resolve(event.data.archive);
        else reject(new Error(event.data.error ?? 'Could not read archive'));
      };
      worker.onerror = event => reject(new Error(event.message || 'Archive reader failed'));
      worker.onmessageerror = () => reject(new Error('Could not transfer archive data'));
      worker.postMessage(archiveJson);
    });
  } finally {
    worker.terminate();
  }
}
