import { parseSessionArchive } from './archiveSchema';

self.onmessage = (event: MessageEvent<string>) => {
  try {
    self.postMessage({ archive: parseSessionArchive(event.data) });
  } catch (error) {
    self.postMessage({ error: error instanceof Error ? error.message : String(error) });
  }
};
