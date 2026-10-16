import { create } from 'zustand';

/** 'ugs' or a file parser ID supplied by the backend registry. */
export type RecentDocumentKind = string;

export interface RecentDocument {
  path: string;
  name: string;
  kind: RecentDocumentKind;
  lastOpenedAtMs: number;
}

interface RecentDocumentsState {
  documents: RecentDocument[];
  addDocument: (document: Omit<RecentDocument, 'lastOpenedAtMs'>) => void;
  removeDocument: (path: string) => void;
  clearDocuments: () => void;
}

const STORAGE_KEY = 'uav-gcs-recent-documents-v1';
const MAX_RECENT_DOCUMENTS = 10;

function isRecentDocument(value: unknown): value is RecentDocument {
  if (!value || typeof value !== 'object') return false;
  const item = value as Partial<RecentDocument>;
  return typeof item.path === 'string'
    && typeof item.name === 'string'
    && typeof item.kind === 'string' && item.kind.length > 0
    && typeof item.lastOpenedAtMs === 'number';
}

export function loadRecentDocuments(): RecentDocument[] {
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? '[]');
    return Array.isArray(parsed)
      ? parsed.filter(isRecentDocument).slice(0, MAX_RECENT_DOCUMENTS)
      : [];
  } catch {
    return [];
  }
}

function persist(documents: RecentDocument[]) {
  window.localStorage.setItem(STORAGE_KEY, JSON.stringify(documents));
}

export const useRecentDocumentsStore = create<RecentDocumentsState>((set) => ({
  documents: loadRecentDocuments(),

  addDocument: (document) => set((state) => {
    const documents = [
      { ...document, lastOpenedAtMs: Date.now() },
      ...state.documents.filter((item) => item.path !== document.path),
    ].slice(0, MAX_RECENT_DOCUMENTS);
    persist(documents);
    return { documents };
  }),

  removeDocument: (path) => set((state) => {
    const documents = state.documents.filter((item) => item.path !== path);
    persist(documents);
    return { documents };
  }),

  clearDocuments: () => {
    persist([]);
    set({ documents: [] });
  },
}));
