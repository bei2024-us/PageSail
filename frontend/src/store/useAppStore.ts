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
import { isDocumentReadyToRead } from '../lib/documentReadiness';

type Theme = 'light' | 'dark';
type FabPanel = 'text' | 'link' | 'file' | 'voice' | null;
export type InsightCitation = {
  id: string;
  title: string;
  docId?: string | null;
  content?: string | null;
};
export type InsightData = { text: string; citations: InsightCitation[] } | null;

export type TranscriptItem = {
  id: string;
  speaker: string;
  text: string;
  startTime: number;
  endTime: number;
  speechUnits?: number;
  estimatedWeight?: number;
  measuredTiming?: boolean;
  voice?: string;
  sourceDocId?: string | null;
  sourceParagraphId?: string | null;
  sourceParagraphIndex?: number | null;
};

export type AudioKind = 'mind_sync' | 'document' | null;
export type WormholeTarget = {
  resumeReading?: boolean;
  docId: string;
  paragraphId?: string | null;
  paragraphIndex: number;
  paragraphPreview?: string | null;
  transcriptId?: string | null;
  triggeredAt: number;
} | null;

interface AppState {
  theme: Theme;
  toggleTheme: () => void;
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

  // Global Audio State
  isPlaying: boolean;
  currentTime: number;
  duration: number;
  audioUrl: string | null;
  audioError: string | null;
  currentAudioKind: AudioKind;
  currentAudioDocumentId: string | null;
  currentAudioCacheOwnerId: string | null;
  currentMindSyncArchiveId: string | null;
  currentDocumentPodcastId: string | null;
  currentMindSyncTheme: string | null;
  currentMindSyncSourceDocIds: string[];
  transcript: TranscriptItem[];
  activeTranscriptId: string | null;
  
  // Audio Controls
  togglePlay: () => void;
  seekTo: (time: number) => void;
  syncTime: (time: number) => void;
  setDuration: (duration: number) => void;
  setAudioData: (
    url: string,
    transcript: TranscriptItem[],
    options?: {
      archiveId?: string | null;
      documentPodcastId?: string | null;
      cacheOwnerId?: string | null;
      documentId?: string | null;
      theme?: string | null;
      audioKind?: AudioKind;
      sourceDocIds?: string[] | null;
    },
  ) => void;
  handleAudioEnded: () => void;
  pausePlayback: () => void;
  setAudioError: (message: string | null) => void;
  clearAudio: () => void;
}

const SPEECH_UNIT_REGEX = /[^，。！？；：,.!?]+[，。！？；：,.!?]?/g;

const splitIntoSpeechUnits = (text: string): string[] => {
  const normalized = text.replace(/\s+/g, ' ').trim();
  if (!normalized) {
    return [];
  }
  const matched = normalized.match(SPEECH_UNIT_REGEX) || [];
  const units = matched.map((item) => item.trim()).filter(Boolean);
  return units.length > 0 ? units : [normalized];
};

const estimateSpeechUnitWeight = (unit: string): number => {
  let weight = 0;
  for (const char of unit) {
    if (/[\u4e00-\u9fff]/.test(char)) {
      weight += 1;
    } else if (/[A-Z]/.test(char)) {
      weight += 0.78;
    } else if (/[a-z]/.test(char)) {
      weight += 0.64;
    } else if (/\d/.test(char)) {
      weight += 0.56;
    } else {
      weight += 0.3;
    }
  }

  if (/[。！？!?]/.test(unit)) {
    weight += 5.8;
  } else if (/[；;：:]/.test(unit)) {
    weight += 3.2;
  } else if (/[，,]/.test(unit)) {
    weight += 2.1;
  }

  return Math.max(4.2, weight);
};

const estimateTranscriptItemWeight = (
  item: TranscriptItem,
  index: number,
  transcript: TranscriptItem[],
): { weight: number; speechUnits: number } => {
  const units = splitIntoSpeechUnits(item.text);
  const unitWeight = units.reduce((sum, unit) => sum + estimateSpeechUnitWeight(unit), 0);
  const speakerSwitchBonus =
    index > 0 && transcript[index - 1]?.speaker !== item.speaker ? 1.25 : 0;
  const multiUnitBonus = units.length > 1 ? Math.min(2.4, units.length * 0.55) : 0;
  return {
    weight: unitWeight + speakerSwitchBonus + multiUnitBonus,
    speechUnits: Math.max(1, units.length),
  };
};

const findActiveTranscriptId = (transcript: TranscriptItem[], time: number): string | null => {
  if (transcript.length === 0) {
    return null;
  }

  const clampedTime = Math.max(0, time);
  for (let index = 0; index < transcript.length; index += 1) {
    const item = transcript[index];
    const isLast = index === transcript.length - 1;
    const inRange =
      clampedTime >= item.startTime &&
      (isLast ? clampedTime <= item.endTime + 0.01 : clampedTime < item.endTime);
    if (inRange) {
      return item.id;
    }
  }

  let nearest = transcript[0];
  let nearestDistance = Number.POSITIVE_INFINITY;
  for (const item of transcript) {
    const center = item.startTime + (item.endTime - item.startTime) / 2;
    const distance = Math.abs(center - clampedTime);
    if (distance < nearestDistance) {
      nearest = item;
      nearestDistance = distance;
    }
  }
  return nearest.id;
};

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

const alignTranscriptToDuration = (transcript: TranscriptItem[], duration: number): TranscriptItem[] => {
  if (duration <= 0 || transcript.length === 0 || transcript.every(item => item.measuredTiming)) {
    return transcript;
  }

  const estimated = transcript.map((item, index) => estimateTranscriptItemWeight(item, index, transcript));
  const weights = estimated.map((item) => item.weight);
  const totalWeight = weights.reduce((sum, weight) => sum + weight, 0) || transcript.length;

  let cursor = 0;
  return transcript.map((item, index) => {
    const ratio = weights[index] / totalWeight;
    const segmentDuration = index === transcript.length - 1 ? duration - cursor : duration * ratio;
    const startTime = cursor;
    const endTime = Math.min(duration, Math.max(startTime, startTime + segmentDuration));
    cursor = endTime;
    return {
      ...item,
      startTime,
      endTime,
      speechUnits: estimated[index].speechUnits,
      estimatedWeight: Number(estimated[index].weight.toFixed(3)),
    };
  });
};

let latestDocumentFetchId = 0;

export const useAppStore = create<AppState>((set, get) => ({
  theme: 'light',
  toggleTheme: () => set((state) => {
    const newTheme = state.theme === 'light' ? 'dark' : 'light';
    if (newTheme === 'dark') {
      document.documentElement.classList.add('dark');
    } else {
      document.documentElement.classList.remove('dark');
    }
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
  closeInsight: () => set({ isInsightOpen: false }),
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

  // Global Audio State
  isPlaying: false,
  currentTime: 0,
  duration: 0,
  audioUrl: null,
  audioError: null,
  currentAudioKind: null,
  currentAudioDocumentId: null,
  currentAudioCacheOwnerId: null,
  currentMindSyncArchiveId: null,
  currentDocumentPodcastId: null,
  currentMindSyncTheme: null,
  currentMindSyncSourceDocIds: [],
  transcript: [],
  activeTranscriptId: null,

  // Audio Controls
  togglePlay: () => {
    const { isPlaying, currentTime, duration, seekTo } = get();
    
    if (!isPlaying) {
      // 准备【开始播放】的逻辑分支
      // 如果当前时间已经到达（或极其接近）终点，说明是播完后的重新播放
      if (duration > 0 && currentTime >= duration - 0.5) {
        seekTo(0); // 强制归零
        set({ isPlaying: true, audioError: null });
      } else {
        // 如果没有到终点（说明是中途暂停，或者是播完后用户【手动拖拽】了进度条）
        // 则直接从当前位置开始播放，绝不归零！
        set({ isPlaying: true, audioError: null });
      }
    } else {
      // 准备【暂停】的逻辑分支
      set({ isPlaying: false });
    }
  },
  seekTo: (time) => set({ currentTime: time }),
  syncTime: (time) => set((state) => {
    const activeItemId = findActiveTranscriptId(state.transcript, time);
    return { 
      currentTime: time,
      activeTranscriptId: activeItemId ?? state.activeTranscriptId
    };
  }),
  setDuration: (duration) =>
    set((state) => {
      if (duration <= 0 || state.transcript.length === 0) {
        return { duration };
      }
      const alignedTranscript = alignTranscriptToDuration(state.transcript, duration);
      const activeItemId = findActiveTranscriptId(alignedTranscript, state.currentTime);
      return {
        duration,
        transcript: alignedTranscript,
        activeTranscriptId: activeItemId ?? state.activeTranscriptId,
      };
    }),
  setAudioData: (url, transcript, options) =>
    set({
      audioUrl: url,
      audioError: null,
      currentAudioKind: options?.audioKind || null,
      currentAudioDocumentId: options?.documentId || null,
      currentAudioCacheOwnerId: options?.cacheOwnerId || null,
      currentMindSyncArchiveId: options?.archiveId || null,
      currentDocumentPodcastId: options?.documentPodcastId || null,
      currentMindSyncTheme: options?.theme || null,
      currentMindSyncSourceDocIds: options?.sourceDocIds || [],
      transcript,
      currentTime: 0,
      duration: 0,
      isPlaying: false,
      activeTranscriptId: null,
    }),
  handleAudioEnded: () => set({ isPlaying: false }),
  pausePlayback: () => set({ isPlaying: false }),
  setAudioError: (message) => set({ audioError: message, isPlaying: message ? false : get().isPlaying }),
  clearAudio: () =>
    set({
      isPlaying: false,
      currentTime: 0,
      duration: 0,
      audioUrl: null,
      audioError: null,
      currentAudioKind: null,
      currentAudioDocumentId: null,
      currentAudioCacheOwnerId: null,
      currentMindSyncArchiveId: null,
      currentDocumentPodcastId: null,
      currentMindSyncTheme: null,
      currentMindSyncSourceDocIds: [],
      transcript: [],
      activeTranscriptId: null,
      pendingWormholeTarget: null,
    }),
}));
