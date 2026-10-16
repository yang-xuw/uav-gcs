import { beforeEach, describe, expect, it, vi } from 'vitest';

describe('recent documents store', () => {
  beforeEach(() => {
    window.localStorage.clear();
    vi.resetModules();
  });

  it('moves reopened documents to the top without duplicates', async () => {
    const { useRecentDocumentsStore } = await import('@src/store/useRecentDocumentsStore');
    const store = useRecentDocumentsStore.getState();
    store.addDocument({ path: '/logs/a.hlog', name: 'a.hlog', kind: 'hlog' });
    store.addDocument({ path: '/logs/b.ulg', name: 'b.ulg', kind: 'ulg' });
    store.addDocument({ path: '/logs/a.hlog', name: 'a.hlog', kind: 'hlog' });

    expect(useRecentDocumentsStore.getState().documents.map((item) => item.path)).toEqual([
      '/logs/a.hlog',
      '/logs/b.ulg',
    ]);
  });

  it('retains at most ten documents and persists removals', async () => {
    const { useRecentDocumentsStore } = await import('@src/store/useRecentDocumentsStore');
    for (let index = 0; index < 12; index += 1) {
      useRecentDocumentsStore.getState().addDocument({
        path: `/logs/${index}.hlog`,
        name: `${index}.hlog`,
        kind: 'hlog',
      });
    }
    useRecentDocumentsStore.getState().removeDocument('/logs/11.hlog');

    expect(useRecentDocumentsStore.getState().documents).toHaveLength(9);
    expect(window.localStorage.getItem('uav-gcs-recent-documents-v1')).not.toContain('/logs/11.hlog');
  });
});
