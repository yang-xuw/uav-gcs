import type { SessionArchiveV1 } from './archiveFormat';
import { parseSessionArchive } from './archiveSchema';

export async function readArchive(bytes: ArrayBuffer, signal?: AbortSignal): Promise<SessionArchiveV1> {
  signal?.throwIfAborted();
  if (typeof Worker === 'undefined') return parseSessionArchive(bytes);
  const worker = new Worker(new URL('./archiveReader.worker.ts', import.meta.url), { type: 'module' });
  let abort: (() => void) | undefined;
  try {
    return await new Promise<SessionArchiveV1>((resolve, reject) => {
      abort = () => reject(signal?.reason);
      signal?.addEventListener('abort', abort, { once: true });
      worker.onmessage = (event: MessageEvent<{ archive?: SessionArchiveV1; error?: string; }>) => {
        if (event.data.archive) resolve(event.data.archive);
        else reject(new Error(event.data.error ?? 'Could not read archive'));
      };
      worker.onerror = event => reject(new Error(event.message || 'Archive reader failed'));
      worker.onmessageerror = () => reject(new Error('Could not transfer archive data'));
      worker.postMessage(bytes, [bytes]);
    });
  } finally {
    if (abort) signal?.removeEventListener('abort', abort);
    worker.terminate();
  }
}
