import { useShallow } from 'zustand/react/shallow';
import { QuietLibrary } from '../components/QuietLibrary';
import { MathRichText } from '../components/MathRichText';
import { classic } from '../lib/quietMode';
import { ExperienceShelf } from '../components/ExperienceShelf';
import { sheetMotion } from '../lib/sheetMotion';
import { HomeCreateMenu } from '../components/HomeCreateMenu';
import { startVoiceRippleMeter } from '../lib/voiceRippleMeter';
import { lazy, Suspense, useCallback, useEffect, useRef, useState, type CSSProperties, type Dispatch, type SetStateAction, type TouchEvent } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { History, BookmarkPlus, Search, Sparkles, X, Mic, Aperture, Sun, Moon, HardDrive, Info, Clipboard, UploadCloud, RotateCcw, Keyboard, File as FileIcon, Check, Play, Headphones, Layers, AlertCircle, Inbox, EyeOff, SlidersHorizontal, ArrowUp, Loader2 } from 'lucide-react';
import { useAppStore } from '../store/useAppStore';
import { cn } from '../lib/utils';
import type { AppView } from '../lib/navigation';
import { scheduleExploration } from '../lib/exploration';
import { sharedUrl } from '../lib/sharedUrl';
import { createDocument, deleteDocument, fetchDocumentParseTask, importLinkDocument, updateDocumentTitle, uploadDocument, uploadVoiceNote } from '../api/documents';
import { checkDocumentDuplicate, type DocumentDuplicateCheckResponse } from '../api/documentSource';
import { DuplicateDocumentDialog } from '../components/DuplicateDocumentDialog';
import { computeFileSha256 } from '../lib/fileSha256';
import { updateDocumentPurpose } from '../api/studyGuides';
import { clearDocumentTranslationCache } from '../offline/translationCache';
import { clearPendingVectorSyncForDocs, pendingVectorSyncDocIds, queuePendingVectorSync, recordVectorSyncAttempt, recordVectorSyncTransportError } from '../offline/pendingVectorSync';
import { fetchVectorSyncStatus } from '../api/rag';
import type { VectorSyncStatusResponse } from '../types/rag';
import {
  deleteDocumentFromCloud,
  removeDocumentFromThisDevice,
} from '../lib/documentResourceActions';
import { deriveTextDocumentTitle, filterDocumentsByActiveCategory, resolveDocumentCategory } from '../lib/document-category';
import { isDegradedDocument } from '../lib/degradedDocument';
import { getDocumentReadBlockReason } from '../lib/documentReadiness';
import { formatReadableDocumentTitle } from '../lib/documentTitle';
import { nextHomeArticleLimit, shouldOpenHomeDrawerFromSwipe, shouldShowHomeScrollTop } from '../lib/homeInteraction';
import { getHomeGreeting, pickHomeGreetingQuote } from '../lib/homeGreeting';
import { LibraryLookup } from '../components/LibraryLookup';
import {
  isNonLibrarySessionActive,
  subscribeActiveTempReadingOpenMode,
} from '../lib/tempReadingBridge';
import { isPassiveCloudBlocked, subscribeOutboundPolicy } from '../lib/outboundPolicy';
import { isRetryableUploadReplayError } from '../offline/uploadRetryClassifier';
import {
  getUserWebUrlIdentity,
  normalizeUserWebUrlInput,
  UserWebUrlInputError,
} from '../lib/userWebUrl';
import {
  formatReadSeconds,
  getMostRecentReadingProgress,
  getReadingProgressByDocId,
  removeReadingProgress,
  type ReadingProgressEntry,
} from '../offline/readingProgress';
import { removeReaderAnnotationsByDoc } from '../offline/readerAnnotations';
import {
  clearLatestReplaySummary,
  enqueuePendingLinkImport,
  enqueuePendingFileUpload,
  enqueuePendingTextDraft,
  enqueuePendingVoiceUpload,
  getPendingUploadLabel,
  markPendingFileUploadAsProcessing,
  markPendingVoiceUploadAsProcessing,
  readLatestReplaySummary,
  readPendingFileBlob,
  readPendingUploadsForReplay,
  removePendingUploadById,
  writeLatestReplaySummary,
  type ReplaySummary,
} from '../offline/uploadQueue';
import {
  readLocalVectorSyncMeta,
  type LocalVectorSyncMeta,
} from '../offline/vectorSync';
import {
  ensureLocalVectorStoreHydrated,
  getLocalVectorChunkCount,
  getLocalVectorDocSummaries,
  pickLeastRecentlyAccessedDocs,
  removeVectorDocsByIds,
  type LocalVectorDocSummary,
} from '../offline/vectorStore';
import { syncAllVectorDeltaPages } from '../offline/vectorSyncRunner';
import { readLocalEmbeddingModelState } from '../offline/localEmbeddingModelManager';
import { startLocalEmbeddingBackfill } from '../offline/localEmbeddingTasks';
import {
  evictVectorDocs,
  getEvictedVectorDocIds,
  getEvictedVectorDocs,
  restoreVectorDocs,
  type EvictedVectorDoc,
} from '../offline/vectorRestoreCenter';
import { removeCachedAudio } from '../offline/audioCache';
import { removeCachedDocumentById } from '../offline/documentRepository';
import {
  hideDocumentLocally,
  readHiddenDocumentIds,
  restoreDocumentLocally,
} from '../offline/hiddenDocuments';
import NavChip from '../components/NavChip';
import ArticleCard from '../components/ArticleCard';
import StatusCard from '../components/StatusCard';
import type { DocumentItem, DocumentParseTaskItem } from '../types/document';
import { autoTriggerMindSyncIfNeeded, fetchLatestMindSync } from '../api/mindSync';
import type { MindSyncArchiveItem } from '../types/mindSync';
import { finishMindSyncAutoCheck, reserveMindSyncAutoCheck } from '../offline/mindSyncAutoCheck';
import { isMindSyncArchiveRead } from '../offline/mindSyncReadState';

type UploadStage = 'idle' | 'uploading' | 'queued' | 'processing' | 'ready' | 'failed' | 'status_unavailable';

type SelectedFileState = {
  file: File;
  name: string;
  sizeLabel: string;
  taskId?: string;
  docId?: string;
  status: UploadStage;
  ragStatus?: string | null;
  ragWarningMessage?: string | null;
  vectorChunkCount?: number | null;
  errorMessage?: string | null;
};

type LocalRemoveNotice = {
  docId: string;
  title: string;
  remoteDeleted: boolean;
};

const HOME_ARTICLE_PAGE_SIZE = 24;

const explainDocumentsError = (rawError: string): string => {
  const text = rawError.toLowerCase();
  if (text.includes('failed to fetch') || text.includes('network') || text.includes('connection')) {
    return '网络连接异常，请检查网络后重试。';
  }
  if (text.includes('timeout') || text.includes('timed out')) {
    return '请求超时，服务器响应较慢，请稍后重试。';
  }
  if (text.includes('401') || text.includes('403')) {
    return '服务鉴权异常，暂时无法拉取文档，请稍后再试。';
  }
  if (text.includes('404')) {
    return '文档服务暂不可用，请稍后重试。';
  }
  if (text.includes('429')) {
    return '当前请求较多，请稍后再试。';
  }
  if (text.includes('500') || text.includes('502') || text.includes('503') || text.includes('504')) {
    return '服务器暂时异常，正在恢复中，请稍后重试。';
  }
  return '文档服务出现异常，请稍后重试。';
};

const AUTO_NETWORK_BACKOFF_MS = 30_000;
const MAX_AUTO_NETWORK_BACKOFF_MS = 300_000;
let autoNetworkBackoffUntil = 0;
let consecutiveReplayFailures = 0;
let lastFetchDocumentsCall = 0;

const inAutoNetworkBackoff = (): boolean => Date.now() < autoNetworkBackoffUntil;

const enterAutoNetworkBackoff = (durationMs = AUTO_NETWORK_BACKOFF_MS): void => {
  autoNetworkBackoffUntil = Date.now() + durationMs;
};

const clearAutoNetworkBackoff = (): void => {
  autoNetworkBackoffUntil = 0;
};

const canAttemptAutoNetwork = (): boolean => {
  if (inAutoNetworkBackoff()) {
    return false;
  }
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return false;
  }
  return true;
};

const normalizeLinkIdentity = (value: string | null | undefined): string => {
  return getUserWebUrlIdentity(value);
};

const findExistingLinkDocument = (sourceUrl: string): DocumentItem | null => {
  const target = normalizeLinkIdentity(sourceUrl);
  if (!target) {
    return null;
  }
  const docs = useAppStore.getState().documents;
  return docs.find((item) => normalizeLinkIdentity(item.source_url) === target) ?? null;
};

const formatReplaySummaryDescription = (summary: ReplaySummary): string => {
  if (summary.processingCount > 0) {
    return `本轮已同步 ${summary.successCount} 条，失败 ${summary.failedCount} 条，另有 ${summary.processingCount} 条文件正在解析。`;
  }
  return `本轮已同步 ${summary.successCount} 条，失败 ${summary.failedCount} 条。`;
};

const formatReplaySummaryDetails = (summary: ReplaySummary): string[] =>
  summary.items.map((item) => `${item.label}：${item.message}`);

const getTaskRagStatus = (task: DocumentParseTaskItem): string =>
  task.rag_status?.trim().toLowerCase() || '';

const getTaskRagMessage = (task: DocumentParseTaskItem): string | null => {
  const ragStatus = getTaskRagStatus(task);
  const message = task.rag_error_message || task.error_message || '';
  if (ragStatus === 'failed') {
    return message
      ? `文档可读，但暂未加入知识库：${message}`
      : '文档可读，但 RAG 入库失败，暂未加入知识库。';
  }
  if (ragStatus === 'skipped') {
    return message
      ? `文档可读，但已跳过知识库入库：${message}`
      : '文档可读，但已按规则跳过知识库入库。';
  }
  return null;
};

const formatReadyTaskMessage = (task: DocumentParseTaskItem): string => {
  const ragMessage = getTaskRagMessage(task);
  if (ragMessage) {
    return ragMessage;
  }
  if (getTaskRagStatus(task) === 'ready' && typeof task.vector_chunk_count === 'number') {
    return `文件解析完成，已同步到文档列表，并加入知识库（${task.vector_chunk_count} 个片段）。`;
  }
  return '文件解析完成，已同步到文档列表。';
};

const formatRelativeDateTime = (value: string | null | undefined): string => {
  if (!value) {
    return '暂无记录';
  }
  const time = new Date(value).getTime();
  if (Number.isNaN(time)) {
    return '暂无记录';
  }
  const delta = Date.now() - time;
  if (delta < 60_000) {
    return '刚刚';
  }
  if (delta < 3_600_000) {
    return `${Math.max(1, Math.floor(delta / 60_000))} 分钟前`;
  }
  if (delta < 86_400_000) {
    return `${Math.max(1, Math.floor(delta / 3_600_000))} 小时前`;
  }
  return `${Math.max(1, Math.floor(delta / 86_400_000))} 天前`;
};

const Practice = lazy(() => import('../practice/Practice'));

export default function Home({ active, onNavigate, isAboutOpen, setIsAboutOpen }: { active?: boolean; onNavigate: (view: AppView) => void; isAboutOpen: boolean; setIsAboutOpen: (open: boolean) => void }) {
  const [outboundPolicyRevision, setOutboundPolicyRevision] = useState(0);
  useEffect(() => subscribeOutboundPolicy(() => setOutboundPolicyRevision((value) => value + 1)), []);
  const [historyFirst, setHistoryFirst] = useState(false);
  const [searchFolderId, setSearchFolderId] = useState<string | undefined>(undefined);
  const [readyImport, setReadyImport] = useState('');
  const [isSearchExpanded, setIsSearchExpanded] = useState(false);
  const [homeGreeting] = useState(() => ({
    title: getHomeGreeting(),
    quote: pickHomeGreetingQuote(),
  }));
  const [isExtractingLink, setIsExtractingLink] = useState(false);
  const [autoExplore, setAutoExplore] = useState(false);
  const [importPurpose, setImportPurpose] = useState<'study' | 'record'>('study');
  const explorationOption = (
    <div className="mx-5 my-2 space-y-2 text-xs">
      <div className="flex flex-wrap items-center gap-2">
        <span className="opacity-70">导入用途：</span>
        {(['study', 'record'] as const).map((purpose) => (
          <button
            key={purpose}
            type="button"
            aria-pressed={importPurpose === purpose}
            onClick={() => setImportPurpose(purpose)}
            className={cn(
              'rounded-full border px-2.5 py-0.5 text-[11px] font-medium transition-colors',
              importPurpose === purpose
                ? 'border-[#6B46C1]/50 bg-[#6B46C1]/12 text-[#6B46C1]'
                : 'border-black/10 opacity-70 hover:opacity-100',
            )}
          >
            {purpose === 'study' ? '学习主材料' : '参考记录'}
          </button>
        ))}
      </div>
      <label className="flex items-center gap-2">
        <input type="checkbox" checked={autoExplore} onChange={e => setAutoExplore(e.target.checked)} />
        保存后让 AI 提供探索方向（摘录发至云端）
      </label>
    </div>
  );
  const [linkUrl, setLinkUrl] = useState('');
  const [linkErrorMessage, setLinkErrorMessage] = useState<string | null>(null);
  const [textDraft, setTextDraft] = useState('');
  const [textErrorMessage, setTextErrorMessage] = useState<string | null>(null);
  const [isSavingText, setIsSavingText] = useState(false);
  const [selectedFile, setSelectedFile] = useState<SelectedFileState | null>(null);
  const [pendingDuplicateCheck, setPendingDuplicateCheck] = useState<{
    file: File;
    duplicates: DocumentDuplicateCheckResponse;
  } | null>(null);
  const [recordingTime, setRecordingTime] = useState(0);
  const [isVoiceRecording, setIsVoiceRecording] = useState(false);
  const [voiceDraft, setVoiceDraft] = useState('');
  const [voiceErrorMessage, setVoiceErrorMessage] = useState<string | null>(null);
  const [isSavingVoice, setIsSavingVoice] = useState(false);
  const [recordedVoiceByteSize, setRecordedVoiceByteSize] = useState(0);
  const [queueNoticeMessage, setQueueNoticeMessage] = useState<string | null>(null);
  const [pendingVoiceNoteDocIds, setPendingVoiceNoteDocIds] = useState<string[]>([]);
  const [readyVoiceNoteNotice, setReadyVoiceNoteNotice] = useState<DocumentItem | null>(null);
  const [latestReplaySummary, setLatestReplaySummary] = useState<ReplaySummary | null>(null);
  const [vectorSyncMeta, setVectorSyncMeta] = useState<LocalVectorSyncMeta | null>(null);
  const [remoteVectorStatus, setRemoteVectorStatus] = useState<VectorSyncStatusResponse | null>(null);
  const [localVectorChunkCount, setLocalVectorChunkCount] = useState(0);
  const [activeVectorDocs, setActiveVectorDocs] = useState<LocalVectorDocSummary[]>([]);
  const [evictedVectorDocs, setEvictedVectorDocs] = useState<EvictedVectorDoc[]>([]);
  const [isVectorSyncLoading, setIsVectorSyncLoading] = useState(false);
  const [vectorSyncError, setVectorSyncError] = useState<string | null>(null);
  const vectorSyncInFlightRef = useRef<Set<string>>(new Set());
  const [vectorActionMessage, setVectorActionMessage] = useState<string | null>(null);
  const [isVectorCenterOpen, setIsVectorCenterOpen] = useState(false);
  const [selectedEvictDocIds, setSelectedEvictDocIds] = useState<string[]>([]);
  const [selectedRestoreDocIds, setSelectedRestoreDocIds] = useState<string[]>([]);
  const [hiddenDocumentIds, setHiddenDocumentIds] = useState<string[]>(() => readHiddenDocumentIds());
  const [manageAnchor, setManageAnchor] = useState<DOMRect | null>(null);
  const [managedDocument, setManagedDocument] = useState<DocumentItem | null>(null);
  const [renameDraftTitle, setRenameDraftTitle] = useState('');
  const [isRenamingTitle, setIsRenamingTitle] = useState(false);
  const [renameTitleMessage, setRenameTitleMessage] = useState<string | null>(null);
  const [documentActionMessage, setDocumentActionMessage] = useState<string | null>(null);
  const [isDocumentActionLoading, setIsDocumentActionLoading] = useState(false);
  const [localRemoveNotice, setLocalRemoveNotice] = useState<LocalRemoveNotice | null>(null);
  const [latestUnreadMindSync, setLatestUnreadMindSync] = useState<MindSyncArchiveItem | null>(null);
  const [visibleArticleLimit, setVisibleArticleLimit] = useState(HOME_ARTICLE_PAGE_SIZE);
  const [showScrollTop, setShowScrollTop] = useState(false);
  const replayingQueueRef = useRef(false);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const voiceOrbRef = useRef<HTMLDivElement>(null);
  const stopRippleMeterRef = useRef<(() => void) | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const voiceChunksRef = useRef<Blob[]>([]);
  const voiceMimeTypeRef = useRef('audio/webm');
  const recordedVoiceFileRef = useRef<File | null>(null);
  const openDocSeqRef = useRef(0);
  const edgeSwipeStartRef = useRef<{ x: number; y: number } | null>(null);
  
  const {
    theme,
    toggleTheme,
    activeCategory,
    setCategory,
    isDrawerOpen,
    setDrawerOpen,
    activeFabPanel,
    setFabPanel,
    documents,
    pendingUploadCount,
    isUsingOfflineDocuments,
    isDocumentsLoading,
    documentsError,
    currentReadingDocument,
    currentAudioKind,
    currentAudioDocumentId,
    refreshPendingUploadCount,
    initialFetchDeferred,
    hydrateDocumentsFromCache,
    fetchDocuments,
    findDocumentById,
    ensureDocumentDetail,
    setCurrentReadingDocument,
    clearReaderQaHistory,
    clearAudio,
    setPendingWormholeTarget,
  } = useAppStore(useShallow((state) => ({
    theme: state.theme,
    toggleTheme: state.toggleTheme,
    activeCategory: state.activeCategory,
    setCategory: state.setCategory,
    isDrawerOpen: state.isDrawerOpen,
    setDrawerOpen: state.setDrawerOpen,
    activeFabPanel: state.activeFabPanel,
    setFabPanel: state.setFabPanel,
    documents: state.documents,
    pendingUploadCount: state.pendingUploadCount,
    isUsingOfflineDocuments: state.isUsingOfflineDocuments,
    isDocumentsLoading: state.isDocumentsLoading,
    documentsError: state.documentsError,
    currentReadingDocument: state.currentReadingDocument,
    currentAudioKind: state.currentAudioKind,
    currentAudioDocumentId: state.currentAudioDocumentId,
    refreshPendingUploadCount: state.refreshPendingUploadCount,
    initialFetchDeferred: state.initialFetchDeferred,
    hydrateDocumentsFromCache: state.hydrateDocumentsFromCache,
    fetchDocuments: state.fetchDocuments,
    findDocumentById: state.findDocumentById,
    ensureDocumentDetail: state.ensureDocumentDetail,
    setCurrentReadingDocument: state.setCurrentReadingDocument,
    clearReaderQaHistory: state.clearReaderQaHistory,
    clearAudio: state.clearAudio,
    setPendingWormholeTarget: state.setPendingWormholeTarget,
  })));
  useEffect(() => {
    if (!activeFabPanel) setAutoExplore(false);
  }, [activeFabPanel]);

  const isDarkMode = theme === 'dark';
  const [continueReadingEntry] = useState<ReadingProgressEntry | null>(() =>
    getMostRecentReadingProgress(),
  );

  useEffect(() => {
    let cancelled = false;
    const runAutoMindSyncCheck = async () => {
      if (!reserveMindSyncAutoCheck()) {
        return;
      }
      try {
        const result = await autoTriggerMindSyncIfNeeded();
        finishMindSyncAutoCheck(true);
        if (result.status === 'triggered') {
          console.debug('[MindSync] Auto-triggered periodic archive', result.archive?.archive_id);
        }
      } catch (error) {
        finishMindSyncAutoCheck(false);
        console.debug('[MindSync] Auto-trigger check skipped', error);
      }
    };
    const loadLatestUnreadMindSync = async () => {
      try {
        const latest = await fetchLatestMindSync();
        if (
          !cancelled &&
          latest.status === 'ready' &&
          !isMindSyncArchiveRead(latest.archive_id)
        ) {
          setLatestUnreadMindSync(latest);
        }
      } catch {
        if (!cancelled) {
          setLatestUnreadMindSync(null);
        }
      }
    };
    void runAutoMindSyncCheck();
    void loadLatestUnreadMindSync();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const updateScrollTopVisibility = () => {
      setShowScrollTop(shouldShowHomeScrollTop(window.scrollY, window.innerHeight));
    };
    updateScrollTopVisibility();
    window.addEventListener('scroll', updateScrollTopVisibility, { passive: true });
    return () => window.removeEventListener('scroll', updateScrollTopVisibility);
  }, []);

  useEffect(() => {
    setVisibleArticleLimit(HOME_ARTICLE_PAGE_SIZE);
    setShowScrollTop(false);
    window.scrollTo({ top: 0 });
  }, [activeCategory]);

  const isEdgeSwipeDisabled =
    isSearchExpanded ||
    Boolean(activeFabPanel) ||
    Boolean(managedDocument) ||
    isVectorCenterOpen ||
    isDrawerOpen ||
    isAboutOpen;

  const handleHomeTouchStart = (event: TouchEvent<HTMLDivElement>) => {
    if (isEdgeSwipeDisabled || event.touches.length !== 1) {
      edgeSwipeStartRef.current = null;
      return;
    }
    const target = event.target as HTMLElement;
    if (target.closest('input, textarea, button, [role="dialog"]')) {
      edgeSwipeStartRef.current = null;
      return;
    }
    const touch = event.touches[0];
    edgeSwipeStartRef.current = touch.clientX < 24 ? { x: touch.clientX, y: touch.clientY } : null;
  };

  const handleHomeTouchEnd = (event: TouchEvent<HTMLDivElement>) => {
    const start = edgeSwipeStartRef.current;
    edgeSwipeStartRef.current = null;
    if (!start || isEdgeSwipeDisabled || event.changedTouches.length !== 1) {
      return;
    }
    const touch = event.changedTouches[0];
    if (
      shouldOpenHomeDrawerFromSwipe({
        startX: start.x,
        startY: start.y,
        endX: touch.clientX,
        endY: touch.clientY,
      })
    ) {
      setDrawerOpen(true);
    }
  };

  const formatFileSize = (size: number): string => {
    if (size < 1024 * 1024) {
      return `${Math.max(1, Math.round(size / 1024))} KB`;
    }
    return `${(size / (1024 * 1024)).toFixed(1)} MB`;
  };

  const resolveVoiceFileExtension = (mimeType: string): string => {
    if (mimeType.includes('mp4') || mimeType.includes('m4a')) {
      return '.m4a';
    }
    if (mimeType.includes('mpeg') || mimeType.includes('mp3')) {
      return '.mp3';
    }
    if (mimeType.includes('ogg')) {
      return '.ogg';
    }
    if (mimeType.includes('wav')) {
      return '.wav';
    }
    return '.webm';
  };

  const getCurrentRecordedSeconds = (): number => {
    if (recordedVoiceByteSize > 0 || isVoiceRecording) {
      return Math.max(1, recordingTime);
    }
    return recordingTime;
  };

  const formatVoiceRecordingTime = (seconds: number): string => {
    const safeSeconds = Math.max(0, seconds);
    const hours = Math.floor(safeSeconds / 3600);
    const minutes = Math.floor((safeSeconds % 3600) / 60);
    const remainder = safeSeconds % 60;
    if (hours > 0) {
      return `${hours.toString().padStart(2, '0')}:${minutes
        .toString()
        .padStart(2, '0')}:${remainder.toString().padStart(2, '0')}`;
    }
    return `${minutes.toString().padStart(2, '0')}:${remainder.toString().padStart(2, '0')}`;
  };

  const resetRecordedVoice = () => {
    voiceChunksRef.current = [];
    recordedVoiceFileRef.current = null;
    voiceMimeTypeRef.current = 'audio/webm';
    setRecordedVoiceByteSize(0);
  };

  const stopVoiceStreamTracks = () => {
    stopRippleMeterRef.current?.();
    stopRippleMeterRef.current = null;
    mediaStreamRef.current?.getTracks().forEach((track) => track.stop());
    mediaStreamRef.current = null;
  };

  const stopCurrentVoiceCapture = (clearChunks = false) => {
    const recorder = mediaRecorderRef.current;
    mediaRecorderRef.current = null;

    if (recorder && recorder.state !== 'inactive') {
      recorder.stop();
    }
    stopVoiceStreamTracks();

    if (clearChunks) {
      resetRecordedVoice();
    }
  };

  const buildRecordedVoiceFile = (): File | null => {
    if (voiceChunksRef.current.length === 0) {
      return null;
    }

    const blob = new Blob(voiceChunksRef.current, {
      type: voiceMimeTypeRef.current || 'audio/webm',
    });
    if (blob.size === 0) {
      return null;
    }

    setRecordedVoiceByteSize(blob.size);
    const file = new File(
      [blob],
      `voice-note-${Date.now()}${resolveVoiceFileExtension(blob.type)}`,
      {
        type: blob.type || 'audio/webm',
        lastModified: Date.now(),
      },
    );
    recordedVoiceFileRef.current = file;
    return file;
  };

  const flushRecordedVoiceFile = async (): Promise<File | null> => {
    if (recordedVoiceFileRef.current) return recordedVoiceFileRef.current;
    const recorder = mediaRecorderRef.current;
    if (recorder && typeof recorder.requestData === 'function' && recorder.state !== 'inactive') {
      recorder.requestData();
      await new Promise((resolve) => window.setTimeout(resolve, 180));
    }
    return buildRecordedVoiceFile();
  };

  const refreshVectorOverview = useCallback(() => {
    setVectorSyncMeta(readLocalVectorSyncMeta());
    setLocalVectorChunkCount(getLocalVectorChunkCount());
    setActiveVectorDocs(getLocalVectorDocSummaries());
    setEvictedVectorDocs(getEvictedVectorDocs());
  }, []);

  const startBackgroundEmbeddingBackfillIfReady = useCallback(() => {
    if (readLocalEmbeddingModelState().runtimeMode !== 'hybrid_available') {
      return false;
    }
    void startLocalEmbeddingBackfill({ batchSize: 1 });
    return true;
  }, []);

  const syncDocumentVectorsThenBackfill = useCallback(
    async (docIds: string[]) => {
      if (docIds.length === 0) {
        return;
      }
      queuePendingVectorSync(docIds);
      if (!canAttemptAutoNetwork()) return;
      const due = new Set(pendingVectorSyncDocIds());
      const eligible = docIds.filter((id) => due.has(id) && !vectorSyncInFlightRef.current.has(id));
      if (eligible.length === 0) return;
      eligible.forEach((id) => vectorSyncInFlightRef.current.add(id));
      try {
        const result = await syncAllVectorDeltaPages({
          docIds: eligible,
          excludedDocIds: getEvictedVectorDocIds(),
        });
        const completed = result.lastResponse.chunks.map((chunk) => chunk.doc_id);
        const exhausted = recordVectorSyncAttempt(eligible, completed);
        if (exhausted.length) {
          setVectorSyncError(`${exhausted.length} 篇文档的索引尚未就绪，请在资源管理中手动同步或重建索引。`);
        }
        refreshVectorOverview();
        startBackgroundEmbeddingBackfillIfReady();
      } catch {
        const exhausted = recordVectorSyncTransportError(eligible);
        if (exhausted.length) {
          setVectorSyncError(`${exhausted.length} 篇文档向量同步多次失败，请在资源管理中手动重试。`);
        }
      } finally {
        eligible.forEach((id) => vectorSyncInFlightRef.current.delete(id));
      }
    },
    [refreshVectorOverview, startBackgroundEmbeddingBackfillIfReady],
  );

  useEffect(() => {
    const retryPending = () => {
      if (!active || isPassiveCloudBlocked()) return;
      const ids = pendingVectorSyncDocIds();
      if (ids.length) void syncDocumentVectorsThenBackfill(ids);
    };
    retryPending();
    const timer = window.setInterval(retryPending, 15000);
    return () => window.clearInterval(timer);
  }, [active, syncDocumentVectorsThenBackfill]);

  const toggleDocSelection = (
    docId: string,
    setter: Dispatch<SetStateAction<string[]>>,
  ) => {
    setter((current) =>
      current.includes(docId) ? current.filter((item) => item !== docId) : [...current, docId],
    );
  };

  const closeVoicePanel = () => {
    setFabPanel(null);
    setIsVoiceRecording(false);
    setVoiceErrorMessage(null);
    stopCurrentVoiceCapture(true);
    setVoiceDraft('');
    setRecordingTime(0);
  };

  const openVoicePanel = () => {
    setFabPanel('voice');
    setRecordingTime(0);
    resetRecordedVoice();
    setIsVoiceRecording(true);
    setVoiceErrorMessage(null);
  };

  const resetVoiceDraft = () => {
    stopCurrentVoiceCapture(true);
    setRecordingTime(0);
    setIsVoiceRecording(false);
    setVoiceDraft('');
    setVoiceErrorMessage(null);
  };

  const shouldQueueAsOfflineTask = (rawError: string): boolean => {
    return isRetryableUploadReplayError(rawError, 'file');
  };

  const shouldQueueLinkImportAsOfflineTask = (rawError: string): boolean => {
    return isRetryableUploadReplayError(rawError, 'link');
  };

  const explainUploadError = (rawError: string): string => {
    const text = rawError.toLowerCase();
    if (text.includes('400')) {
      return '文件格式不支持，当前仅支持 PDF / DOC / DOCX 等文档格式。';
    }
    if (text.includes('413')) {
      return '文件体积过大，请换一个更小的文件后重试。';
    }
    if (text.includes('network') || text.includes('failed to fetch') || text.includes('connection')) {
      return '网络连接异常，请检查网络后重试。';
    }
    return '解析失败，请稍后重试。';
  };

  const explainLinkImportError = (rawError: string): string => {
    const text = rawError.toLowerCase();
    if (text.includes('400')) {
      return '网址格式不支持，仅支持公开的 http:// 或 https:// 网页地址。';
    }
    if (text.includes('401') || text.includes('403')) {
      return '当前链接服务鉴权异常，请稍后重试。';
    }
    if (text.includes('404')) {
      return '网页不可达，请检查网址或稍后重试。';
    }
    if (text.includes('429')) {
      return '当前解析请求较多，请稍后重试。';
    }
    if (text.includes('500') || text.includes('502') || text.includes('503') || text.includes('504')) {
      return '网页解析服务暂时异常，请稍后重试。';
    }
    if (text.includes('network') || text.includes('failed to fetch') || text.includes('connection')) {
      return '网络连接异常，请检查网络后重试。';
    }
    return '网页不可达或解析失败，请检查网址后重试。';
  };

  useEffect(() => {
    refreshPendingUploadCount();
    setLatestReplaySummary(readLatestReplaySummary());
    refreshVectorOverview();
    hydrateDocumentsFromCache({ markOffline: !canAttemptAutoNetwork() });
    if (!canAttemptAutoNetwork()) {
      return;
    }

    const loadDocuments = async () => {
      await fetchDocuments({ silent: true });
      const state = useAppStore.getState();
      if (state.isUsingOfflineDocuments) {
        enterAutoNetworkBackoff();
        return;
      }
      if (!state.documentsError) {
        clearAutoNetworkBackoff();
      }
    };

    void loadDocuments();
  }, [fetchDocuments, hydrateDocumentsFromCache, refreshPendingUploadCount, refreshVectorOverview]);

  useEffect(() => {
    refreshVectorOverview();

    let stopped = false;
    const loadStatus = async () => {
      if (!canAttemptAutoNetwork()) {
        return;
      }
      try {
        const status = await fetchVectorSyncStatus();
        if (stopped) {
          return;
        }
        setRemoteVectorStatus(status);
        setVectorSyncError(null);
        clearAutoNetworkBackoff();
      } catch {
        if (stopped) {
          return;
        }
        enterAutoNetworkBackoff();
        setVectorSyncError('向量状态暂不可用，稍后可重试同步。');
      }
    };

    loadStatus();
    return () => {
      stopped = true;
    };
  }, [refreshVectorOverview]);

  useEffect(() => {
    if (!isVectorCenterOpen) {
      setSelectedEvictDocIds([]);
      setSelectedRestoreDocIds([]);
    }
  }, [isVectorCenterOpen]);

  const handleManualVectorSync = async () => {
    setIsVectorSyncLoading(true);
    setVectorSyncError(null);
    try {
      const syncResult = await syncAllVectorDeltaPages({
        excludedDocIds: getEvictedVectorDocIds(),
        onProgress: ({ batch, synced, total }) =>
          setVectorActionMessage(`正在同步第 ${batch} 批：已同步 ${synced} / ${total}。`),
      });
      const { snapshot, syncedCount, retainedCount, lastResponse: result } = syncResult;
      clearPendingVectorSyncForDocs(snapshot.chunks.map((chunk) => chunk.docId));
      const nextMeta = readLocalVectorSyncMeta();
      setVectorSyncMeta(nextMeta);
      setRemoteVectorStatus({
        device_uuid: result.device_uuid,
        server_version: result.server_version,
        total_vectors: result.total_vectors,
        collection_name: result.collection_name,
      });
      setLocalVectorChunkCount(snapshot.chunks.length);
      const queuedBackfill = startBackgroundEmbeddingBackfillIfReady();
      setVectorActionMessage(
        syncedCount > 0
          ? `服务端已同步 ${syncedCount} 条，本机保留 ${retainedCount} 条${
              syncedCount > retainedCount ? `，按容量策略淘汰 ${syncedCount - retainedCount} 条` : ''
            }${queuedBackfill ? '，端侧语义向量将在后台增量回填' : ''}。`
          : `向量版本已是最新（${result.server_version}）。`,
      );
      refreshVectorOverview();
      clearAutoNetworkBackoff();
    } catch {
      enterAutoNetworkBackoff();
      setVectorSyncError('向量同步失败，请检查网络后重试。');
    } finally {
      setIsVectorSyncLoading(false);
    }
  };

  const handleEvictLeastRecentlyUsed = async () => {
    await ensureLocalVectorStoreHydrated();
    const targets = pickLeastRecentlyAccessedDocs(3);
    if (targets.length === 0) {
      setVectorActionMessage('当前没有可清理的本地向量文档。');
      return;
    }

    const nextSnapshot = removeVectorDocsByIds(targets.map((item) => item.docId));
    evictVectorDocs(targets);
    setSelectedEvictDocIds([]);
    refreshVectorOverview();
    setVectorActionMessage(
      `已按最久未访问清理 ${targets.length} 篇文档，本地剩余 ${nextSnapshot?.chunks.length ?? 0} 条向量。`,
    );
  };

  const handleEvictSelectedDocs = async () => {
    await ensureLocalVectorStoreHydrated();
    if (selectedEvictDocIds.length === 0) {
      setVectorActionMessage('请先勾选至少一篇活跃文档，再执行立即淘汰。');
      return;
    }

    const targets = activeVectorDocs.filter((item) => selectedEvictDocIds.includes(item.docId));
    if (targets.length === 0) {
      setVectorActionMessage('选中的文档已不在当前活跃向量集合中。');
      return;
    }

    removeVectorDocsByIds(targets.map((item) => item.docId));
    evictVectorDocs(targets);
    setSelectedEvictDocIds([]);
    refreshVectorOverview();
    setVectorActionMessage(`已立即淘汰 ${targets.length} 篇文档的本地向量副本。`);
  };

  const handleRestoreSelectedDocs = async () => {
    if (selectedRestoreDocIds.length === 0) {
      setVectorActionMessage('请先勾选至少一篇待恢复文档。');
      return;
    }
    if (!canAttemptAutoNetwork()) {
      setVectorActionMessage('当前离线，恢复所选需要联网后再执行。');
      return;
    }

    setIsVectorSyncLoading(true);
    setVectorSyncError(null);
    try {
      const nextExcludedDocIds = getEvictedVectorDocIds().filter(
        (docId) => !selectedRestoreDocIds.includes(docId),
      );
      const syncResult = await syncAllVectorDeltaPages({
        docIds: selectedRestoreDocIds,
        excludedDocIds: nextExcludedDocIds,
      });
      const { snapshot, lastResponse: result } = syncResult;
      const nextMeta = readLocalVectorSyncMeta();
      setVectorSyncMeta(nextMeta);
      setRemoteVectorStatus({
        device_uuid: result.device_uuid,
        server_version: result.server_version,
        total_vectors: result.total_vectors,
        collection_name: result.collection_name,
      });
      restoreVectorDocs(selectedRestoreDocIds);
      setSelectedRestoreDocIds([]);
      refreshVectorOverview();
      const queuedBackfill = startBackgroundEmbeddingBackfillIfReady();
      setVectorActionMessage(
        `已恢复 ${selectedRestoreDocIds.length} 篇文档，本地当前共 ${snapshot.chunks.length} 条向量${
          queuedBackfill ? '，端侧语义向量将在后台增量回填' : ''
        }。`,
      );
      clearAutoNetworkBackoff();
    } catch {
      enterAutoNetworkBackoff();
      setVectorSyncError('恢复所选失败，请检查网络后重试。');
    } finally {
      setIsVectorSyncLoading(false);
    }
  };

  useEffect(() => {
    setRenameDraftTitle(managedDocument?.title || '');
    setRenameTitleMessage(null);
    setDocumentActionMessage(null);
    setIsRenamingTitle(false);
    setIsDocumentActionLoading(false);
    // 仅在切换文档/开关面板时重置，改名成功后保留提示文案
  }, [managedDocument?.id]);

  const handleRenameManagedDocument = async () => {
    if (!managedDocument || isRenamingTitle) {
      return;
    }
    const nextTitle = renameDraftTitle.trim();
    if (!nextTitle) {
      setRenameTitleMessage('标题不能为空。');
      return;
    }
    if (nextTitle === managedDocument.title) {
      setRenameTitleMessage('标题没有变化。');
      return;
    }
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      setRenameTitleMessage('当前离线，修改标题需要联网同步云端与本地向量。');
      return;
    }

    const docId = managedDocument.id;
    setIsRenamingTitle(true);
    setRenameTitleMessage(null);
    try {
      const result = await updateDocumentTitle(docId, nextTitle);
      let vectorNote = '';
      let cacheRefreshed = true;
      try {
        await fetchDocuments({ silent: true });
      } catch {
        // WD-Q3：云端标题已更新，但本机文档缓存刷新失败——本地 docTitle 会暂时回退旧值，
        // 明确告知而非静默回退（也不误报“改名失败”，因为云端已成功）。
        cacheRefreshed = false;
        vectorNote = '；但本机刷新失败，本地可能仍显示旧标题，请联网后重试';
      }
      if (
        cacheRefreshed &&
        (result.vector_followup === 'title_synced' || result.vector_followup === 'revectorized')
      ) {
        // WB-Q2：云端不再为改标题重嵌入，这里仅拉取定向 delta，让本地向量块的
        // docTitle 从刷新后的文档缓存追平（显示用 docTitle，不依赖 Chroma）。
        try {
          const titleSync = await syncAllVectorDeltaPages({ docIds: [docId], excludedDocIds: [] });
          refreshVectorOverview();
          const queuedBackfill = titleSync.syncedCount > 0 && startBackgroundEmbeddingBackfillIfReady();
          vectorNote =
            titleSync.syncedCount > 0
              ? `，并已刷新 ${titleSync.syncedCount} 个本地向量块的标题${
                  queuedBackfill ? '，端侧语义向量将在后台增量回填' : ''
                }`
              : '';
        } catch {
          vectorNote = '；本地向量标题刷新失败，可稍后在资源管理重试';
        }
      } else if (result.vector_followup === 'failed') {
        vectorNote = '；云端向量重建失败，可稍后重试向量化';
      }
      setManagedDocument({ ...managedDocument, title: result.title });
      if (currentReadingDocument?.id === docId) {
        setCurrentReadingDocument({ ...currentReadingDocument, title: result.title });
      }
      setRenameTitleMessage(`标题已更新为《${result.title}》${vectorNote}。`);
    } catch {
      setRenameTitleMessage('修改标题失败，请检查网络后重试。');
    } finally {
      setIsRenamingTitle(false);
    }
  };

  const clearLocalDocumentResources = async (document: DocumentItem) => {
    const docId = document.id;
    await ensureLocalVectorStoreHydrated();
    removeCachedDocumentById(docId);
    useAppStore.setState((state) => ({
      documents: state.documents.filter((item) => item.id !== docId),
    }));
    removeVectorDocsByIds([docId]);
    restoreVectorDocs([docId]);
    clearReaderQaHistory(docId);
    clearDocumentTranslationCache(docId);

    try {
      for (const key of [docId, 'tts-cloud:' + docId, 'tts-mock:' + docId]) {
        await removeCachedAudio('document', key);
      }
    } catch {
      // Local cache cleanup should not block hiding the document from this device.
    }

    if (
      currentAudioKind === 'document' &&
      currentAudioDocumentId === docId
    ) {
      clearAudio();
    }
    if (currentReadingDocument?.id === docId) {
      setCurrentReadingDocument(null);
    }
    refreshVectorOverview();
  };

  const handleLocalRemoveDocument = async (document: DocumentItem) => {
    if (isDocumentActionLoading) {
      return;
    }
    setIsDocumentActionLoading(true);
    try {
      const notice = await removeDocumentFromThisDevice(document, {
        hideDocumentLocally,
        readHiddenDocumentIds,
        setHiddenDocumentIds,
        clearLocalDocumentResources,
      });
      setManagedDocument(null);
      setLocalRemoveNotice(notice);
    } finally {
      setIsDocumentActionLoading(false);
    }
  };

  const handleRemoteDeleteDocument = async (document: DocumentItem) => {
    if (isDocumentActionLoading) {
      return;
    }
    setIsDocumentActionLoading(true);
    try {
      const result = await deleteDocumentFromCloud(document, {
        deleteRemoteDocument: deleteDocument,
        restoreDocumentLocally,
        readHiddenDocumentIds,
        setHiddenDocumentIds,
        clearLocalDocumentResources: async (deletedDocument) => {
          await clearLocalDocumentResources(deletedDocument);
          removeReadingProgress(deletedDocument.id);
          removeReaderAnnotationsByDoc(deletedDocument.id);
          clearPendingVectorSyncForDocs([deletedDocument.id]);
        },
        fetchDocumentsSilently: () => fetchDocuments({ silent: true }),
        enterAutoNetworkBackoff,
      });
      if (result.errorMessage) {
        setDocumentActionMessage(result.errorMessage);
        return;
      }
      if (result.notice) {
        setManagedDocument(null);
        setLocalRemoveNotice(result.notice);
      }
    } finally {
      setIsDocumentActionLoading(false);
    }
  };

  const handleRestoreLocalDocument = async (docId: string) => {
    restoreDocumentLocally(docId);
    setHiddenDocumentIds(readHiddenDocumentIds());
    setManagedDocument(null);
    setLocalRemoveNotice(null);
    if (canAttemptAutoNetwork()) {
      try {
        await fetchDocuments({ silent: true });
      } catch {
        // fetchDocuments falls back to cache when possible.
      }
    }
  };

  const replayPendingUploads = useCallback(async (force = false) => {
    if (replayingQueueRef.current) {
      return;
    }
    if (!force && (!active || isPassiveCloudBlocked() || isNonLibrarySessionActive() || !canAttemptAutoNetwork())) {
      return;
    }

    const pendingTasks = readPendingUploadsForReplay();
    if (pendingTasks.length === 0) {
      return;
    }

    replayingQueueRef.current = true;
    let successCount = 0;
    let failedCount = 0;
    let processingCount = 0;
    let shouldRefreshDocuments = false;
    const completedImports = new Map<string, string>();
    const syncedDocIds = new Set<string>();
    const summaryItems: ReplaySummary['items'] = [];

    try {
      if (pendingTasks.some((task) => task.kind === 'link')) {
        try {
          await fetchDocuments({ silent: true });
        } catch {
          // fetchDocuments internally falls back to cache when possible.
        }
      }

      for (const task of pendingTasks) {
        if (!force && (!active || isPassiveCloudBlocked() || isNonLibrarySessionActive())) break;
        try {
          if (task.kind === 'text') {
            const title = task.payload.title?.trim() || '离线文本速记';
            const rawContent = task.payload.raw_content?.trim();
            if (!rawContent) {
              await removePendingUploadById(task.id);
              failedCount += 1;
              summaryItems.push({
                taskId: task.id,
                kind: task.kind,
                label: getPendingUploadLabel(task),
                outcome: 'failed',
                message: '内容为空，已跳过该任务。',
              });
              continue;
            }
            const response = await createDocument({
              title,
              raw_content: rawContent,
              document_purpose: task.documentPurpose,
            }, task.id);
            syncedDocIds.add(response.doc_id);
            completedImports.set(task.id, response.doc_id);
            await removePendingUploadById(task.id);
            successCount += 1;
            shouldRefreshDocuments = true;
            summaryItems.push({
              taskId: task.id,
              kind: task.kind,
              label: getPendingUploadLabel(task),
              outcome: 'success',
              message: '已同步为正式文档。',
            });
            continue;
          }

          if (task.kind === 'link') {
            const url = task.payload.url?.trim();
            if (!url) {
              await removePendingUploadById(task.id);
              failedCount += 1;
              summaryItems.push({
                taskId: task.id,
                kind: task.kind,
                label: getPendingUploadLabel(task),
                outcome: 'failed',
                message: '链接为空，已跳过该任务。',
              });
              continue;
            }
            const existingLinkDocument = findExistingLinkDocument(url);
            if (existingLinkDocument) {
              completedImports.set(task.id, existingLinkDocument.id);
              await removePendingUploadById(task.id);
              successCount += 1;
              summaryItems.push({
                taskId: task.id,
                kind: task.kind,
                label: getPendingUploadLabel(task),
                outcome: 'success',
                message: '同源网页已存在，已跳过重复导入。',
              });
              continue;
            }
            const response = await importLinkDocument({ url, document_purpose: task.documentPurpose }, task.id);
            syncedDocIds.add(response.doc_id);
            completedImports.set(task.id, response.doc_id);
            await removePendingUploadById(task.id);
            successCount += 1;
            shouldRefreshDocuments = true;
            summaryItems.push({
              taskId: task.id,
              kind: task.kind,
              label: getPendingUploadLabel(task),
              outcome: 'success',
              message: '网页已重新抓取并入库。',
            });
            continue;
          }

          if (task.kind === 'voice') {
            if (task.status === 'pending') {
              const voiceFile = await readPendingFileBlob(task.id);
              if (!force && isNonLibrarySessionActive()) break;
              if (!voiceFile) {
                await removePendingUploadById(task.id);
                failedCount += 1;
                summaryItems.push({
                  taskId: task.id,
                  kind: task.kind,
                  label: getPendingUploadLabel(task),
                  outcome: 'failed',
                  message: '本地录音副本缺失，任务已移除。',
                });
                continue;
              }

              const response = await uploadVoiceNote({
                file: voiceFile,
                durationSec: task.payload.durationSec,
                note: task.payload.note,
                document_purpose: task.documentPurpose,
              }, task.id);
              await markPendingVoiceUploadAsProcessing(task.id, {
                remoteDocId: response.doc_id,
              });
              processingCount += 1;
              shouldRefreshDocuments = true;
              summaryItems.push({
                taskId: task.id,
                kind: task.kind,
                label: getPendingUploadLabel(task),
                outcome: 'processing',
                message: '录音已上传，正在后台转写与生成总结。',
              });
              continue;
            }

            const remoteDocId = task.payload.remoteDocId?.trim();
            if (!remoteDocId) {
              await removePendingUploadById(task.id);
              failedCount += 1;
              summaryItems.push({
                taskId: task.id,
                kind: task.kind,
                label: getPendingUploadLabel(task),
                outcome: 'failed',
                message: '远端语音文档标识缺失，任务已移除。',
              });
              continue;
            }

            await fetchDocuments({ silent: true });
            const matchedVoiceDoc = useAppStore.getState().findDocumentById(remoteDocId);
            if (!matchedVoiceDoc) {
              processingCount += 1;
              summaryItems.push({
                taskId: task.id,
                kind: task.kind,
                label: getPendingUploadLabel(task),
                outcome: 'processing',
                message: '后台处理中，稍后会继续跟进语音转写结果。',
              });
              continue;
            }

            if (matchedVoiceDoc.parse_status === 'ready') {
              // Older voice upload endpoints ignore the multipart purpose field.
              if (task.documentPurpose && matchedVoiceDoc.document_purpose !== task.documentPurpose) {
                await updateDocumentPurpose(remoteDocId, task.documentPurpose);
              }
              await removePendingUploadById(task.id);
              successCount += 1;
              shouldRefreshDocuments = true;
              syncedDocIds.add(remoteDocId);
              summaryItems.push({
                taskId: task.id,
                kind: task.kind,
                label: getPendingUploadLabel(task),
                outcome: 'success',
                message: '语音速记处理完成，已同步到文档列表。',
              });
              continue;
            }

            if (matchedVoiceDoc.parse_status === 'error') {
              await removePendingUploadById(task.id);
              failedCount += 1;
              summaryItems.push({
                taskId: task.id,
                kind: task.kind,
                label: getPendingUploadLabel(task),
                outcome: 'failed',
                message: '语音速记后台处理失败。',
              });
              continue;
            }

            processingCount += 1;
            summaryItems.push({
              taskId: task.id,
              kind: task.kind,
              label: getPendingUploadLabel(task),
              outcome: 'processing',
              message: '语音速记仍在后台处理中，稍后会继续跟进。',
            });
            continue;
          }

          if (task.status === 'pending') {
            const file = await readPendingFileBlob(task.id);
            if (!force && isNonLibrarySessionActive()) break;
            if (!file) {
              await removePendingUploadById(task.id);
              failedCount += 1;
              summaryItems.push({
                taskId: task.id,
                kind: task.kind,
                label: getPendingUploadLabel(task),
                outcome: 'failed',
                message: '本地文件副本缺失，任务已移除。',
              });
              continue;
            }

            const response = await uploadDocument(file, task.id, task.documentPurpose);
            await markPendingFileUploadAsProcessing(task.id, {
              remoteTaskId: response.task_id,
              remoteDocId: response.doc_id,
            });
            processingCount += 1;
            shouldRefreshDocuments = true;
            summaryItems.push({
              taskId: task.id,
              kind: task.kind,
              label: getPendingUploadLabel(task),
              outcome: 'processing',
              message: '已上传，正在解析。',
            });
            continue;
          }

          const remoteTaskId = task.payload.remoteTaskId?.trim();
          if (!remoteTaskId) {
            await removePendingUploadById(task.id);
            failedCount += 1;
            summaryItems.push({
              taskId: task.id,
              kind: task.kind,
              label: getPendingUploadLabel(task),
              outcome: 'failed',
              message: '远端任务标识缺失，任务已移除。',
            });
            continue;
          }

          const parseTask = await fetchDocumentParseTask(remoteTaskId);
          if (parseTask.status === 'ready') {
            await removePendingUploadById(task.id);
            successCount += 1;
            shouldRefreshDocuments = true;
            syncedDocIds.add(parseTask.doc_id);
            completedImports.set(task.id, parseTask.doc_id);
            setReadyImport(parseTask.doc_id);
            summaryItems.push({
              taskId: task.id,
              kind: task.kind,
              label: getPendingUploadLabel(task),
              outcome: 'success',
              message: formatReadyTaskMessage(parseTask),
            });
            continue;
          }

          if (parseTask.status === 'failed') {
            await removePendingUploadById(task.id);
            failedCount += 1;
            summaryItems.push({
              taskId: task.id,
              kind: task.kind,
              label: getPendingUploadLabel(task),
              outcome: 'failed',
              message: parseTask.error_message || '文件解析失败。',
            });
            continue;
          }

          processingCount += 1;
          summaryItems.push({
            taskId: task.id,
            kind: task.kind,
            label: getPendingUploadLabel(task),
            outcome: 'processing',
            message: '文件仍在解析中，稍后会继续跟进。',
          });
        } catch (error) {
          const message = error instanceof Error ? error.message : 'offline replay failed';
          const shouldRetryLater =
            task.kind === 'link'
              ? shouldQueueLinkImportAsOfflineTask(message)
              : shouldQueueAsOfflineTask(message);
          if (shouldRetryLater) {
            consecutiveReplayFailures = Math.min(consecutiveReplayFailures + 1, 10);
            const backoffMs = Math.min(
              AUTO_NETWORK_BACKOFF_MS * Math.pow(2, consecutiveReplayFailures),
              MAX_AUTO_NETWORK_BACKOFF_MS,
            );
            enterAutoNetworkBackoff(backoffMs);
            break;
          }
          await removePendingUploadById(task.id);
          failedCount += 1;
          summaryItems.push({
            taskId: task.id,
            kind: task.kind,
            label: getPendingUploadLabel(task),
            outcome: 'failed',
            message:
              task.kind === 'file'
                ? explainUploadError(message)
                : task.kind === 'link'
                  ? explainLinkImportError(message)
                  : task.kind === 'voice'
                    ? explainDocumentsError(message)
                    : explainDocumentsError(message),
          });
        }
      }
    } finally {
      replayingQueueRef.current = false;
    }

    refreshPendingUploadCount();
    if (successCount > 0) {
      consecutiveReplayFailures = 0;
    }
    if (shouldRefreshDocuments) {
      lastFetchDocumentsCall = Date.now();
      await fetchDocuments({ silent: true });
      clearAutoNetworkBackoff();
    }
    if (syncedDocIds.size > 0) {
      void syncDocumentVectorsThenBackfill(Array.from(syncedDocIds));
    }
    for (const [taskId, docId] of completedImports) {
      window.dispatchEvent(new CustomEvent('pagesail:import-ready', {detail:{taskId,docId}}));
    }
    if (summaryItems.length > 0) {
      const summary: ReplaySummary = {
        updatedAt: new Date().toISOString(),
        successCount,
        failedCount,
        processingCount,
        items: summaryItems,
      };
      writeLatestReplaySummary(summary);
      setLatestReplaySummary(summary);
    }
  }, [active, fetchDocuments, refreshPendingUploadCount, syncDocumentVectorsThenBackfill]);

  const handleRefreshAndReplay = useCallback(async () => {
    await fetchDocuments();
    const state = useAppStore.getState();
    if (!state.documentsError) {
      clearAutoNetworkBackoff();
    }
    await replayPendingUploads(true);
  }, [fetchDocuments, replayPendingUploads]);

  useEffect(() => {
    if (active && !isPassiveCloudBlocked() && navigator.onLine) replayPendingUploads();

    // App also resets the mode on teardown. Let Home cancel that replay on unmount.
    let resumeTimer: number | undefined;
    const unsubscribe = subscribeActiveTempReadingOpenMode((mode) => {
      window.clearTimeout(resumeTimer);
      if (active && mode === 'library' && !isPassiveCloudBlocked() && navigator.onLine && readPendingUploadsForReplay().length > 0) {
        resumeTimer = window.setTimeout(() => void replayPendingUploads(), 0);
      }
    });

    const triggerReplay = () => {
      if (!active || isPassiveCloudBlocked() || isNonLibrarySessionActive() || !canAttemptAutoNetwork()) {
        return;
      }

      if (typeof navigator !== 'undefined' && navigator.onLine) {
        clearAutoNetworkBackoff();
      }

      const state = useAppStore.getState();
      // When connection is back, reconcile document source first so offline badge can clear.
      // Skip if fetchDocuments was already called within the last 5 seconds to avoid
      // redundant requests from multiple trigger sources (online/focus/visibility/timer).
      const now = Date.now();
      if ((state.isUsingOfflineDocuments || Boolean(state.documentsError) || state.initialFetchDeferred) && now - lastFetchDocumentsCall > 5000) {
        lastFetchDocumentsCall = now;
        void fetchDocuments({ silent: true });
      }

      void replayPendingUploads();
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        triggerReplay();
      }
    };

    window.addEventListener('online', triggerReplay);
    window.addEventListener('focus', triggerReplay);
    document.addEventListener('visibilitychange', handleVisibilityChange);

    const timer = window.setInterval(() => {
      if (pendingUploadCount > 0 || isUsingOfflineDocuments || Boolean(documentsError) || initialFetchDeferred) {
        triggerReplay();
      }
    }, 8000);

    return () => {
      unsubscribe();
      window.clearTimeout(resumeTimer);
      window.removeEventListener('online', triggerReplay);
      window.removeEventListener('focus', triggerReplay);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.clearInterval(timer);
    };
  }, [active, outboundPolicyRevision, pendingUploadCount, isUsingOfflineDocuments, documentsError, replayPendingUploads, fetchDocuments]);

  useEffect(() => {
    if (!selectedFile?.taskId || selectedFile.status !== 'processing') {
      return;
    }

    let stopped = false;
    let retryCount = 0;
    let retryTimer: number | null = null;
    const poll = async () => {
      if (!active || isPassiveCloudBlocked()) return;
      try {
        const task = await fetchDocumentParseTask(selectedFile.taskId!);
        if (stopped) {
          return;
        }
        retryCount = 0;
        if (task.status === 'ready') {
          await fetchDocuments();
          void syncDocumentVectorsThenBackfill([task.doc_id]);
          const ragWarningMessage = getTaskRagMessage(task);
          setSelectedFile((current) =>
            current && current.taskId === task.task_id
              ? {
                  ...current,
                  status: 'ready',
                  errorMessage: null,
                  docId: task.doc_id,
                  ragStatus: task.rag_status ?? null,
                  ragWarningMessage,
                  vectorChunkCount: task.vector_chunk_count ?? null,
                }
              : current,
          );
          if (ragWarningMessage) {
            return;
          }
          const detailedDocument = await ensureDocumentDetail(task.doc_id);
          if (stopped) {
            return;
          }
          if (detailedDocument) {
            setCurrentReadingDocument(detailedDocument);
            setFabPanel(null);
            setSelectedFile(null);
            onNavigate('reader');
          }
          return;
        }
        if (task.status === 'failed') {
          setSelectedFile((current) =>
            current && current.taskId === task.task_id
              ? {
                  ...current,
                  status: 'failed',
                  errorMessage: task.error_message || '解析失败，请稍后重试。',
                }
              : current,
          );
          return;
        }
        retryTimer = window.setTimeout(poll, 1800);
      } catch (error) {
        if (stopped) {
          return;
        }
        retryCount += 1;
        if (retryCount >= 5) {
          setSelectedFile(current => current?.taskId === selectedFile.taskId
            ? { ...current, status: 'status_unavailable', errorMessage: '暂时无法读取任务状态。请检查网络后重试。' }
            : current);
          return;
        }
        setQueueNoticeMessage('暂时无法查询解析状态，网络恢复后会继续检查。');
        retryTimer = window.setTimeout(poll, Math.min(30_000, 1800 * 2 ** Math.min(retryCount, 4)));
      }
    };

    const timer = window.setTimeout(poll, 1200);
    return () => {
      stopped = true;
      window.clearTimeout(timer);
      if (retryTimer !== null) {
        window.clearTimeout(retryTimer);
      }
    };
  }, [active, outboundPolicyRevision,
    selectedFile?.taskId,
    selectedFile?.status,
    ensureDocumentDetail,
    fetchDocuments,
    onNavigate,
    setCurrentReadingDocument,
    setFabPanel,
    syncDocumentVectorsThenBackfill,
  ]);

  useEffect(() => {
    if (activeFabPanel !== 'voice' || !isVoiceRecording) {
      return;
    }

    const timer = window.setInterval(() => {
      setRecordingTime((prev) => prev + 1);
    }, 1000);

    return () => {
      window.clearInterval(timer);
    };
  }, [activeFabPanel, isVoiceRecording]);

  useEffect(() => {
    if (pendingVoiceNoteDocIds.length === 0) {
      return;
    }

    let stopped = false;
    const poll = async () => {
      if (!active || isPassiveCloudBlocked()) return;
      if (canAttemptAutoNetwork()) {
        try {
          await fetchDocuments({ silent: true });
        } catch {
          // fetchDocuments internally degrades to cache if needed.
        }
      }
      if (!stopped) {
        window.setTimeout(poll, 4000);
      }
    };

    const timer = window.setTimeout(poll, 1800);
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [active, outboundPolicyRevision, fetchDocuments, pendingVoiceNoteDocIds]);

  useEffect(() => {
    if (pendingVoiceNoteDocIds.length === 0 || documents.length === 0) {
      return;
    }

    const readyDoc = documents.find(
      (item) =>
        pendingVoiceNoteDocIds.includes(item.id) &&
        item.document_type === 'voice_note' &&
        item.parse_status === 'ready',
    );
    if (readyDoc) {
      setReadyVoiceNoteNotice(readyDoc);
      setPendingVoiceNoteDocIds((current) => current.filter((docId) => docId !== readyDoc.id));
      void syncDocumentVectorsThenBackfill([readyDoc.id]);
      return;
    }

    const failedDoc = documents.find(
      (item) =>
        pendingVoiceNoteDocIds.includes(item.id) &&
        item.document_type === 'voice_note' &&
        item.parse_status === 'error',
    );
    if (failedDoc) {
      setPendingVoiceNoteDocIds((current) => current.filter((docId) => docId !== failedDoc.id));
      setQueueNoticeMessage('一条语音速记后台处理失败，请稍后重试。');
    }
  }, [documents, pendingVoiceNoteDocIds, syncDocumentVectorsThenBackfill]);

  useEffect(() => {
    if (activeFabPanel !== 'voice') {
      return;
    }

    if (!isVoiceRecording) {
      stopCurrentVoiceCapture(false);
      return;
    }

    if (typeof window === 'undefined' || typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      setVoiceErrorMessage('当前环境暂不支持麦克风录音，请改用手动输入转写内容。');
      setIsVoiceRecording(false);
      return;
    }

    let cancelled = false;

    const startVoiceCapture = async () => {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        if (cancelled) {
          stream.getTracks().forEach((track) => track.stop());
          return;
        }

        stopVoiceStreamTracks();
        mediaStreamRef.current = stream;

        const supportedMimeType =
          typeof MediaRecorder !== 'undefined' && typeof MediaRecorder.isTypeSupported === 'function'
            ? ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/mp4;codecs=mp4a.40.2']
                .find((candidate) => MediaRecorder.isTypeSupported(candidate))
            : undefined;

        const recorder = supportedMimeType
          ? new MediaRecorder(stream, { mimeType: supportedMimeType })
          : new MediaRecorder(stream);

        voiceMimeTypeRef.current = recorder.mimeType || supportedMimeType || 'audio/webm';
        recorder.ondataavailable = (event) => {
          if (event.data.size <= 0) {
            return;
          }
          voiceChunksRef.current = [...voiceChunksRef.current, event.data];
          setRecordedVoiceByteSize(
            new Blob(voiceChunksRef.current, { type: voiceMimeTypeRef.current || event.data.type || 'audio/webm' }).size,
          );
        };
        recorder.onerror = () => {
          setVoiceErrorMessage('录音失败，请检查麦克风权限后重试。');
          setIsVoiceRecording(false);
        };
        recorder.onstop = () => {
          if (mediaRecorderRef.current !== recorder) return;
          stopVoiceStreamTracks();
          mediaRecorderRef.current = null;
        };

        mediaRecorderRef.current = recorder;
        recorder.start(800);
        if (voiceOrbRef.current) stopRippleMeterRef.current = startVoiceRippleMeter(stream, voiceOrbRef.current);
        setVoiceErrorMessage(null);
      } catch (error) {
        if (cancelled) {
          return;
        }
        const errorName = error instanceof DOMException ? error.name : '';
        if (errorName === 'NotAllowedError' || errorName === 'PermissionDeniedError') {
          setVoiceErrorMessage('麦克风权限未授予，请在系统权限设置中允许录音后重试。');
        } else if (errorName === 'NotReadableError' || errorName === 'TrackStartError') {
          setVoiceErrorMessage('麦克风当前不可读，可能被其他应用占用，请稍后重试。');
        } else if (errorName === 'SecurityError') {
          setVoiceErrorMessage('当前容器未通过录音安全校验，请改用离线构建模式或真机正式包验证。');
        } else {
          setVoiceErrorMessage('麦克风权限未授予或当前容器不支持录音，请允许录音后重试。');
        }
        setIsVoiceRecording(false);
      }
    };

    void startVoiceCapture();

    return () => {
      cancelled = true;
    };
  }, [activeFabPanel, isVoiceRecording]);

  useEffect(
    () => () => {
      stopCurrentVoiceCapture(true);
    },
    [],
  );

  useEffect(() => {
    if (active) return;
    openDocSeqRef.current += 1;
    setIsVoiceRecording(false);
    stopCurrentVoiceCapture(true);
    setRecordingTime(0);
  }, [active]);

  const performDocumentUpload = async (file: File) => {
    const initialState: SelectedFileState = {
      file,
      name: file.name,
      sizeLabel: formatFileSize(file.size),
      status: 'uploading',
      errorMessage: null,
    };
    setSelectedFile(initialState);

    try {
      const response = await uploadDocument(file, undefined, importPurpose);
      setSelectedFile({
        file,
        name: response.source_file_name || file.name,
        sizeLabel: formatFileSize(file.size),
        taskId: response.task_id,
        docId: response.doc_id,
        // A successful upload has a task ID. Poll it even when parsing already started.
        status: 'processing',
        errorMessage: null,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : '上传失败';
      if (shouldQueueAsOfflineTask(message)) {
        try {
          await enqueuePendingFileUpload(file, importPurpose);
          refreshPendingUploadCount();
          setQueueNoticeMessage('当前离线，文件已加入待同步队列。');
          setSelectedFile({ file, name: file.name, sizeLabel: formatFileSize(file.size), status: 'queued', errorMessage: null });
        } catch (queueError) {
          setSelectedFile({ file, name: file.name, sizeLabel: formatFileSize(file.size), status: 'failed', errorMessage: queueError instanceof Error ? queueError.message : '本机保存失败，请重新选择文件' });
        }
      } else {
        setSelectedFile({
          file,
          name: file.name,
          sizeLabel: formatFileSize(file.size),
          status: 'failed',
          errorMessage: explainUploadError(message),
        });
      }
    }
  };

  const handleChooseFile = () => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.pdf,.doc,.docx,.ppt,.pptx,.png,.jpg,.jpeg,.jp2,.webp,.gif,.bmp,.html,.md,.markdown';
    input.onchange = async () => {
      try {
        const file = input.files?.[0];
        if (!file) return;
        try {
          const sourceSha256 = await computeFileSha256(file);
          if (sourceSha256 || file.name) {
            const duplicates = await checkDocumentDuplicate({ sourceSha256, fileName: file.name });
            if (duplicates.exact_matches.length > 0 || duplicates.name_matches.length > 0) {
              setPendingDuplicateCheck({ file, duplicates });
              return;
            }
          }
        } catch {
          // Offline or legacy backend: fall through gracefully to normal upload.
        }
        await performDocumentUpload(file);
      } finally {
        input.value = '';
      }
    };
    input.click();
  };

  const openDocumentById = async (docId: string, excerpt = '', paragraphId?: string | null, paragraphIndex = 0) => {
    const seq = ++openDocSeqRef.current;
    let matched = findDocumentById(docId);
    if (!matched) {
      try {
        await fetchDocuments();
      } catch {
        // fetchDocuments internally falls back to cache when possible.
      }
      matched = useAppStore.getState().findDocumentById(docId);
    }
    if (matched) {
      const blockReason = getDocumentReadBlockReason(matched);
      if (blockReason) {
        setQueueNoticeMessage(blockReason);
        return;
      }
      const detailedDocument = await ensureDocumentDetail(matched);
      if (openDocSeqRef.current !== seq) return;
      if (!detailedDocument) {
        setQueueNoticeMessage(
          getDocumentReadBlockReason(useAppStore.getState().findDocumentById(docId)) ||
            '文章正文暂未同步到本机，请联网后再打开。',
        );
        return;
      }
      setCurrentReadingDocument(detailedDocument);
      const saved = getReadingProgressByDocId(docId);
      if (excerpt || paragraphId) {
        setPendingWormholeTarget({ docId, paragraphId, paragraphIndex, paragraphPreview: excerpt, triggeredAt: Date.now() });
      } else if (saved && saved.paragraphIndex > 0) {
        setPendingWormholeTarget({
          docId,
          resumeReading: true,
          paragraphId: saved.paragraphId,
          paragraphIndex: saved.paragraphIndex,
          paragraphPreview: saved.paragraphPreview,
          triggeredAt: Date.now(),
        });
      }
      onNavigate('reader');
    }
  };

  const handleSaveText = async () => {
    const normalized = textDraft.trim();
    if (!normalized) {
      setTextErrorMessage('请先输入内容，再保存到大脑。');
      return;
    }

    setIsSavingText(true);
    setTextErrorMessage(null);
    try {
      const response = await createDocument({
        title: deriveTextDocumentTitle(normalized),
        raw_content: normalized,
        document_purpose: importPurpose,
      });
      void syncDocumentVectorsThenBackfill([response.doc_id]);
      setFabPanel(null);
      setTextDraft('');
      if (autoExplore) scheduleExploration(response.doc_id);
      await openDocumentById(response.doc_id);
    } catch (error) {
      const message = error instanceof Error ? error.message : '文本保存失败';
      if (shouldQueueAsOfflineTask(message)) {
        try {
          enqueuePendingTextDraft({ documentPurpose: importPurpose, title: deriveTextDocumentTitle(normalized), raw_content: normalized });
          refreshPendingUploadCount();
          setQueueNoticeMessage('当前离线，文本速记已加入待同步队列。');
          setFabPanel(null);
          setTextDraft('');
        } catch (queueError) {
          setTextErrorMessage(queueError instanceof Error ? queueError.message : '本机保存失败，请保留输入内容后重试');
        }
      } else {
        setTextErrorMessage(explainDocumentsError(message));
      }
    } finally {
      setIsSavingText(false);
    }
  };

  const handleSaveVoiceDraft = async () => {
    const normalized = voiceDraft.trim();
    const hasRecordedVoice = recordedVoiceByteSize > 0 || isVoiceRecording;

    if (!hasRecordedVoice && !normalized) {
      setVoiceErrorMessage('请先输入语音转写内容，再保存。');
      return;
    }

    setIsSavingVoice(true);
    setVoiceErrorMessage(null);
    try {
      if (hasRecordedVoice) {
        const consumedSeconds = getCurrentRecordedSeconds();
        setIsVoiceRecording(false);
        const voiceFile = await flushRecordedVoiceFile();
        if (!voiceFile) {
          throw new Error('No recorded voice note available');
        }

        const response = await uploadVoiceNote({
          file: voiceFile,
          document_purpose: importPurpose,
          durationSec: consumedSeconds,
          note: normalized,
        });
        closeVoicePanel();
        setPendingVoiceNoteDocIds((current) =>
          current.includes(response.doc_id) ? current : [response.doc_id, ...current],
        );
        setQueueNoticeMessage('语音速记已提交后台处理，可继续记录其他内容，完成后会在首页提示你查看。');
        void fetchDocuments({ silent: true });
      } else {
        const title = `语音速记 ${new Date().toLocaleString('zh-CN', { hour12: false })}`;
        const rawContent = `【语音速记】\n录制时长：${getCurrentRecordedSeconds()} 秒\n\n${normalized}`;
        const response = await createDocument({
          title,
          raw_content: rawContent,
          document_purpose: importPurpose,
        });
        void syncDocumentVectorsThenBackfill([response.doc_id]);
        closeVoicePanel();
        await openDocumentById(response.doc_id);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : '语音速记保存失败';
      if (!hasRecordedVoice && shouldQueueAsOfflineTask(message)) {
        const title = `语音速记 ${new Date().toLocaleString('zh-CN', { hour12: false })}`;
        const rawContent = `【语音速记】\n录制时长：${getCurrentRecordedSeconds()} 秒\n\n${normalized}`;
        try {
          enqueuePendingTextDraft({ documentPurpose: importPurpose, title, raw_content: rawContent });
          refreshPendingUploadCount();
          setQueueNoticeMessage('当前离线，语音速记已加入待同步队列。');
          closeVoicePanel();
        } catch (queueError) {
          setVoiceErrorMessage(queueError instanceof Error ? queueError.message : '本机保存失败，请保留输入内容后重试');
        }
      } else if (hasRecordedVoice && shouldQueueAsOfflineTask(message)) {
        const voiceFile = await flushRecordedVoiceFile();
        if (!voiceFile) {
          setVoiceErrorMessage('当前离线，录音副本生成失败，请重新录制后再试。');
        } else {
          try {
            await enqueuePendingVoiceUpload({ documentPurpose: importPurpose, file: voiceFile, durationSec: getCurrentRecordedSeconds(), note: normalized });
            refreshPendingUploadCount();
            setQueueNoticeMessage('当前离线，语音录音已加入待同步队列，联网后会自动上传并转写。');
            closeVoicePanel();
          } catch (queueError) {
            setVoiceErrorMessage(queueError instanceof Error ? queueError.message : '录音暂未保存，请重试');
          }
        }
      } else {
        setVoiceErrorMessage(explainDocumentsError(message));
      }
    } finally {
      setIsSavingVoice(false);
    }
  };

  const handleImportLink = async () => {
    let normalized: string;
    try {
      normalized = sharedUrl(linkUrl) || normalizeUserWebUrlInput(linkUrl);
    } catch (error) {
      setLinkErrorMessage(
        error instanceof UserWebUrlInputError
          ? error.message
          : '网址格式不支持，仅支持公开的 http:// 或 https:// 网页地址。',
      );
      return;
    }

    setIsExtractingLink(true);
    setLinkErrorMessage(null);
    try {
      const existingLinkDocument = findExistingLinkDocument(normalized);
      if (existingLinkDocument) {
        setFabPanel(null);
        setLinkUrl('');
        setQueueNoticeMessage('该网页已存在，已打开已有文章。');
        await openDocumentById(existingLinkDocument.id);
        return;
      }

      const response = await importLinkDocument({ url: normalized, document_purpose: importPurpose });
      void syncDocumentVectorsThenBackfill([response.doc_id]);
      setFabPanel(null);
      setLinkUrl('');
      if (autoExplore) scheduleExploration(response.doc_id);
      await openDocumentById(response.doc_id);
    } catch (error) {
      const message = error instanceof Error ? error.message : '链接导入失败';
      if (shouldQueueLinkImportAsOfflineTask(message)) {
        try {
          enqueuePendingLinkImport({ documentPurpose: importPurpose, url: normalized });
          refreshPendingUploadCount();
          setQueueNoticeMessage('当前离线，网页导入已加入待同步队列。');
          setFabPanel(null);
          setLinkUrl('');
        } catch (queueError) {
          setLinkErrorMessage(queueError instanceof Error ? queueError.message : '本机保存失败，请保留链接后重试');
        }
      } else {
        setLinkErrorMessage(explainLinkImportError(message));
      }
    } finally {
      setIsExtractingLink(false);
    }
  };

  const handlePasteLink = async () => {
    try {
      const text = await navigator.clipboard.readText();
      if (text?.trim()) {
        setLinkUrl(text.trim());
        setLinkErrorMessage(null);
      }
    } catch {
      setLinkErrorMessage('系统未授权读取剪贴板，请手动粘贴链接。');
    }
  };

  const handleOpenSelectedFileDocument = async () => {
    const docId = selectedFile?.docId;
    if (!docId) {
      return;
    }
    const matched = useAppStore.getState().documents.find((item) => item.id === docId) || null;
    const blockReason = matched ? getDocumentReadBlockReason(matched) : null;
    if (blockReason) {
      setSelectedFile((current) =>
        current && current.docId === docId ? { ...current, ragWarningMessage: blockReason } : current,
      );
      return;
    }
    const detailedDocument = await ensureDocumentDetail(docId);
    if (!detailedDocument) {
      const latestReason = getDocumentReadBlockReason(useAppStore.getState().findDocumentById(docId));
      setSelectedFile((current) =>
        current && current.docId === docId
          ? { ...current, errorMessage: latestReason || '文档正文暂未同步完成，请稍后重试。' }
          : current,
      );
      return;
    }
    setCurrentReadingDocument(detailedDocument);
    setFabPanel(null);
    setSelectedFile(null);
    onNavigate('reader');
  };

  const vectorRemoteCount = remoteVectorStatus?.total_vectors ?? vectorSyncMeta?.totalVectors ?? 0;
  const leastRecentlyUsedPreview = pickLeastRecentlyAccessedDocs(3);
  const canRestoreVectors = canAttemptAutoNetwork();
  const hiddenDocumentIdSet = new Set(hiddenDocumentIds);
  const visibleDocuments = documents.filter((document) => !hiddenDocumentIdSet.has(document.id));
  const filteredDocuments = filterDocumentsByActiveCategory(visibleDocuments, activeCategory);
  const continueReadingDoc =
    continueReadingEntry &&
    (continueReadingEntry.readSeconds >= 30 || continueReadingEntry.paragraphIndex > 0)
      ? visibleDocuments.find((document) => document.id === continueReadingEntry.docId) || null
      : null;

  const handleContinueReading = async () => {
    if (!continueReadingDoc || !continueReadingEntry) {
      return;
    }
    const detailedDocument = await ensureDocumentDetail(continueReadingDoc);
    if (!detailedDocument) {
      setQueueNoticeMessage('继续阅读需要同步完整正文，请联网后再试。');
      return;
    }
    setCurrentReadingDocument(detailedDocument);
    if (continueReadingEntry.paragraphIndex > 0) {
      setPendingWormholeTarget({
        docId: detailedDocument.id,
        resumeReading: true,
        paragraphId: continueReadingEntry.paragraphId,
        paragraphIndex: continueReadingEntry.paragraphIndex,
        paragraphPreview: continueReadingEntry.paragraphPreview,
        triggeredAt: Date.now(),
      });
    }
    onNavigate('reader');
  };

  const [practicing, setPracticing] = useState(import.meta.env.VITE_PRACTICE === 'true');
  if (practicing) {
    return <Suspense fallback={<div className="tablet-home p-10">正在载入练习…</div>}>
      <Practice onClose={() => setPracticing(false)} open={(doc, excerpt) => {
        setCurrentReadingDocument(doc);
        setPendingWormholeTarget({
          docId: doc.id, paragraphIndex: 0, paragraphPreview: excerpt, triggeredAt: Date.now(),
        });
        onNavigate('reader');
      }}/>
    </Suspense>;
  }

  const displayedDocuments = filteredDocuments.slice(0, visibleArticleLimit);
  const displayedArticles = displayedDocuments.map((document) => {
    const rawContentLength = document.raw_content_length ?? document.raw_content.length;
    const estimatedMinutes = Math.max(1, Math.ceil(rawContentLength / 400));
    const isDegraded = isDegradedDocument(document);
    const readBlockReason = getDocumentReadBlockReason(document);
    const contentPreview = document.content_preview ?? document.raw_content;
    return {
      id: document.id,
      title: formatReadableDocumentTitle(document.title, document.source_url),
      time: `${estimatedMinutes} min`,
      summary: readBlockReason || (isDegraded
        ? '网页正文识别异常，已降级保存，请打开后手动确认。'
        : contentPreview.slice(0, 80) || '暂无摘要'),
      ai: false,
      category: resolveDocumentCategory(document),
      parseStatus: isDegraded ? 'degraded' : document.parse_status,
    };
  });

  return (
    <div
      onTouchStart={classic ? handleHomeTouchStart : undefined}
      onTouchEnd={classic ? handleHomeTouchEnd : undefined}
      className={cn(classic ? "tablet-home min-h-screen pb-24 px-4 pt-12 relative transition-colors duration-700" : "tablet-home quiet-home min-h-screen relative", isDarkMode ? "bg-[#151518]" : "bg-[#F9F8F6]")}
    >
      {!classic ? <>
        <QuietLibrary docs={visibleDocuments} active={!!active} dark={isDarkMode} loading={isDocumentsLoading} navigate={onNavigate}
          open={id=>void openDocumentById(id)} manage={(doc, anchor)=>{setManageAnchor(anchor);setManagedDocument(doc);}}
          create={panel=>panel==='voice' ? openVoicePanel() : setFabPanel(panel)}
          search={(history, folderId)=>{setHistoryFirst(history);setSearchFolderId(folderId);setIsSearchExpanded(true);}}
          toggleTheme={toggleTheme} about={()=>setIsAboutOpen(true)} />
        {isSearchExpanded && <LibraryLookup historyFirst={historyFirst} initialFolderId={searchFolderId} docs={visibleDocuments} dark={isDarkMode}
          close={()=>setIsSearchExpanded(false)} open={async (...args)=>{setIsSearchExpanded(false);await openDocumentById(...args);}} />}
      </> : <>
      {/* Header with Fluid Search */}
      <header className="relative flex justify-between items-center mb-8 h-10">
            <div
              className="home-greeting flex items-center gap-3" data-hidden={isSearchExpanded} inert={isSearchExpanded}
            >
              <button 
                onClick={() => setDrawerOpen(true)}
                className={`p-2 -ml-2 rounded-full transition-colors ${isDarkMode ? 'hover:bg-gray-800/50' : 'hover:bg-gray-200/50'}`}
              >
                <Aperture className={`w-6 h-6 stroke-[1.5] ${isDarkMode ? 'text-gray-300' : 'text-gray-800'}`} />
              </button>
              <h1 className={`text-2xl font-medium tracking-tight transition-colors duration-700 ${isDarkMode ? 'text-gray-100' : 'text-gray-900'}`}>
                {homeGreeting.title}，<br/>
                <span className="home-quote text-[18px] leading-6">{homeGreeting.quote}</span>
              </h1>
            </div>
          {isSearchExpanded && <LibraryLookup historyFirst={historyFirst} docs={visibleDocuments} dark={isDarkMode}
            close={() => setIsSearchExpanded(false)}
            open={async (id, excerpt, paragraphId, paragraphIndex) => {
              setIsSearchExpanded(false);
              await openDocumentById(id, excerpt, paragraphId, paragraphIndex);
            }} />}

        {!isSearchExpanded && (
          <motion.button 
            key="search-btn"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            onClick={() => {setHistoryFirst(false); setSearchFolderId(undefined); setIsSearchExpanded(true);}}
            aria-label="搜索资料与联想记录"
            className={`library-search-trigger p-2 rounded-full transition-colors z-10 absolute right-0 top-0 ${isDarkMode ? 'hover:bg-gray-800/50' : 'hover:bg-gray-200/50'}`}
          >
            <span className="library-search-caption">搜索资料与联想记录</span>
            <Search className={`w-5 h-5 stroke-[1.5] ${isDarkMode ? 'text-gray-300' : 'text-gray-400'}`} />
          </motion.button>
        )}
      </header>

      {/* Mind Sync Digest Banner */}
      <AnimatePresence>
        {latestUnreadMindSync && (
          <motion.div
            initial={{ opacity: 0, height: 0, marginTop: 0, marginBottom: 0 }}
            animate={{ opacity: 1, height: 'auto', marginTop: 0, marginBottom: 32 }}
            exit={{ opacity: 0, height: 0, marginTop: 0, marginBottom: 0 }}
            className="overflow-hidden"
          >
            <motion.div
              whileTap={{ scale: 0.98 }}
              onClick={() => onNavigate('archive')}
              className={cn(
                "mx-4 py-2.5 px-4 rounded-2xl flex items-center justify-between cursor-pointer transition-colors duration-700",
                isDarkMode 
                  ? "bg-[#2D1B4E]/30 border border-[#D6BCFA]/10" 
                  : "bg-[#F4F0FF]/80 border border-[#6B46C1]/10"
              )}
            >
              {/* Left Side: Content */}
              <div className="flex items-center gap-2">
                <Sparkles className={cn("w-3.5 h-3.5 animate-pulse", isDarkMode ? "text-[#D6BCFA]" : "text-[#6B46C1]")} />
                <span className={cn(
                  "text-[13px] font-medium tracking-wide",
                  isDarkMode ? "text-[#D6BCFA]" : "text-[#6B46C1]"
                )}>
                  有新的复盘 · {latestUnreadMindSync.theme}
                </span>
              </div>

              {/* Right Side: Icon */}
              <Play className={cn("w-4 h-4 fill-current", isDarkMode ? "text-[#D6BCFA]" : "text-[#6B46C1]")} />
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {readyVoiceNoteNotice && (
          <motion.div
            initial={{ opacity: 0, height: 0, marginTop: 0, marginBottom: 0 }}
            animate={{ opacity: 1, height: 'auto', marginTop: 0, marginBottom: 20 }}
            exit={{ opacity: 0, height: 0, marginTop: 0, marginBottom: 0 }}
            className="overflow-hidden"
          >
            <div className="mx-1">
              <StatusCard
                isDarkMode={isDarkMode}
                tone="accent"
                icon={<Mic className={cn("w-4 h-4", isDarkMode ? "text-[#D6BCFA]" : "text-[#6B46C1]")} />}
                title="语音速记已处理完成"
                description={`《${readyVoiceNoteNotice.title}》已完成转写与总结，点击即可查看。`}
                actionLabel="立即查看"
                onAction={() => {
                  void openDocumentById(readyVoiceNoteNotice.id);
                  setReadyVoiceNoteNotice(null);
                }}
              />
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Nav Chips */}
      <div className="library-filters flex gap-3 overflow-x-auto scroll-smooth hide-scrollbar mb-3 pb-2 -mx-4 px-4">
        {['全部', '文本类', '链接类', '文件类'].map((tag) => (
          <NavChip
            key={tag}
            tag={tag}
            isActive={activeCategory === tag}
            isDarkMode={isDarkMode}
            onClick={() => setCategory(tag)}
          />
        ))}
      </div>

      <div className="mb-5 grid grid-cols-2 gap-3 text-sm font-medium sm:flex">
        <button className="flex min-h-11 items-center justify-center gap-2 rounded-xl bg-[#6B46C1] px-4 text-white transition hover:bg-[#5938ab]"
          onClick={() => window.dispatchEvent(new Event('pagesail:quick-text'))}><BookmarkPlus size={17}/>快速收藏</button>
        <button className={cn('flex min-h-11 items-center justify-center gap-2 rounded-xl px-4', isDarkMode ? 'bg-violet-400/15 text-violet-200' : 'bg-[#ede9fa] text-[#5938ab]')}
          onClick={() => {setHistoryFirst(true); setIsSearchExpanded(true);}}><History size={17}/>联想记录</button>
      </div>
      {readyImport && visibleDocuments.some(doc => doc.id === readyImport) &&
        <div className="mb-4 flex items-center gap-3 rounded-2xl bg-violet-400/10 p-4 text-sm">
          <span className="min-w-0 flex-1 truncate">导入完成 · {findDocumentById(readyImport)?.title && <MathRichText text={findDocumentById(readyImport)?.title || ''} inline compact />}</span>
          <button className="font-semibold" onClick={() => {void openDocumentById(readyImport); setReadyImport('');}}>立即阅读</button>
          <button aria-label="稍后再读" onClick={() => setReadyImport('')}><X size={16}/></button>
        </div>}
      {/* Article List */}
      {import.meta.env.VITE_PRACTICE === 'true' && (
        <button className="mb-5 rounded-xl bg-teal-800 px-5 py-3 font-semibold text-white"
          onClick={() => setPracticing(true)}>进入练习台 · Java 并发与二分查找 →</button>
      )}
      {import.meta.env.DEV && !isDocumentsLoading && activeCategory === '全部' && !isSearchExpanded && (
        <ExperienceShelf docs={documents} open={id => void openDocumentById(id)} />
      )}
      </>}
      {!classic && readyImport && visibleDocuments.some(doc=>doc.id===readyImport) &&
        <div className="fixed bottom-6 left-1/2 z-40 flex w-[min(92vw,460px)] -translate-x-1/2 items-center gap-3 rounded-2xl bg-slate-800 p-4 text-sm text-white shadow-lg">
          <span className="flex-1 truncate">导入完成 · {findDocumentById(readyImport)?.title && <MathRichText text={findDocumentById(readyImport)?.title || ''} inline compact />}</span>
          <button onClick={()=>{void openDocumentById(readyImport);setReadyImport('');}}>立即阅读</button>
          <button aria-label="稍后再读" onClick={()=>setReadyImport('')}><X size={16}/></button>
        </div>}
      <div className="library-notices">
      {latestReplaySummary && (classic || latestReplaySummary.failedCount > 0) ? (
        <div className="mb-4 mx-1">
          <StatusCard
            isDarkMode={isDarkMode}
            tone={latestReplaySummary.failedCount > 0 ? 'danger' : 'accent'}
            icon={<RotateCcw className={cn("w-4 h-4", latestReplaySummary.failedCount > 0 ? (isDarkMode ? "text-red-300" : "text-red-600") : (isDarkMode ? "text-[#D6BCFA]" : "text-[#6B46C1]"))} />}
            title="最近一次离线队列回放"
            description={formatReplaySummaryDescription(latestReplaySummary)}
            details={formatReplaySummaryDetails(latestReplaySummary)}
            actionLabel="收起"
            onAction={() => {
              clearLatestReplaySummary();
              setLatestReplaySummary(null);
            }}
          />
        </div>
      ) : null}

      {queueNoticeMessage ? (
        <div className="mb-4 mx-1">
          <StatusCard
            isDarkMode={isDarkMode}
            tone="accent"
            icon={<RotateCcw className={cn("w-4 h-4", isDarkMode ? "text-[#D6BCFA]" : "text-[#6B46C1]")} />}
            title="离线任务已入队"
            description={queueNoticeMessage}
            actionLabel="我知道了"
            onAction={() => setQueueNoticeMessage(null)}
          />
        </div>
      ) : null}

      {localRemoveNotice ? (
        <div className="mb-4 mx-1">
          <StatusCard
            isDarkMode={isDarkMode}
            tone="accent"
            icon={<EyeOff className={cn("w-4 h-4", isDarkMode ? "text-[#D6BCFA]" : "text-[#6B46C1]")} />}
            title={localRemoveNotice.remoteDeleted ? "文章已删除" : "已从本机移除"}
            description={
              localRemoveNotice.remoteDeleted
                ? `《${localRemoveNotice.title}》已从云端删除，并清理云端向量、单篇播客记录、云端音频和本机缓存。`
                : `《${localRemoveNotice.title}》已从当前设备隐藏，并清理本机正文、向量、问答历史和音频缓存；云端原文与云端播客仍保留。除点击撤销外，也可稍后在「资源管理 → 本机已移除文章」恢复，音频播放时按需重新下载。`
            }
            actionLabel={localRemoveNotice.remoteDeleted ? "我知道了" : "撤销"}
            onAction={() => {
              if (localRemoveNotice.remoteDeleted) {
                setLocalRemoveNotice(null);
                return;
              }
              void handleRestoreLocalDocument(localRemoveNotice.docId);
            }}
          />
        </div>
      ) : null}

      {pendingUploadCount > 0 ? (
        <div className="mb-4 mx-1">
          <StatusCard
            isDarkMode={isDarkMode}
            tone="accent"
            icon={<Layers className={cn("w-4 h-4", isDarkMode ? "text-[#D6BCFA]" : "text-[#6B46C1]")} />}
            title={`待同步队列：${pendingUploadCount} 条`}
            description="你在离线状态下提交的文本、链接或文件会先暂存本地，恢复网络后自动回放，并继续跟踪文件解析结果。"
          />
        </div>
      ) : null}

      {isUsingOfflineDocuments && !isDocumentsLoading && !documentsError ? (
        <div className="mb-4 mx-1">
          <StatusCard
            isDarkMode={isDarkMode}
            tone="accent"
            icon={<HardDrive className={cn("w-4 h-4", isDarkMode ? "text-amber-300" : "text-amber-600")} />}
            title="当前为离线缓存"
            description="网络不可用，正在展示本地已同步文档。恢复网络后可下拉或点击重新拉取。"
            actionLabel="重新拉取"
            onAction={() => {
              handleRefreshAndReplay();
            }}
          />
        </div>
      ) : null}

      </div>
      {isDocumentsLoading ? (
        <div
          className={cn(
            "mx-1 rounded-3xl border p-4 backdrop-blur-xl",
            isDarkMode
              ? "bg-[#1C1C1E]/85 border-white/8"
              : "bg-white/85 border-black/6"
          )}
        >
          <div className="mb-3 flex items-center gap-2">
            <Loader2
              aria-hidden="true"
              className={cn("h-4 w-4 animate-spin", isDarkMode ? "text-[#C4B5FD]" : "text-[#6B46C1]")}
            />
            <span className={cn("text-sm", isDarkMode ? "text-gray-300" : "text-gray-600")}>
              正在加载文档...
            </span>
          </div>
          <div className="space-y-3 animate-pulse motion-reduce:animate-none" role="status" aria-label="文档加载占位">
            <div className={cn("h-4 w-[58%] rounded-full", isDarkMode ? "bg-white/10" : "bg-black/8")} />
            <div className="space-y-2">
              <div className={cn("h-3 w-full rounded-full", isDarkMode ? "bg-white/8" : "bg-black/6")} />
              <div className={cn("h-3 w-[92%] rounded-full", isDarkMode ? "bg-white/8" : "bg-black/6")} />
              <div className={cn("h-3 w-[76%] rounded-full", isDarkMode ? "bg-white/8" : "bg-black/6")} />
            </div>
          </div>
        </div>
      ) : documentsError ? (
        <div className="mx-1">
          <StatusCard
            isDarkMode={isDarkMode}
            tone="danger"
            icon={
              <motion.div
                animate={{ opacity: [0.7, 1, 0.7] }}
                transition={{ duration: 1.5, repeat: Infinity, ease: 'easeInOut' }}
              >
                <AlertCircle className={cn("w-4 h-4", isDarkMode ? "text-red-300" : "text-red-600")} />
              </motion.div>
            }
            title="文档拉取失败"
            description={explainDocumentsError(documentsError)}
            actionLabel="重新拉取文档"
            onAction={() => {
              handleRefreshAndReplay();
            }}
          />
        </div>
      ) : !classic ? null : filteredDocuments.length === 0 ? (
        <div className="mx-1">
          <StatusCard
            isDarkMode={isDarkMode}
            tone="accent"
            icon={<Inbox className={cn("w-4 h-4", isDarkMode ? "text-[#D6BCFA]" : "text-[#6B46C1]")} />}
            title="暂无文档"
            description="当前还没有可展示内容，你可以先写入一条测试文档，或点击下方按钮重新拉取。"
            actionLabel="重新拉取"
            onAction={() => {
              handleRefreshAndReplay();
            }}
          />
        </div>
      ) : (
        <div className="library-grid space-y-3">
          <h2 className={cn("library-title", isDarkMode ? "text-gray-100" : "text-gray-900")}>{activeCategory === '全部' ? '全部文档' : activeCategory} · {filteredDocuments.length} 篇</h2>
          {continueReadingDoc && continueReadingEntry && (
            <motion.button
              whileTap={{ scale: 0.97 }}
              onClick={handleContinueReading}
              className={cn(
                'flex w-full items-center gap-3 rounded-[22px] border p-4 text-left shadow-[0_10px_28px_rgba(15,23,42,0.05)] transition-colors duration-700',
                isDarkMode
                  ? 'border-[#D6BCFA]/15 bg-[#2D1B4E]/30 hover:bg-[#2D1B4E]/45'
                  : 'border-[#E9D5FF] bg-[#F8F4FF]/90 hover:bg-[#F4EDFF]',
              )}
            >
              <div
                className={cn(
                  'flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl',
                  isDarkMode ? 'bg-[#6B46C1]/25 text-[#D6BCFA]' : 'bg-[#EDE4FF] text-[#6B46C1]',
                )}
              >
                <Play className="h-4 w-4 fill-current" />
              </div>
              <div className="min-w-0 flex-1">
                <div className={cn('text-[10px] font-semibold uppercase tracking-[0.24em]', isDarkMode ? 'text-[#D6BCFA]' : 'text-[#6B46C1]')}>
                  继续阅读
                </div>
                <p className={cn('mt-0.5 truncate text-[14px] font-semibold', isDarkMode ? 'text-gray-100' : 'text-gray-900')}>
                  <MathRichText text={formatReadableDocumentTitle(continueReadingDoc.title, continueReadingDoc.source_url)} inline compact />
                </p>
                <p className={cn('mt-0.5 text-[11px]', isDarkMode ? 'text-gray-400' : 'text-gray-500')}>
                  {continueReadingEntry.totalParagraphs > 0
                    ? `读到第 ${Math.min(continueReadingEntry.paragraphIndex + 1, continueReadingEntry.totalParagraphs)} / ${continueReadingEntry.totalParagraphs} 段 · `
                    : ''}
                  本机累计阅读 {formatReadSeconds(continueReadingEntry.readSeconds)}
                </p>
              </div>
            </motion.button>
          )}
          {displayedArticles.map((article) => (
            <ArticleCard
              key={article.id}
              article={article}
              isDarkMode={isDarkMode}
              onManage={(anchor) => {
                setManageAnchor(anchor);
                const target = documents.find((item) => item.id === article.id) || null;
                setManagedDocument(target);
              }}
              onClick={() => {
                void openDocumentById(article.id);
              }}
            />
          ))}
          {displayedArticles.length < filteredDocuments.length ? (
            <button
              type="button"
              onClick={() =>
                setVisibleArticleLimit((current) =>
                  nextHomeArticleLimit(current, filteredDocuments.length, HOME_ARTICLE_PAGE_SIZE),
                )
              }
              className={cn(
                'w-full rounded-2xl border px-4 py-3 text-sm font-medium transition-colors',
                isDarkMode
                  ? 'border-white/10 bg-white/[0.04] text-gray-300 hover:bg-white/[0.08]'
                  : 'border-black/8 bg-white text-gray-600 hover:bg-gray-50',
              )}
            >
              加载更多（已显示 {displayedArticles.length} / {filteredDocuments.length}）
            </button>
          ) : null}
        </div>
      )}

      <AnimatePresence>
        {showScrollTop && !activeFabPanel && !isDrawerOpen ? (
          <motion.button
            initial={{ opacity: 0, scale: 0.85 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 0.85 }}
            type="button"
            aria-label="返回顶部"
            onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })}
            className={cn(
              'fixed bottom-8 left-6 z-40 flex h-11 w-11 items-center justify-center rounded-full border shadow-lg backdrop-blur-xl',
              isDarkMode ? 'border-white/10 bg-[#1C1C1E]/90 text-gray-200' : 'border-black/8 bg-white/90 text-gray-700',
            )}
          >
            <ArrowUp className="h-5 w-5" />
          </motion.button>
        ) : null}
      </AnimatePresence>

      {classic && <HomeCreateMenu isDarkMode={isDarkMode} onSelect={(panel) => {
        if (panel === 'voice') openVoicePanel();
        else setFabPanel(panel);
      }} />}

      {/* Shared Backdrop for Panels */}
      <AnimatePresence>
        {activeFabPanel && (
          <motion.div 
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.15 }}
            onClick={() => {
              if (activeFabPanel !== 'voice') setFabPanel(null);
            }}
            className={`fixed inset-0 z-[60] ${isDarkMode ? 'bg-black/40' : 'bg-black/20'}`}
          />
        )}
      </AnimatePresence>

      {/* 1. Text Panel */}
      <AnimatePresence>
        {activeFabPanel === 'text' && (
          <motion.div 
            {...sheetMotion(matchMedia('(min-width: 700px) and (min-height: 480px), (min-width: 1000px) and (orientation: landscape)').matches)}
            className={`tablet-note fixed bottom-0 left-0 right-0 z-[70] max-w-[480px] mx-auto h-[45vh] rounded-t-[32px] flex flex-col shadow-[0_-10px_40px_rgba(0,0,0,0.1)] transition-colors duration-700 ${isDarkMode ? 'bg-[#1C1C1E]' : 'bg-[#F9F8F6]'}`}
          >
            <div className="flex justify-center pt-3 pb-1">
              <div className={`w-10 h-1 rounded-full ${isDarkMode ? 'bg-gray-700' : 'bg-gray-300'}`} />
            </div>
            <header className="flex justify-between items-center px-6 py-2">
              <button onClick={() => setFabPanel(null)} className={`text-[15px] font-medium transition-colors ${isDarkMode ? 'text-gray-400 hover:text-gray-200' : 'text-gray-500 hover:text-gray-800'}`}>取消</button>
              <button
                onClick={handleSaveText}
                disabled={isSavingText}
                className="font-medium text-[15px] transition-opacity hover:opacity-80 disabled:opacity-50 text-[#6B46C1] dark:text-[#D6BCFA]"
              >
                {isSavingText ? '保存中...' : '保存至大脑'}
              </button>
            </header>
            {explorationOption}
            {textErrorMessage ? (
              <div className="px-6">
                <p className={`text-[12px] ${isDarkMode ? 'text-red-300' : 'text-red-600'}`}>{textErrorMessage}</p>
              </div>
            ) : null}
            <textarea 
              autoFocus
              placeholder="记录稍纵即逝的灵感..."
              value={textDraft}
              onChange={(event) => {
                setTextDraft(event.target.value);
                if (textErrorMessage) {
                  setTextErrorMessage(null);
                }
              }}
              className={`flex-1 w-full bg-transparent resize-none outline-none px-6 pt-4 text-[17px] font-serif leading-relaxed transition-colors duration-700 ${isDarkMode ? 'text-gray-100 placeholder:text-gray-600' : 'text-gray-800 placeholder:text-gray-400'}`}
            />
          </motion.div>
        )}
      </AnimatePresence>

      {/* 2. Link Panel */}
      <AnimatePresence>
        {activeFabPanel === 'link' && (
          <motion.div 
            initial={{ opacity: 0, scale: 0.95, y: 20 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.95, y: 20 }}
            className={`fixed top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 z-[70] w-[90%] max-w-[400px] rounded-[28px] p-6 shadow-[0_20px_40px_rgba(0,0,0,0.15)] transition-colors duration-700 ${isDarkMode ? 'bg-[#1C1C1E] border border-gray-800' : 'bg-white border border-gray-100'}`}
          >
            <h3 className={`text-lg font-medium mb-5 text-center ${isDarkMode ? 'text-gray-100' : 'text-gray-900'}`}>抓取网页内容</h3>
            <div className={`relative flex items-center rounded-2xl p-1 mb-6 shadow-inner transition-colors duration-700 ${isDarkMode ? 'bg-[#151518]' : 'bg-gray-50'}`}>
              <input 
                autoFocus
                type="text"
                inputMode="url"
                value={linkUrl}
                onChange={(event) => {
                  setLinkUrl(event.target.value);
                  if (linkErrorMessage) {
                    setLinkErrorMessage(null);
                  }
                }}
                placeholder="粘贴网址或输入 www.example.com"
                className={`flex-1 bg-transparent outline-none px-4 py-3 text-base sm:text-sm ${isDarkMode ? 'text-gray-200 placeholder:text-gray-600' : 'text-gray-800 placeholder:text-gray-400'}`}
              />
              <button
                onClick={handlePasteLink}
                className={`p-2.5 rounded-xl mr-1 transition-colors ${isDarkMode ? 'bg-gray-800 text-gray-300 hover:bg-gray-700' : 'bg-white text-gray-600 hover:bg-gray-100 shadow-sm'}`}
              >
                <Clipboard className="w-4 h-4" />
              </button>
            </div>
            {explorationOption}
            {sharedUrl(linkUrl) && !textDraft && (
              <button type="button" disabled={isExtractingLink} className="mb-3 w-full text-sm text-violet-600"
                onClick={() => { setTextDraft(linkUrl); setLinkUrl(''); setFabPanel('text'); }}>
                只收藏分享文字与链接，不抓取正文
              </button>
            )}
            {linkErrorMessage ? (
              <div className="mb-4">
                <p className={`text-[12px] ${isDarkMode ? 'text-red-300' : 'text-red-600'}`}>{linkErrorMessage}</p>
              </div>
            ) : null}
            
            <div className="relative">
              <button 
                onClick={handleImportLink}
                disabled={isExtractingLink}
                className={`w-full py-3.5 rounded-2xl font-medium text-[15px] transition-all relative overflow-hidden bg-[#2C2C2E] text-white shadow-[0_12px_24px_rgba(0,0,0,0.15)] dark:bg-[#E5E5EA] dark:text-[#1C1C1E] dark:shadow-[0_12px_24px_rgba(255,255,255,0.1)] disabled:opacity-70`}
              >
                <span className={isExtractingLink ? 'opacity-0' : 'opacity-100'}>提取并净化内容</span>
                {isExtractingLink && (
                  <div className="absolute inset-0 flex items-center justify-center">
                    <motion.div 
                      animate={{ x: ['-100%', '100%'] }}
                      transition={{ duration: 1.5, repeat: Infinity, ease: "linear" }}
                      className="w-1/2 h-full bg-gradient-to-r from-transparent via-white/40 to-transparent skew-x-12"
                    />
                    <span className="absolute text-white font-medium text-[15px]">解析中...</span>
                  </div>
                )}
              </button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* 3. File Panel */}
      <AnimatePresence>
        {activeFabPanel === 'file' && (
          <motion.div 
            {...sheetMotion(matchMedia('(min-width: 700px) and (min-height: 480px), (min-width: 1000px) and (orientation: landscape)').matches)}
            className={`tablet-import fixed bottom-0 left-0 right-0 z-[70] max-w-[480px] mx-auto h-[45vh] rounded-t-[32px] flex flex-col p-6 shadow-[0_-10px_40px_rgba(0,0,0,0.1)] transition-colors duration-700 ${isDarkMode ? 'bg-[#1C1C1E]' : 'bg-white'}`}
          >
            <div className="flex justify-between items-center mb-6">
              <h3 className={`text-lg font-medium ${isDarkMode ? 'text-gray-100' : 'text-gray-900'}`}>导入本地文档</h3>
              <button onClick={() => setFabPanel(null)} className={`p-2 rounded-full transition-colors ${isDarkMode ? 'hover:bg-gray-800' : 'hover:bg-gray-100'}`}>
                <X className={`w-5 h-5 ${isDarkMode ? 'text-gray-400' : 'text-gray-500'}`} />
              </button>
            </div>

            {!selectedFile ? (
              <div 
                onClick={handleChooseFile}
                className={`flex-1 rounded-3xl border-2 border-dashed flex flex-col items-center justify-center cursor-pointer transition-colors duration-700 ${isDarkMode ? 'border-gray-700 bg-[#151518] hover:bg-gray-800/50' : 'border-gray-200 bg-gray-50 hover:bg-gray-100/50'}`}
              >
                <div className={`w-14 h-14 rounded-full flex items-center justify-center mb-4 ${isDarkMode ? 'bg-gray-800' : 'bg-white shadow-sm'}`}>
                  <UploadCloud className={`w-6 h-6 ${isDarkMode ? 'text-gray-400' : 'text-[#6B46C1]'}`} />
                </div>
                <p className={`text-[14px] font-medium mb-1 ${isDarkMode ? 'text-gray-300' : 'text-gray-700'}`}>点击选择文件</p>
                <p className={`text-[12px] ${isDarkMode ? 'text-gray-500' : 'text-gray-400'}`}>支持 PDF、Markdown、Word 等格式</p>
              </div>
            ) : (
              <motion.div 
                initial={{ opacity: 0, scale: 0.95 }}
                animate={{ opacity: 1, scale: 1 }}
                className={`flex-1 rounded-3xl border flex flex-col items-center justify-center p-6 transition-colors duration-700 ${isDarkMode ? 'border-gray-700 bg-[#151518]' : 'border-gray-100 bg-gray-50'}`}
              >
                <div className="w-16 h-16 rounded-2xl bg-gray-100 text-gray-900 dark:bg-gray-800 dark:text-gray-100 flex items-center justify-center mb-4">
                  <FileIcon className="w-8 h-8" />
                </div>
                <h4 className={`text-[16px] font-medium mb-1 ${isDarkMode ? 'text-gray-200' : 'text-gray-800'}`}>{selectedFile.name}</h4>
                <p className={`text-[13px] mb-4 ${isDarkMode ? 'text-gray-500' : 'text-gray-400'}`}>{selectedFile.sizeLabel}</p>
                <div className={cn(
                  "mb-6 inline-flex items-center gap-2 rounded-full px-3 py-1.5 text-[11px] tracking-[0.18em] uppercase",
                  selectedFile.status === 'failed'
                    ? (isDarkMode ? 'bg-red-900/25 text-red-200' : 'bg-red-100 text-red-700')
                    : selectedFile.status === 'ready'
                      ? (isDarkMode ? 'bg-emerald-900/25 text-emerald-200' : 'bg-emerald-100 text-emerald-700')
                      : selectedFile.status === 'queued'
                        ? (isDarkMode ? 'bg-amber-900/25 text-amber-200' : 'bg-amber-100 text-amber-700')
                      : (isDarkMode ? 'bg-[#2D1B4E]/30 text-[#D6BCFA]' : 'bg-[#F4F0FF] text-[#6B46C1]'),
                )}>
                  {selectedFile.status === 'uploading' && '上传中'}
                  {selectedFile.status === 'queued' && '待同步'}
                  {selectedFile.status === 'processing' && '解析中'}
                  {selectedFile.status === 'ready' && '解析完成'}
                  {selectedFile.status === 'failed' && '解析失败'}
                  {selectedFile.status === 'status_unavailable' && '任务状态未知'}
                </div>

                {selectedFile.status !== 'ready' && selectedFile.errorMessage ? (
                  <div className="w-full mb-5">
                    <StatusCard
                      isDarkMode={isDarkMode}
                      tone="danger"
                      icon={<AlertCircle className={cn("w-4 h-4", isDarkMode ? "text-red-300" : "text-red-600")} />}
                      title={selectedFile.status === 'status_unavailable' ? '任务状态查询暂停' : '文件解析失败'}
                      description={selectedFile.errorMessage}
                      actionLabel={selectedFile.status === 'status_unavailable' ? '重新查询' : '重新选择文件'}
                      onAction={() => setSelectedFile(current => current?.status === 'status_unavailable'
                        ? { ...current, status: 'processing', errorMessage: null }
                        : null)}
                    />
                  </div>
                ) : selectedFile.status === 'ready' && selectedFile.errorMessage ? (
                  <div className="w-full mb-5">
                    <StatusCard
                      isDarkMode={isDarkMode}
                      tone="accent"
                      icon={<AlertCircle className="w-4 h-4" />}
                      title="文档解析完成，正文暂未同步"
                      description={selectedFile.errorMessage}
                      actionLabel="重试打开"
                      onAction={handleOpenSelectedFileDocument}
                    />
                  </div>
                ) : selectedFile.status === 'ready' && selectedFile.errorMessage ? (
                  <div className="w-full mb-5">
                    <StatusCard
                      isDarkMode={isDarkMode}
                      tone="accent"
                      icon={<AlertCircle className="w-4 h-4" />}
                      title="文档解析完成，正文暂未同步"
                      description={selectedFile.errorMessage}
                      actionLabel="重试打开"
                      onAction={handleOpenSelectedFileDocument}
                    />
                  </div>
                ) : selectedFile.ragWarningMessage ? (
                  <div className="w-full mb-5">
                    <StatusCard
                      isDarkMode={isDarkMode}
                      tone="accent"
                      icon={<AlertCircle className={cn("w-4 h-4", isDarkMode ? "text-amber-200" : "text-amber-600")} />}
                      title="文档可读，暂未加入知识库"
                      description={selectedFile.ragWarningMessage}
                      details={[
                        '可以先进入阅读器查看正文。',
                        'RAG 联想和 AI 问答暂时不会召回这篇文档。',
                      ]}
                      actionLabel="进入阅读器"
                      onAction={handleOpenSelectedFileDocument}
                    />
                  </div>
                ) : selectedFile.status === 'ready' ? (
                  <button onClick={handleOpenSelectedFileDocument} className="w-full py-3.5 rounded-2xl bg-[#2C2C2E] text-white dark:bg-[#E5E5EA] dark:text-[#1C1C1E]">
                    进入阅读器
                  </button>
                ) : (
                  <button
                    disabled
                    className={`w-full py-3.5 rounded-2xl font-medium text-[15px] transition-all flex items-center justify-center gap-2 bg-[#2C2C2E] text-white shadow-[0_12px_24px_rgba(0,0,0,0.15)] dark:bg-[#E5E5EA] dark:text-[#1C1C1E] dark:shadow-[0_12px_24px_rgba(255,255,255,0.1)] opacity-85`}
                  >
                    {selectedFile.status === 'uploading' || selectedFile.status === 'processing' ? (
                      <>
                        <Sparkles className="w-4 h-4 animate-pulse" />
                        解析中...
                      </>
                    ) : selectedFile.status === 'queued' ? (
                      <>
                        <Inbox className="w-4 h-4" />
                        已加入待同步队列
                      </>
                    ) : (
                      <>
                        <Check className="w-4 h-4" />
                        已完成，正在进入阅读器
                      </>
                    )}
                  </button>
                )}
              </motion.div>
            )}
          </motion.div>
        )}
      </AnimatePresence>

      {/* 4. Voice Panel */}
      <AnimatePresence>
        {activeFabPanel === 'voice' && (
          <motion.div 
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="voice-screen fixed inset-0 z-[70] flex flex-col items-center justify-between py-20 backdrop-blur-xl bg-black/60"
          >
            {/* Close button */}
            <button 
              onClick={closeVoicePanel}
              className="absolute top-8 right-6 p-2 rounded-full bg-white/10 hover:bg-white/20 transition-colors text-white"
            >
              <X className="w-6 h-6" />
            </button>

            {/* Countdown */}
            <div className="text-white/80 font-mono text-2xl tracking-widest font-light">
              {formatVoiceRecordingTime(recordingTime)}
            </div>

            {/* Dynamic Ripple / Orb */}
            <div ref={voiceOrbRef} className="voice-orb relative flex items-center justify-center w-64 h-64">
              <span aria-hidden="true" className="voice-wave" />
              <span aria-hidden="true" className="voice-wave voice-wave-inner" />
              <div className="relative w-24 h-24 rounded-full bg-white/10 backdrop-blur-xl border border-white/20 shadow-[0_0_30px_rgba(255,255,255,0.05)] flex items-center justify-center">
                <Mic className="w-8 h-8 text-white" />
              </div>
            </div>

            {/* Bottom Controls */}
            <div className="flex items-center gap-12">
              <button
                onClick={resetVoiceDraft}
                className="p-4 rounded-full bg-white/10 hover:bg-white/20 transition-colors text-white"
              >
                <RotateCcw className="w-6 h-6" />
              </button>
              
              <button
                onClick={() => setIsVoiceRecording((prev) => !prev)}
                className="w-20 h-20 rounded-full bg-[#E5E5EA] text-[#1C1C1E] shadow-[0_0_30px_rgba(255,255,255,0.15)] hover:scale-105 transition-transform flex items-center justify-center"
              >
                {isVoiceRecording ? (
                  <div className="w-6 h-6 rounded-sm bg-[#1C1C1E]" />
                ) : (
                  <Play className="w-7 h-7 fill-current" />
                )}
              </button>
              
              <button
                onClick={() => {
                  setIsVoiceRecording(false);
                }}
                className="p-4 rounded-full bg-white/10 hover:bg-white/20 transition-colors text-white"
              >
                <Keyboard className="w-6 h-6" />
              </button>
            </div>

            <div className="w-[90%] max-w-[460px] rounded-3xl border border-white/15 bg-white/10 backdrop-blur-xl p-4">
              {recordedVoiceByteSize > 0 ? (
                <div className="mb-3 rounded-2xl border border-emerald-200/20 bg-emerald-100/10 px-3 py-2 text-xs text-emerald-50">
                  已录制 {formatVoiceRecordingTime(getCurrentRecordedSeconds())}，约 {formatFileSize(recordedVoiceByteSize)}。联网后可直接上传为语音速记。
                </div>
              ) : null}
              <textarea
                value={voiceDraft}
                onChange={(event) => {
                  setVoiceDraft(event.target.value);
                  if (voiceErrorMessage) {
                    setVoiceErrorMessage(null);
                  }
                }}
                placeholder={recordedVoiceByteSize > 0 ? '可选补充一句备注，便于后续识别这段录音...' : '输入语音转写内容（MVP 兜底模式）...'}
                className="w-full h-24 resize-none bg-transparent outline-none text-base sm:text-sm leading-6 text-white placeholder:text-white/60"
              />
              {voiceErrorMessage ? (
                <p className="mt-2 text-xs text-red-200">{voiceErrorMessage}</p>
              ) : null}
              <button
                onClick={handleSaveVoiceDraft}
                disabled={isSavingVoice}
                className="mt-3 w-full py-3 rounded-2xl font-medium text-sm bg-[#E5E5EA] text-[#1C1C1E] disabled:opacity-60"
              >
                {isSavingVoice ? '保存中...' : recordedVoiceByteSize > 0 ? '上传录音并保存' : '保存为语音速记'}
              </button>
            </div>
            
            <div className="absolute bottom-10 text-white/60 text-[13px] tracking-widest uppercase">
              {isVoiceRecording ? '正在聆听...' : '已暂停，可继续录制或直接保存'}
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Article Management Sheet */}
      <AnimatePresence>
        {managedDocument && (
          <>
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => setManagedDocument(null)}
              className="fixed inset-0 z-[72] bg-black/28 backdrop-blur-[3px]"
            />
            <motion.div
              initial={{ opacity: 0, y: 28, scale: 0.98 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 28, scale: 0.98 }}
              transition={{ type: 'spring', damping: 28, stiffness: 260 }}
              style={manageAnchor ? { '--anchor-x': `${manageAnchor.right}px`, '--anchor-y': `${manageAnchor.bottom}px` } as CSSProperties : undefined}
              className={cn(
                "article-manager fixed inset-x-4 bottom-5 z-[82] mx-auto max-h-[calc(100vh-40px)] max-w-[520px] overflow-y-auto rounded-[30px] border p-5 shadow-[0_24px_80px_rgba(0,0,0,0.28)] backdrop-blur-2xl hide-scrollbar",
                isDarkMode ? "border-white/10 bg-[#1C1C1E]/92" : "border-white/70 bg-white/94"
              )}
            >
              <div className="flex items-start justify-between gap-4">
                <div className="min-w-0">
                  <div className={cn("text-[11px] uppercase tracking-[0.28em]", isDarkMode ? "text-gray-500" : "text-gray-400")}>
                    资料管理
                  </div>
                  <h3 className={cn("mt-2 line-clamp-2 text-lg font-semibold leading-7", isDarkMode ? "text-gray-100" : "text-gray-900")}>
                <MathRichText text={formatReadableDocumentTitle(managedDocument.title, managedDocument.source_url)} inline compact />
                  </h3>
                  <p className={cn("mt-2 text-sm leading-6", isDarkMode ? "text-gray-400" : "text-gray-600")}>
                    从本机移除后仍可恢复，删除云端资料会影响所有设备。
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setManagedDocument(null)}
                  className={cn("rounded-full p-2 transition-colors", isDarkMode ? "hover:bg-white/10" : "hover:bg-black/5")}
                  aria-label="关闭文章管理"
                >
                  <X className={cn("h-5 w-5", isDarkMode ? "text-gray-400" : "text-gray-500")} />
                </button>
              </div>

              <div className={cn("mt-4 rounded-2xl border px-4 py-3 text-sm leading-6", isDarkMode ? "border-white/8 bg-white/[0.03] text-gray-400" : "border-black/5 bg-[#FAFAFC] text-gray-600")}>
                仅清理本机资源会移除本机正文、向量、临时问答历史和本地音频缓存；云端文章与云端播客仍保留，可在「资源管理 → 本机已移除文章」恢复。删除云端文章会永久删除云端原文、向量、单篇播客记录和云端音频，本机缓存也会一起清理。
              </div>

              <div className={cn("mt-4 rounded-2xl border px-4 py-3", isDarkMode ? "border-white/8 bg-white/[0.03]" : "border-black/5 bg-[#FAFAFC]")}>
                <div className={cn("text-sm font-medium", isDarkMode ? "text-gray-200" : "text-gray-700")}>
                  修改标题
                </div>
                <p className={cn("mt-1 text-xs leading-5", isDarkMode ? "text-gray-500" : "text-gray-500")}>
                  只改标题不改正文；保存后云端文档与本地向量显示会一并追平。
                </p>
                <div className="mt-2 flex items-center gap-2">
                  <input
                    type="text"
                    value={renameDraftTitle}
                    onChange={(event) => setRenameDraftTitle(event.target.value)}
                    maxLength={200}
                    placeholder="输入新标题"
                    className={cn(
                      "min-w-0 flex-1 rounded-xl border px-3 py-2 text-base sm:text-sm outline-none transition-colors",
                      isDarkMode
                        ? "border-white/10 bg-white/[0.04] text-gray-100 placeholder:text-gray-600 focus:border-[#6B46C1]/60"
                        : "border-black/8 bg-white text-gray-900 placeholder:text-gray-400 focus:border-[#6B46C1]/50"
                    )}
                  />
                  <button
                    type="button"
                    onClick={() => void handleRenameManagedDocument()}
                    disabled={isRenamingTitle}
                    className={cn(
                      "flex-shrink-0 rounded-xl px-4 py-2 text-sm font-medium text-white transition-colors disabled:cursor-not-allowed disabled:opacity-60",
                      "bg-[#6B46C1] hover:bg-[#5B3AAE]"
                    )}
                  >
                    {isRenamingTitle ? '保存中…' : '保存'}
                  </button>
                </div>
                {renameTitleMessage ? (
                  <p className={cn("mt-2 text-xs leading-5", isDarkMode ? "text-gray-400" : "text-gray-500")}>
                    {renameTitleMessage}
                  </p>
                ) : null}
              </div>

              <div className="mt-4 grid gap-3">
                <button
                  type="button"
                  onClick={() => void handleLocalRemoveDocument(managedDocument)}
                  disabled={isDocumentActionLoading}
                  className={cn(
                    "flex items-center justify-center gap-2 rounded-2xl px-4 py-3 text-sm font-semibold transition-colors",
                    isDarkMode ? "bg-[#2D1B4E]/42 text-[#EADFFF] hover:bg-[#2D1B4E]/58" : "bg-[#F4EEFF] text-[#6B46C1] hover:bg-[#EBDDFF]",
                    isDocumentActionLoading && "cursor-not-allowed opacity-60"
                  )}
                >
                  <EyeOff className="h-4 w-4" />
                  {isDocumentActionLoading ? '处理中...' : '仅清理本机资源'}
                </button>
                <button
                  type="button"
                  onClick={() => void handleRemoteDeleteDocument(managedDocument)}
                  disabled={isDocumentActionLoading}
                  className={cn(
                    "flex items-center justify-center gap-2 rounded-2xl px-4 py-3 text-sm font-semibold transition-colors",
                    isDarkMode ? "bg-red-500/12 text-red-200 hover:bg-red-500/18" : "bg-[#FFF1F1] text-[#B42318] hover:bg-[#FFE4E1]",
                    isDocumentActionLoading && "cursor-not-allowed opacity-60"
                  )}
                >
                  <AlertCircle className="h-4 w-4" />
                  删除云端文章
                </button>
                {documentActionMessage ? (
                  <p className={cn("px-1 text-xs leading-5", isDarkMode ? "text-red-200/85" : "text-[#B42318]")}>
                    {documentActionMessage}
                  </p>
                ) : null}
                <button
                  type="button"
                  onClick={() => setManagedDocument(null)}
                  className={cn(
                    "rounded-2xl border px-4 py-3 text-sm font-medium transition-colors",
                    isDarkMode ? "border-white/10 text-gray-300 hover:bg-white/6" : "border-black/8 text-gray-600 hover:bg-black/[0.03]"
                  )}
                >
                  取消
                </button>
              </div>
            </motion.div>
          </>
        )}
      </AnimatePresence>

      {/* Global Sidebar Drawer */}
      <AnimatePresence>
        {isDrawerOpen && (
          <>
            <motion.div 
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => setDrawerOpen(false)}
              className="phone-drawer fixed inset-0 bg-black/20 z-[70] backdrop-blur-[2px]"
            />
            <motion.div 
              initial={{ x: '-100%', opacity: 0 }}
              animate={{ x: 0, opacity: 1 }}
              exit={{ x: '-100%', opacity: 0 }}
              transition={{ type: 'spring', damping: 25, stiffness: 200 }}
              className={cn(
                "phone-drawer fixed top-0 bottom-0 left-0 w-[260px] z-[80] flex flex-col font-sans transition-colors duration-700 m-4 h-[calc(100vh-32px)] rounded-[32px]",
                isDarkMode 
                  ? "bg-[#1C1C1E]/70 backdrop-blur-3xl border border-white/10 shadow-[20px_0_40px_rgba(0,0,0,0.4)]" 
                  : "bg-white/70 backdrop-blur-3xl border border-white/50 shadow-[20px_0_40px_rgba(0,0,0,0.06)]"
              )}
            >
              <div className="p-5 flex flex-col h-full">
                {/* Theme Toggle */}
                <div className="flex items-center justify-between mb-12">
                  <span className={`text-sm font-medium ${isDarkMode ? 'text-gray-300' : 'text-gray-600'}`}>外观</span>
                  <div 
                    className={`relative w-16 h-8 rounded-full cursor-pointer flex items-center px-1 transition-colors duration-500 ${isDarkMode ? 'bg-gray-800' : 'bg-gray-200'}`}
                    onClick={toggleTheme}
                  >
                    <motion.div 
                      className={`absolute w-6 h-6 rounded-full flex items-center justify-center shadow-sm ${isDarkMode ? 'bg-[#2C2C2E]' : 'bg-white'}`}
                      animate={{ x: isDarkMode ? 32 : 0 }}
                      transition={{ type: "spring", stiffness: 400, damping: 25 }}
                    >
                      {isDarkMode ? (
                        <Moon className="w-3.5 h-3.5 text-gray-300" />
                      ) : (
                        <Sun className="w-3.5 h-3.5 text-gray-600" />
                      )}
                    </motion.div>
                  </div>
                </div>

                {/* Menu Items */}
                <div className="space-y-2">
                  <button onClick={() => { setDrawerOpen(false); onNavigate('tree'); }} className={`w-full flex items-center gap-4 px-4 py-3.5 rounded-2xl transition-colors ${isDarkMode ? 'hover:bg-gray-800/50 text-gray-300' : 'hover:bg-gray-200/50 text-gray-700'}`}>
                    <Sparkles className="w-5 h-5 opacity-70 text-[#6B46C1] flex-shrink-0" />
                    <span className="text-[15px] font-medium truncate">知识图谱 (Insight Tree)</span>
                  </button>
                  <button onClick={() => { setDrawerOpen(false); onNavigate('archive'); }} className={`w-full flex items-center gap-4 px-4 py-3.5 rounded-2xl transition-colors ${isDarkMode ? 'hover:bg-gray-800/50 text-gray-300' : 'hover:bg-gray-200/50 text-gray-700'}`}>
                    <Layers className="w-5 h-5 opacity-70 text-[#6B46C1] flex-shrink-0" />
                    <span className="text-[15px] font-medium truncate">思想织锦 (Mind Sync)</span>
                  </button>
                  <button onClick={() => { setDrawerOpen(false); onNavigate('resources'); }} className={`w-full flex items-center gap-4 px-4 py-3.5 rounded-2xl transition-colors ${isDarkMode ? 'hover:bg-gray-800/50 text-gray-300' : 'hover:bg-gray-200/50 text-gray-700'}`}>
                    <HardDrive className="w-5 h-5 opacity-70 text-[#6B46C1] flex-shrink-0" />
                    <span className="text-[15px] font-medium truncate">资源管理</span>
                  </button>
                  <button onClick={() => { setDrawerOpen(false); onNavigate('settings'); }} className={`w-full flex items-center gap-4 px-4 py-3.5 rounded-2xl transition-colors ${isDarkMode ? 'hover:bg-gray-800/50 text-gray-300' : 'hover:bg-gray-200/50 text-gray-700'}`}>
                    <SlidersHorizontal className="w-5 h-5 opacity-70 text-[#6B46C1] flex-shrink-0" />
                    <span className="text-[15px] font-medium truncate">偏好设置</span>
                  </button>
                  <button onClick={() => { setDrawerOpen(false); setIsAboutOpen(true); }} className={`w-full flex items-center gap-4 px-4 py-3.5 rounded-2xl transition-colors ${isDarkMode ? 'hover:bg-gray-800/50 text-gray-300' : 'hover:bg-gray-200/50 text-gray-700'}`}>
                    <Info className="w-5 h-5 opacity-70 flex-shrink-0" />
                    <span className="text-[15px] font-medium truncate">关于页航</span>
                  </button>
                </div>
              </div>
            </motion.div>
          </>
        )}
      </AnimatePresence>
      {pendingDuplicateCheck ? (
        <DuplicateDocumentDialog
          fileName={pendingDuplicateCheck.file.name}
          duplicates={pendingDuplicateCheck.duplicates}
          isDarkMode={isDarkMode}
          onOpenExisting={(docId) => {
            setPendingDuplicateCheck(null);
            void openDocumentById(docId);
          }}
          onSaveCopy={() => {
            const file = pendingDuplicateCheck.file;
            setPendingDuplicateCheck(null);
            void performDocumentUpload(file);
          }}
          onCancel={() => setPendingDuplicateCheck(null)}
        />
      ) : null}
    </div>
  );
}
