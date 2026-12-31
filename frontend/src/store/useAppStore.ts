import { create } from 'zustand';
import {
  fetchDocumentDetail as fetchDocumentDetailAPI,
  fetchDocuments as fetchDocumentsAPI,
} from '../api/documents';
import {
  findCachedDocumentById,
  readCachedDocuments,
  writeCachedDocuments,
} from '../offline/documentRepository';
import { getPendingUploadCount } from '../offline/uploadQueue';
import type { DocumentItem } from '../types/document';
import type { ReaderQaHistoryItem, ReaderQaPreferences } from '../types/readerQa';
import {
  loadReadingPreferences,
  normalizeReadingPreferences,
  saveReadingPreferences,
  type ReadingPreferences,
} from '../lib/readingPreferences';
import {
  loadReaderQaPreferences,
  normalizeReaderQaPreferences,
  saveReaderQaPreferences,
} from '../lib/readerQaPreferences';
import {
  loadTtsPreferences,
  normalizeTtsPreferences,
  saveTtsPreferences,
  type TtsPreferences,
} from '../lib/ttsPreferences';
import {
  createDefaultPodcastPresetStore,
  loadPodcastPresetStore,
  savePodcastPresetStore,
  updatePresetInStore,
  type PodcastPreset,
  type PodcastPresetId,
  type PodcastPresetStore,
} from '../lib/podcastPresets';
import { isDocumentReadyToRead } from '../lib/documentReadiness';
import { createAudioSlice, type AudioSlice } from './audioSlice';
import {
  applyAestheticToDocument,
  loadAestheticPreference,
  saveAestheticPreference,
  type AestheticId,
} from '../lib/aestheticPreferences';

export type { AudioKind, AudioSlice, TranscriptItem } from './audioSlice';

type Theme = 'light' | 'dark';
const THEME_PREFERENCE_STORAGE_KEY = 'readverse_theme_preference';

function readStoredThemePreference(): Theme | null {
  if (typeof window === 'undefined') return null;
  try {
    const value = window.localStorage.getItem(THEME_PREFERENCE_STORAGE_KEY);
    return value === 'light' || value === 'dark' ? value : null;
  } catch {
    return null;
  }
}

export function resolveInitialTheme(): Theme {
  return readStoredThemePreference() ??
    (typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
}

type FabPanel = 'text' | 'link' | 'file' | 'voice' | null;
export type InsightCitation = {
  id: string;
  title: string;
  docId?: string | null;
  content?: string | null;
  sectionTitle?: string | null;
  sourceLabel?: string | null;
};
export type InsightData = {
  text: string;
  docId?: string | null;
  chunkId?: string | null;
  phrase?: string | null;
  sourceLabel?: string | null;
  relatedCount?: number;
  paragraphId?: string | null;
  isSameDoc?: boolean;
  citations: InsightCitation[];
} | null;

export type WormholeTarget = {
  resumeReading?: boolean;
  docId: string;
  paragraphId?: string | null;
  paragraphIndex: number;
  paragraphPreview?: string | null;
  transcriptId?: string | null;
  triggeredAt: number;
} | null;

export interface AppState extends AudioSlice {
  theme: Theme;
  toggleTheme: () => void;
  syncSystemTheme: (isDark: boolean) => void;
  aesthetic: AestheticId;
  setAesthetic: (aesthetic: AestheticId) => void;
  activeCategory: string;
  setCategory: (category: string) => void;
  isDrawerOpen: boolean;
  setDrawerOpen: (isOpen: boolean) => void;
  activeFabPanel: FabPanel;
  setFabPanel: (panel: FabPanel) => void;
  isInsightOpen: boolean;
  currentInsight: InsightData;
  openInsight: (data: InsightData) => void;
  closeInsight: () => void;
  isDigestBannerVisible: boolean;
  dismissDigestBanner: () => void;
  documents: DocumentItem[];
  pendingUploadCount: number;
  isUsingOfflineDocuments: boolean;
  isDocumentsLoading: boolean;
  documentsError: string | null;
  initialFetchDeferred: boolean;
  refreshPendingUploadCount: () => void;
  hydrateDocumentsFromCache: (options?: { markOffline?: boolean }) => void;
  fetchDocuments: (options?: { silent?: boolean }) => Promise<void>;
  findDocumentById: (documentId: string) => DocumentItem | null;
  ensureDocumentDetail: (document: DocumentItem | string | null | undefined) => Promise<DocumentItem | null>;
  currentReadingDocument: DocumentItem | null;
  setCurrentReadingDocument: (document: DocumentItem | null) => void;
  isReaderQaOpen: boolean;
  setReaderQaOpen: (isOpen: boolean) => void;
  readerQaHistoryByDocId: Record<string, ReaderQaHistoryItem[]>;
  appendReaderQaHistory: (documentId: string, item: ReaderQaHistoryItem) => void;
  clearReaderQaHistory: (documentId?: string) => void;
  pendingWormholeTarget: WormholeTarget;
  setPendingWormholeTarget: (target: WormholeTarget) => void;
  clearPendingWormholeTarget: () => void;
  readingPreferences: ReadingPreferences;
  updateReadingPreferences: (partial: Partial<ReadingPreferences>) => void;
  resetReadingPreferences: () => void;
  readerQaPreferences: ReaderQaPreferences;
  updateReaderQaPreferences: (partial: Partial<ReaderQaPreferences>) => void;
  resetReaderQaPreferences: () => void;
  ttsPreferences: TtsPreferences;
  updateTtsPreferences: (partial: Partial<TtsPreferences>) => void;
  resetTtsPreferences: () => void;
  podcastPresetStore: PodcastPresetStore;
  updatePodcastPreset: (id: PodcastPresetId, partial: Partial<Omit<PodcastPreset, 'id'>>) => void;
  setDefaultPodcastPreset: (id: PodcastPresetId) => void;
  resetPodcastPresets: () => void;
  settingsFocusSection: 'podcast' | 'byok' | null;
  setSettingsFocusSection: (section: 'podcast' | 'byok' | null) => void;
}

const hasFullDocumentContent = (document: DocumentItem | null | undefined): document is DocumentItem =>
  Boolean(document && document.content_is_preview !== true && isDocumentReadyToRead(document));

const upsertDocument = (documents: DocumentItem[], document: DocumentItem): DocumentItem[] => {
  const index = documents.findIndex((item) => item.id === document.id);
  if (index === -1) {
    return [document, ...documents];
  }
  const next = [...documents];
  next[index] = document;
  return next;
};

const mergeDocumentListWithKnownFullContent = (
  incoming: DocumentItem[],
  knownDocuments: DocumentItem[],
): DocumentItem[] => {
  const fullById = new Map<string, DocumentItem>();
  knownDocuments.forEach((document) => {
    if (hasFullDocumentContent(document)) {
      fullById.set(document.id, document);
    }
  });

  return incoming.map((document) => {
    if (document.content_is_preview !== true) {
      return document;
    }
    const knownFull = fullById.get(document.id);
    if (!knownFull) {
      return document;
    }
    return {
      ...document,
      raw_content: knownFull.raw_content,
      raw_content_length:
        document.raw_content_length ?? knownFull.raw_content_length ?? knownFull.raw_content.length,
      content_is_preview: false,
    };
  });
};

let latestDocumentFetchId = 0;

export const useAppStore = create<AppState>((set, get, api) => ({
  theme: resolveInitialTheme(),
  aesthetic: loadAestheticPreference(),
  setAesthetic: (aesthetic) => set((state) => {
    const resolved = saveAestheticPreference(aesthetic);
    applyAestheticToDocument(resolved, state.theme);
    return { aesthetic: resolved };
  }),
  syncSystemTheme: (isDark) => {
    if (readStoredThemePreference() !== null) return;
    applyAestheticToDocument(get().aesthetic, isDark ? 'dark' : 'light');
    set({ theme: isDark ? 'dark' : 'light' });
  },
  toggleTheme: () => set((state) => {
    const newTheme = state.theme === 'light' ? 'dark' : 'light';
    try {
      if (typeof window !== 'undefined') window.localStorage.setItem(THEME_PREFERENCE_STORAGE_KEY, newTheme);
    } catch {
      // Storage may be disabled in the WebView.
    }
    applyAestheticToDocument(state.aesthetic, newTheme);
    return { theme: newTheme };
  }),
  activeCategory: '全部',
  setCategory: (category) => set({ activeCategory: category }),
  isDrawerOpen: false,
  setDrawerOpen: (isOpen) => set({ isDrawerOpen: isOpen }),
  activeFabPanel: null,
  setFabPanel: (panel) => set({ activeFabPanel: panel }),
  isInsightOpen: false,
  currentInsight: null,
  openInsight: (data) => set({ isInsightOpen: true, currentInsight: data }),
  closeInsight: () => set({ isInsightOpen: false, currentInsight: null }),
  isDigestBannerVisible: true,
  dismissDigestBanner: () => set({ isDigestBannerVisible: false }),
  documents: [],
  pendingUploadCount: getPendingUploadCount(),
  isUsingOfflineDocuments: false,
  isDocumentsLoading: false,
  documentsError: null,
  initialFetchDeferred: false,
  refreshPendingUploadCount: () => set({ pendingUploadCount: getPendingUploadCount() }),
  hydrateDocumentsFromCache: (options) => {
    const cachedDocuments = readCachedDocuments();
    if (cachedDocuments.length === 0) {
      return;
    }
    set({
      documents: cachedDocuments,
      isUsingOfflineDocuments: Boolean(options?.markOffline),
      documentsError: null,
    });
  },
  fetchDocuments: async (options) => {
    const fetchId = ++latestDocumentFetchId;
    const shouldShowLoading = !options?.silent;
    set({ isDocumentsLoading: shouldShowLoading, documentsError: null });
    try {
      const documents = await fetchDocumentsAPI();
      if (fetchId !== latestDocumentFetchId) {
        return;
      }
      const cachedDocuments = readCachedDocuments();
      const documentsWithKnownContent = mergeDocumentListWithKnownFullContent(documents, [
        ...get().documents,
        ...cachedDocuments,
      ]);
      writeCachedDocuments(documentsWithKnownContent);
      set({
        documents: documentsWithKnownContent,
        isDocumentsLoading: false,
        isUsingOfflineDocuments: false,
        initialFetchDeferred: false,
      });
    } catch (error) {
      if (fetchId !== latestDocumentFetchId) {
        return;
      }
      const message = error instanceof Error ? error.message : 'Failed to fetch documents';
      const cachedDocuments = readCachedDocuments();
      if (cachedDocuments.length > 0) {
        set({
          documents: cachedDocuments,
          isDocumentsLoading: false,
          documentsError: null,
          isUsingOfflineDocuments: true,
          initialFetchDeferred: false,
        });
        return;
      }
      set({
        isDocumentsLoading: false,
        documentsError: message,
        isUsingOfflineDocuments: false,
        initialFetchDeferred: true,
      });
    }
  },
  findDocumentById: (documentId) => {
    const matched = get().documents.find((item) => item.id === documentId);
    if (matched) {
      return matched;
    }
    return findCachedDocumentById(documentId);
  },
  ensureDocumentDetail: async (document) => {
    const documentId = typeof document === 'string' ? document : document?.id;
    if (!documentId) {
      return null;
    }
    const current =
      typeof document === 'string'
        ? get().findDocumentById(documentId)
        : document || get().findDocumentById(documentId);
    if (hasFullDocumentContent(current)) {
      return current;
    }

    try {
      const detail = await fetchDocumentDetailAPI(documentId);
      const documents = upsertDocument(get().documents, detail);
      const cachedDocuments = readCachedDocuments();
      const nextCachedDocuments = upsertDocument(
        cachedDocuments.length > 0 ? cachedDocuments : documents,
        detail,
      );
      writeCachedDocuments(nextCachedDocuments);
      set((state) => ({
        documents,
        currentReadingDocument:
          state.currentReadingDocument?.id === detail.id ? detail : state.currentReadingDocument,
      }));
      return hasFullDocumentContent(detail) ? detail : null;
    } catch {
      const cached = findCachedDocumentById(documentId);
      if (hasFullDocumentContent(cached)) {
        return cached;
      }
      return hasFullDocumentContent(current) ? current : null;
    }
  },
  currentReadingDocument: null,
  setCurrentReadingDocument: (document) => set({ currentReadingDocument: document }),
  isReaderQaOpen: false,
  setReaderQaOpen: (isOpen) => set({ isReaderQaOpen: isOpen }),
  readerQaHistoryByDocId: {},
  appendReaderQaHistory: (documentId, item) =>
    set((state) => ({
      readerQaHistoryByDocId: {
        ...state.readerQaHistoryByDocId,
        [documentId]: [...(state.readerQaHistoryByDocId[documentId] ?? []), item].slice(-4),
      },
    })),
  clearReaderQaHistory: (documentId) =>
    set((state) => {
      if (!documentId) {
        return { readerQaHistoryByDocId: {} };
      }
      const nextHistory = { ...state.readerQaHistoryByDocId };
      delete nextHistory[documentId];
      return { readerQaHistoryByDocId: nextHistory };
    }),
  pendingWormholeTarget: null,
  setPendingWormholeTarget: (target) => set({ pendingWormholeTarget: target }),
  clearPendingWormholeTarget: () => set({ pendingWormholeTarget: null }),
  readingPreferences: loadReadingPreferences(),
  updateReadingPreferences: (partial) =>
    set((state) => {
      const next = normalizeReadingPreferences({ ...state.readingPreferences, ...partial });
      saveReadingPreferences(next);
      return { readingPreferences: next };
    }),
  resetReadingPreferences: () =>
    set(() => {
      const next = normalizeReadingPreferences(null);
      saveReadingPreferences(next);
      return { readingPreferences: next };
    }),
  readerQaPreferences: loadReaderQaPreferences(),
  updateReaderQaPreferences: (partial) =>
    set((state) => {
      const next = normalizeReaderQaPreferences({ ...state.readerQaPreferences, ...partial });
      saveReaderQaPreferences(next);
      return { readerQaPreferences: next };
    }),
  resetReaderQaPreferences: () =>
    set(() => {
      const next = normalizeReaderQaPreferences(null);
      saveReaderQaPreferences(next);
      return { readerQaPreferences: next };
    }),
  ttsPreferences: loadTtsPreferences(),
  updateTtsPreferences: (partial) =>
    set((state) => {
      const next = normalizeTtsPreferences({ ...state.ttsPreferences, ...partial });
      saveTtsPreferences(next);
      return { ttsPreferences: next };
    }),
  resetTtsPreferences: () =>
    set(() => {
      const next = normalizeTtsPreferences(null);
      saveTtsPreferences(next);
      return { ttsPreferences: next };
    }),
  podcastPresetStore: loadPodcastPresetStore(),
  updatePodcastPreset: (id, partial) =>
    set((state) => {
      const next = updatePresetInStore(state.podcastPresetStore, id, partial);
      savePodcastPresetStore(next);
      return { podcastPresetStore: next };
    }),
  setDefaultPodcastPreset: (id) =>
    set((state) => {
      const next: PodcastPresetStore = {
        ...state.podcastPresetStore,
        defaultPresetId: id,
      };
      savePodcastPresetStore(next);
      return { podcastPresetStore: next };
    }),
  resetPodcastPresets: () =>
    set(() => {
      const next = createDefaultPodcastPresetStore();
      savePodcastPresetStore(next);
      return { podcastPresetStore: next };
    }),
  settingsFocusSection: null,
  setSettingsFocusSection: (section) => set({ settingsFocusSection: section }),
  ...createAudioSlice(set, get, api),
}));
