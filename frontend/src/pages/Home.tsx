import { useShallow } from 'zustand/react/shallow';
import { HomeLibraryView } from '../components/home/HomeLibraryView';
import { HomeCaptureModal, type HomeSelectedFileState } from '../components/home/HomeCaptureModal';
import { HomeArticleManageModal } from '../components/home/HomeArticleManageModal';
import { OPEN_APP_CAPTURE_EVENT, OPEN_APP_SEARCH_EVENT, type CaptureModalTab } from '../lib/appShellEvents';
import { LazyMathText } from '../components/LazyMathText';
import { ExperienceShelf } from '../components/ExperienceShelf';
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { X, Mic, HardDrive, RotateCcw, Play, Layers, AlertCircle, EyeOff, Compass } from 'lucide-react';
import { useAppStore } from '../store/useAppStore';
import type { AppView } from '../lib/navigation';
import { scheduleExploration } from '../lib/exploration';
import { sharedUrl } from '../lib/sharedUrl';
import { createDocument, fetchDocumentParseTask, importLinkDocument, uploadDocument } from '../api/documents';
import { checkDocumentDuplicate, type DocumentDuplicateCheckResponse } from '../api/documentSource';
import { DuplicateDocumentDialog } from '../components/DuplicateDocumentDialog';
import { computeFileSha256 } from '../lib/fileSha256';
import { pendingVectorSyncDocIds, queuePendingVectorSync, recordVectorSyncAttempt, recordVectorSyncTransportError } from '../offline/pendingVectorSync';
import { deriveTextDocumentTitle } from '../lib/document-category';
import { getDocumentReadBlockReason } from '../lib/documentReadiness';
import { isPassiveCloudBlocked, subscribeOutboundPolicy } from '../lib/outboundPolicy';
import {
  getUserWebUrlIdentity,
  normalizeUserWebUrlInput,
  UserWebUrlInputError,
} from '../lib/userWebUrl';
import { getReadingProgressByDocId } from '../offline/readingProgress';
import {
  clearLatestReplaySummary,
  enqueuePendingFileUpload,
  enqueuePendingLinkImport,
  enqueuePendingTextDraft,
  readLatestReplaySummary,
  type ReplaySummary,
} from '../offline/uploadQueue';
import {
  canAttemptAutoNetwork,
  clearAutoNetworkBackoff,
  enterAutoNetworkBackoff,
  explainDocumentsError,
  explainLinkImportError,
  explainUploadError,
  getTaskRagMessage,
  runUploadQueueReplay,
  shouldQueueAsOfflineTask,
  shouldQueueLinkImportAsOfflineTask,
  subscribeReadyImport,
  subscribeReplaySummary,
} from '../offline/uploadReplayRunner';
import { syncAllVectorDeltaPages } from '../offline/vectorSyncRunner';
import { readLocalEmbeddingModelState } from '../offline/localEmbeddingModelManager';
import { startLocalEmbeddingBackfill } from '../offline/localEmbeddingTasks';
import { getEvictedVectorDocIds } from '../offline/vectorRestoreCenter';
import { useHomeVoiceRecorder } from '../hooks/useHomeVoiceRecorder';
import { useHomeDocumentActions } from '../hooks/useHomeDocumentActions';
import StatusCard from '../components/StatusCard';
import type { DocumentItem } from '../types/document';
import { autoTriggerPodcastMindSync, listPodcastEpisodes } from '../api/podcasts';
import { getDefaultPodcastPreset } from '../lib/podcastPresets';
import type { PodcastEpisodeItem } from '../types/podcastStudio';
import { finishMindSyncAutoCheck, reserveMindSyncAutoCheck } from '../offline/mindSyncAutoCheck';
import { isMindSyncArchiveRead } from '../offline/mindSyncReadState';

const LibraryLookup = lazy(() =>
  import('../components/LibraryLookup').then((mod) => ({ default: mod.LibraryLookup })),
);
const Practice = lazy(() => import('../practice/Practice'));

const formatFileSize = (size: number): string => {
  if (size < 1024 * 1024) {
    return `${Math.max(1, Math.round(size / 1024))} KB`;
  }
  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
};

const findExistingLinkDocument = (sourceUrl: string): DocumentItem | null => {
  const target = getUserWebUrlIdentity(sourceUrl);
  if (!target) return null;
  return useAppStore.getState().documents.find((item) => getUserWebUrlIdentity(item.source_url) === target) ?? null;
};

const formatReplaySummaryDescription = (summary: ReplaySummary): string => {
  if (summary.processingCount > 0) {
    return `本轮已同步 ${summary.successCount} 条，失败 ${summary.failedCount} 条，另有 ${summary.processingCount} 条文件正在解析。`;
  }
  return `本轮已同步 ${summary.successCount} 条，失败 ${summary.failedCount} 条。`;
};

const formatReplaySummaryDetails = (summary: ReplaySummary): string[] =>
  summary.items.map((item) => `${item.label}：${item.message}`);

export default function Home({
  active,
  onNavigate,
}: {
  active?: boolean;
  onNavigate: (view: AppView) => void;
  isAboutOpen: boolean;
  setIsAboutOpen: (open: boolean) => void;
}) {
  const [outboundPolicyRevision, setOutboundPolicyRevision] = useState(0);
  useEffect(() => subscribeOutboundPolicy(() => setOutboundPolicyRevision((value) => value + 1)), []);

  const [historyFirst, setHistoryFirst] = useState(false);
  const [searchFolderId, setSearchFolderId] = useState<string | undefined>(undefined);
  const [readyImport, setReadyImport] = useState('');
  const [isSearchExpanded, setIsSearchExpanded] = useState(false);
  const [isExtractingLink, setIsExtractingLink] = useState(false);
  const [autoExplore, setAutoExplore] = useState(false);
  const [importPurpose, setImportPurpose] = useState<'study' | 'record'>('study');
  const [linkUrl, setLinkUrl] = useState('');
  const [linkErrorMessage, setLinkErrorMessage] = useState<string | null>(null);
  const [textDraft, setTextDraft] = useState('');
  const [textErrorMessage, setTextErrorMessage] = useState<string | null>(null);
  const [isSavingText, setIsSavingText] = useState(false);
  const [selectedFile, setSelectedFile] = useState<HomeSelectedFileState | null>(null);
  const [pendingDuplicateCheck, setPendingDuplicateCheck] = useState<{
    file: File;
    duplicates: DocumentDuplicateCheckResponse;
  } | null>(null);
  const [queueNoticeMessage, setQueueNoticeMessage] = useState<string | null>(null);
  const [latestReplaySummary, setLatestReplaySummary] = useState<ReplaySummary | null>(null);
  const [latestUnreadMindSync, setLatestUnreadMindSync] = useState<PodcastEpisodeItem | null>(null);
  const [practicing, setPracticing] = useState(import.meta.env.VITE_PRACTICE === 'true');

  const vectorSyncInFlightRef = useRef<Set<string>>(new Set());
  const openDocSeqRef = useRef(0);

  const {
    theme,
    aesthetic,
    activeCategory,
    setCategory,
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
    aesthetic: state.aesthetic,
    activeCategory: state.activeCategory,
    setCategory: state.setCategory,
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
    hydrateDocumentsFromCache: state.hydrateDocumentsFromCache,
    fetchDocuments: state.fetchDocuments,
    findDocumentById: state.findDocumentById,
    ensureDocumentDetail: state.ensureDocumentDetail,
    setCurrentReadingDocument: state.setCurrentReadingDocument,
    clearReaderQaHistory: state.clearReaderQaHistory,
    clearAudio: state.clearAudio,
    setPendingWormholeTarget: state.setPendingWormholeTarget,
  })));

  const isDarkMode = theme === 'dark';

  useEffect(() => {
    window.scrollTo({ top: 0 });
  }, [activeCategory]);

  useEffect(() => {
    if (!activeFabPanel) setAutoExplore(false);
  }, [activeFabPanel]);

  useEffect(() => subscribeReplaySummary(setLatestReplaySummary), []);
  useEffect(() => subscribeReadyImport(setReadyImport), []);

  const refreshVectorOverview = useCallback(() => {
    // Kept as hook callback for document actions; ResourceManagement reads latest overview on mount.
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
      if (docIds.length === 0) return;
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
          console.warn(`[VectorSync] ${exhausted.length} docs exhausted auto-sync retries`);
        }
        startBackgroundEmbeddingBackfillIfReady();
      } catch {
        const exhausted = recordVectorSyncTransportError(eligible);
        if (exhausted.length) {
          console.warn(`[VectorSync] ${exhausted.length} docs hit repeated vector sync transport errors`);
        }
      } finally {
        eligible.forEach((id) => vectorSyncInFlightRef.current.delete(id));
      }
    },
    [startBackgroundEmbeddingBackfillIfReady],
  );

  const openDocumentById = useCallback(async (docId: string, excerpt = '', paragraphId?: string | null, paragraphIndex = 0) => {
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
  }, [ensureDocumentDetail, fetchDocuments, findDocumentById, onNavigate, setCurrentReadingDocument, setPendingWormholeTarget]);

  const voice = useHomeVoiceRecorder({
    active,
    activeFabPanel,
    outboundPolicyRevision,
    documents,
    importPurpose,
    setFabPanel,
    fetchDocuments,
    refreshPendingUploadCount,
    syncDocumentVectorsThenBackfill,
    setQueueNoticeMessage,
    openDocumentById,
  });

  const docActions = useHomeDocumentActions({
    currentReadingDocument,
    currentAudioKind,
    currentAudioDocumentId,
    fetchDocuments,
    setCurrentReadingDocument,
    clearReaderQaHistory,
    clearAudio,
    refreshVectorOverview,
    startBackgroundEmbeddingBackfillIfReady,
  });

  useEffect(() => {
    if (!active) openDocSeqRef.current += 1;
  }, [active]);

  useEffect(() => {
    let cancelled = false;
    const runAutoMindSyncCheck = async () => {
      if (!reserveMindSyncAutoCheck()) return;
      try {
        const preset = getDefaultPodcastPreset(useAppStore.getState().podcastPresetStore);
        const result = await autoTriggerPodcastMindSync({
          host_mode: preset.hostMode,
          mode: preset.mode,
          target_length: preset.targetLength,
          density: preset.density,
          host_a: preset.hostA,
          host_b: preset.hostMode === 'solo' ? preset.hostA : preset.hostB,
          speech_rate: preset.speechRate,
          preset_id: preset.id,
          preset_name: preset.name,
        });
        finishMindSyncAutoCheck(true);
        if (result.status === 'triggered') {
          console.debug('[MindSync] Auto-triggered periodic episode', result.episode?.episode_id);
        }
      } catch (error) {
        finishMindSyncAutoCheck(false);
        console.debug('[MindSync] Auto-trigger check skipped', error);
      }
    };
    const loadLatestUnreadMindSync = async () => {
      try {
        const list = await listPodcastEpisodes({ scope: 'mind_sync', limit: 1 });
        const latest = list[0];
        if (!cancelled && latest && latest.status === 'ready' && !isMindSyncArchiveRead(latest.episode_id)) {
          setLatestUnreadMindSync(latest);
        } else if (!cancelled) {
          setLatestUnreadMindSync(null);
        }
      } catch {
        if (!cancelled) setLatestUnreadMindSync(null);
      }
    };
    void runAutoMindSyncCheck();
    void loadLatestUnreadMindSync();
    return () => {
      cancelled = true;
    };
  }, []);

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

  useEffect(() => {
    const onOpenSearch = (event: Event) => {
      const detail = (event as CustomEvent<{ history?: boolean; folderId?: string }>).detail;
      setHistoryFirst(Boolean(detail?.history));
      setSearchFolderId(detail?.folderId);
      setIsSearchExpanded(true);
    };
    const onOpenCapture = (event: Event) => {
      const detail = (event as CustomEvent<{ mode?: CaptureModalTab }>).detail;
      const mode = detail?.mode ?? 'text';
      if (mode === 'voice') {
        voice.openVoicePanel();
      } else {
        setFabPanel(mode);
      }
    };
    window.addEventListener(OPEN_APP_SEARCH_EVENT, onOpenSearch);
    window.addEventListener(OPEN_APP_CAPTURE_EVENT, onOpenCapture);
    return () => {
      window.removeEventListener(OPEN_APP_SEARCH_EVENT, onOpenSearch);
      window.removeEventListener(OPEN_APP_CAPTURE_EVENT, onOpenCapture);
    };
  }, [setFabPanel, voice.openVoicePanel]);

  useEffect(() => {
    refreshPendingUploadCount();
    setLatestReplaySummary(readLatestReplaySummary());
    hydrateDocumentsFromCache({ markOffline: !canAttemptAutoNetwork() });
    if (!canAttemptAutoNetwork()) return;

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
  }, [fetchDocuments, hydrateDocumentsFromCache, refreshPendingUploadCount]);

  useEffect(() => {
    if (!selectedFile?.taskId || selectedFile.status !== 'processing') return;
    let stopped = false;
    let retryCount = 0;
    let retryTimer: number | null = null;
    const poll = async () => {
      if (!active || isPassiveCloudBlocked()) return;
      try {
        const task = await fetchDocumentParseTask(selectedFile.taskId!);
        if (stopped) return;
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
          if (ragWarningMessage) return;
          const detailedDocument = await ensureDocumentDetail(task.doc_id);
          if (stopped) return;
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
              ? { ...current, status: 'failed', errorMessage: task.error_message || '解析失败，请稍后重试。' }
              : current,
          );
          return;
        }
        retryTimer = window.setTimeout(poll, 1800);
      } catch {
        if (stopped) return;
        retryCount += 1;
        if (retryCount >= 5) {
          setSelectedFile((current) =>
            current?.taskId === selectedFile.taskId
              ? { ...current, status: 'status_unavailable', errorMessage: '暂时无法读取任务状态。请检查网络后重试。' }
              : current,
          );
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
      if (retryTimer !== null) window.clearTimeout(retryTimer);
    };
  }, [
    active,
    outboundPolicyRevision,
    selectedFile?.taskId,
    selectedFile?.status,
    ensureDocumentDetail,
    fetchDocuments,
    onNavigate,
    setCurrentReadingDocument,
    setFabPanel,
    syncDocumentVectorsThenBackfill,
  ]);

  const handleRefreshAndReplay = useCallback(async () => {
    await fetchDocuments();
    const state = useAppStore.getState();
    if (!state.documentsError) {
      clearAutoNetworkBackoff();
    }
    await runUploadQueueReplay({
      force: true,
      fetchDocuments,
      refreshPendingUploadCount,
      onSyncedDocIds: (docIds) => void syncDocumentVectorsThenBackfill(docIds),
      onReadyImport: setReadyImport,
      onSummary: setLatestReplaySummary,
    });
  }, [fetchDocuments, refreshPendingUploadCount, syncDocumentVectorsThenBackfill]);

  const performDocumentUpload = async (file: File) => {
    setSelectedFile({
      file,
      name: file.name,
      sizeLabel: formatFileSize(file.size),
      status: 'uploading',
      errorMessage: null,
    });
    try {
      const response = await uploadDocument(file, undefined, importPurpose);
      setSelectedFile({
        file,
        name: response.source_file_name || file.name,
        sizeLabel: formatFileSize(file.size),
        taskId: response.task_id,
        docId: response.doc_id,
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
        setSelectedFile({ file, name: file.name, sizeLabel: formatFileSize(file.size), status: 'failed', errorMessage: explainUploadError(message) });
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
          await enqueuePendingTextDraft({ documentPurpose: importPurpose, title: deriveTextDocumentTitle(normalized), raw_content: normalized });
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
          await enqueuePendingLinkImport({ documentPurpose: importPurpose, url: normalized });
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
    if (!docId) return;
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

  const hiddenDocumentIdSet = new Set(docActions.hiddenDocumentIds);
  const visibleDocuments = documents.filter((document) => !hiddenDocumentIdSet.has(document.id));

  if (practicing) {
    return (
      <Suspense fallback={<div className="tablet-home p-10">正在载入练习…</div>}>
        <Practice
          onClose={() => setPracticing(false)}
          open={(doc, excerpt) => {
            setCurrentReadingDocument(doc);
            setPendingWormholeTarget({
              docId: doc.id,
              paragraphIndex: 0,
              paragraphPreview: excerpt,
              triggeredAt: Date.now(),
            });
            onNavigate('reader');
          }}
        />
      </Suspense>
    );
  }

  const explorationOption = (
    <div className="space-y-2.5 text-xs pt-2 border-t" style={{ borderColor: 'var(--ps-border)' }}>
      <div className="flex flex-wrap items-center gap-2">
        <span style={{ color: 'var(--ps-ink-muted)' }}>导入用途：</span>
        {(['study', 'record'] as const).map((purpose) => (
          <button
            key={purpose}
            type="button"
            aria-pressed={importPurpose === purpose}
            onClick={() => setImportPurpose(purpose)}
            className="ps-tag border transition-colors"
            style={
              importPurpose === purpose
                ? { borderColor: 'var(--ps-accent)', backgroundColor: 'var(--ps-accent-soft)', color: 'var(--ps-accent)' }
                : { borderColor: 'var(--ps-border-strong)', backgroundColor: 'transparent', color: 'var(--ps-ink-secondary)' }
            }
          >
            {purpose === 'study' ? '学习主材料' : '参考记录'}
          </button>
        ))}
      </div>
      <label className="flex items-center gap-2 cursor-pointer" style={{ color: 'var(--ps-ink-secondary)' }}>
        <input
          type="checkbox"
          checked={autoExplore}
          onChange={(e) => setAutoExplore(e.target.checked)}
          className="accent-[var(--ps-accent)]"
        />
        保存后让 AI 提供探索方向（摘录发至云端）
      </label>
    </div>
  );

  return (
    <div
      className="tablet-home min-h-dvh relative"
      style={{ backgroundColor: 'var(--ps-bg)', color: 'var(--ps-ink)' }}
    >
      {(latestUnreadMindSync ||
        voice.readyVoiceNoteNotice ||
        (readyImport && visibleDocuments.some((doc) => doc.id === readyImport)) ||
        (latestReplaySummary && latestReplaySummary.failedCount > 0) ||
        queueNoticeMessage ||
        docActions.localRemoveNotice ||
        pendingUploadCount > 0 ||
        (isUsingOfflineDocuments && !isDocumentsLoading && !documentsError) ||
        documentsError ||
        import.meta.env.VITE_PRACTICE === 'true') && (
        <div className="mx-auto max-w-6xl px-4 pt-4 sm:px-6 lg:px-8 space-y-2.5">
          {import.meta.env.VITE_PRACTICE === 'true' && (
            <button type="button" className="ps-btn-primary h-9 px-4 text-sm" onClick={() => setPracticing(true)}>
              进入练习台 · Java 并发与二分查找
            </button>
          )}

          {latestUnreadMindSync && (
            <button
              type="button"
              onClick={() => onNavigate('archive')}
              className="ps-card w-full px-4 py-3 flex items-center justify-between gap-3 text-left transition-colors"
              style={{
                backgroundColor: 'var(--ps-accent-soft)',
                borderColor: 'color-mix(in srgb, var(--ps-accent) 26%, transparent)',
              }}
            >
              <span className="flex items-center gap-2.5 min-w-0">
                <Compass size={16} style={{ color: 'var(--ps-accent)' }} className="shrink-0" />
                <span className="truncate text-[13px] font-medium" style={{ color: 'var(--ps-accent)' }}>
                  有新的思想织锦复盘 · {latestUnreadMindSync.theme}
                </span>
              </span>
              <span className="flex items-center gap-1 text-xs font-medium shrink-0" style={{ color: 'var(--ps-accent)' }}>
                <Play size={13} className="fill-current" />
                查看
              </span>
            </button>
          )}

          {voice.readyVoiceNoteNotice && (
            <StatusCard
              isDarkMode={isDarkMode}
              tone="accent"
              icon={<Mic className="w-4 h-4" />}
              title="语音速记已处理完成"
              description={`《${voice.readyVoiceNoteNotice.title}》已完成转写与总结，点击即可查看。`}
              actionLabel="立即查看"
              onAction={() => {
                void openDocumentById(voice.readyVoiceNoteNotice!.id);
                voice.setReadyVoiceNoteNotice(null);
              }}
            />
          )}

          {readyImport && visibleDocuments.some((doc) => doc.id === readyImport) && (
            <div
              className="ps-card px-4 py-3 flex items-center justify-between gap-3 text-sm"
              style={{
                backgroundColor: 'var(--ps-success-soft)',
                borderColor: 'color-mix(in srgb, var(--ps-success) 25%, transparent)',
              }}
            >
              <span className="min-w-0 flex-1 truncate" style={{ color: 'var(--ps-success)' }}>
                导入完成 ·{' '}
                {findDocumentById(readyImport)?.title && (
                  <LazyMathText text={findDocumentById(readyImport)?.title || ''} inline compact />
                )}
              </span>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => {
                    void openDocumentById(readyImport);
                    setReadyImport('');
                  }}
                  className="ps-btn-primary h-7 px-3 text-xs"
                >
                  立即阅读
                </button>
                <button
                  type="button"
                  aria-label="稍后再读"
                  onClick={() => setReadyImport('')}
                  className="ps-btn-ghost h-7 w-7 p-0"
                >
                  <X size={14} />
                </button>
              </div>
            </div>
          )}

          {latestReplaySummary && latestReplaySummary.failedCount > 0 && (
            <StatusCard
              isDarkMode={isDarkMode}
              tone="danger"
              icon={<RotateCcw className="w-4 h-4" />}
              title="最近一次离线队列回放"
              description={formatReplaySummaryDescription(latestReplaySummary)}
              details={formatReplaySummaryDetails(latestReplaySummary)}
              actionLabel="收起"
              onAction={() => {
                clearLatestReplaySummary();
                setLatestReplaySummary(null);
              }}
            />
          )}

          {queueNoticeMessage && (
            <StatusCard
              isDarkMode={isDarkMode}
              tone="accent"
              icon={<RotateCcw className="w-4 h-4" />}
              title="离线任务已入队"
              description={queueNoticeMessage}
              actionLabel="我知道了"
              onAction={() => setQueueNoticeMessage(null)}
            />
          )}

          {docActions.localRemoveNotice && (
            <StatusCard
              isDarkMode={isDarkMode}
              tone="accent"
              icon={<EyeOff className="w-4 h-4" />}
              title={docActions.localRemoveNotice.remoteDeleted ? '文章已删除' : '已从本机移除'}
              description={
                docActions.localRemoveNotice.remoteDeleted
                  ? `《${docActions.localRemoveNotice.title}》已从云端删除，并清理云端向量、单篇播客记录、云端音频和本机缓存。`
                  : `《${docActions.localRemoveNotice.title}》已从当前设备隐藏，并清理本机正文、向量、问答历史和音频缓存；云端原文与云端播客仍保留，也可稍后在「资源管理 → 本机已移除文章」恢复。`
              }
              actionLabel={docActions.localRemoveNotice.remoteDeleted ? '我知道了' : '撤销'}
              onAction={() => {
                if (docActions.localRemoveNotice!.remoteDeleted) {
                  docActions.setLocalRemoveNotice(null);
                  return;
                }
                void docActions.handleRestoreLocalDocument(docActions.localRemoveNotice!.docId);
              }}
            />
          )}

          {pendingUploadCount > 0 && (
            <StatusCard
              isDarkMode={isDarkMode}
              tone="accent"
              icon={<Layers className="w-4 h-4" />}
              title={`待同步队列：${pendingUploadCount} 条`}
              description="你在离线状态下提交的文本、链接或文件会先暂存本地，恢复网络后自动回放并继续跟踪解析结果。"
            />
          )}

          {isUsingOfflineDocuments && !isDocumentsLoading && !documentsError && (
            <StatusCard
              isDarkMode={isDarkMode}
              tone="accent"
              icon={<HardDrive className="w-4 h-4" />}
              title="当前为离线缓存"
              description="网络不可用，正在展示本地已同步文档。恢复网络后可点击重新拉取。"
              actionLabel="重新拉取"
              onAction={() => void handleRefreshAndReplay()}
            />
          )}

          {documentsError && (
            <StatusCard
              isDarkMode={isDarkMode}
              tone="danger"
              icon={<AlertCircle className="w-4 h-4" />}
              title="文档拉取失败"
              description={explainDocumentsError(documentsError)}
              actionLabel="重新拉取文档"
              onAction={() => void handleRefreshAndReplay()}
            />
          )}
        </div>
      )}

      <HomeLibraryView
        active={Boolean(active)}
        aesthetic={aesthetic}
        activeCategory={activeCategory}
        loading={isDocumentsLoading}
        docs={visibleDocuments}
        onOpen={(id) => void openDocumentById(id)}
        onManage={(doc, anchor) => {
          docActions.setManageAnchor(anchor);
          docActions.setManagedDocument(doc);
        }}
        onBatchDelete={docActions.handleBatchDeleteDocuments}
        onCreate={() => setFabPanel('text')}
        onSearch={(history, folderId) => {
          setHistoryFirst(history);
          setSearchFolderId(folderId);
          setIsSearchExpanded(true);
        }}
        onNavigate={onNavigate}
        onSelectCategory={setCategory}
      />

      {import.meta.env.DEV && !isDocumentsLoading && !isSearchExpanded && (
        <div className="mx-auto max-w-6xl px-4 pb-8 sm:px-6 lg:px-8">
          <ExperienceShelf docs={documents} open={(id) => void openDocumentById(id)} />
        </div>
      )}

      {isSearchExpanded && (
        <Suspense fallback={null}>
          <LibraryLookup
            historyFirst={historyFirst}
            initialFolderId={searchFolderId}
            docs={visibleDocuments}
            dark={isDarkMode}
            close={() => setIsSearchExpanded(false)}
            open={async (...args) => {
              setIsSearchExpanded(false);
              await openDocumentById(...args);
            }}
          />
        </Suspense>
      )}

      <HomeCaptureModal
        activeFabPanel={activeFabPanel}
        setFabPanel={setFabPanel}
        isDarkMode={isDarkMode}
        explorationOption={explorationOption}
        textDraft={textDraft}
        setTextDraft={setTextDraft}
        textErrorMessage={textErrorMessage}
        setTextErrorMessage={setTextErrorMessage}
        isSavingText={isSavingText}
        handleSaveText={() => void handleSaveText()}
        linkUrl={linkUrl}
        setLinkUrl={setLinkUrl}
        linkErrorMessage={linkErrorMessage}
        setLinkErrorMessage={setLinkErrorMessage}
        isExtractingLink={isExtractingLink}
        handlePasteLink={() => void handlePasteLink()}
        handleImportLink={() => void handleImportLink()}
        selectedFile={selectedFile}
        setSelectedFile={setSelectedFile}
        handleChooseFile={handleChooseFile}
        handleOpenSelectedFileDocument={() => void handleOpenSelectedFileDocument()}
        recordingTime={voice.recordingTime}
        isVoiceRecording={voice.isVoiceRecording}
        setIsVoiceRecording={voice.setIsVoiceRecording}
        voiceOrbRef={voice.voiceOrbRef}
        resetVoiceDraft={voice.resetVoiceDraft}
        stopCurrentVoiceCapture={voice.stopCurrentVoiceCapture}
        openVoicePanel={voice.openVoicePanel}
        closeVoicePanel={voice.closeVoicePanel}
        recordedVoiceByteSize={voice.recordedVoiceByteSize}
        getCurrentRecordedSeconds={voice.getCurrentRecordedSeconds}
        voiceDraft={voice.voiceDraft}
        setVoiceDraft={voice.setVoiceDraft}
        voiceErrorMessage={voice.voiceErrorMessage}
        setVoiceErrorMessage={voice.setVoiceErrorMessage}
        isSavingVoice={voice.isSavingVoice}
        handleSaveVoiceDraft={() => void voice.handleSaveVoiceDraft()}
      />

      <HomeArticleManageModal
        managedDocument={docActions.managedDocument}
        manageAnchor={docActions.manageAnchor}
        renameDraftTitle={docActions.renameDraftTitle}
        setRenameDraftTitle={docActions.setRenameDraftTitle}
        isRenamingTitle={docActions.isRenamingTitle}
        renameTitleMessage={docActions.renameTitleMessage}
        isDocumentActionLoading={docActions.isDocumentActionLoading}
        documentActionMessage={docActions.documentActionMessage}
        onClose={() => docActions.setManagedDocument(null)}
        onRename={() => void docActions.handleRenameManagedDocument()}
        onLocalRemove={(doc) => void docActions.handleLocalRemoveDocument(doc)}
        onRemoteDelete={(doc) => void docActions.handleRemoteDeleteDocument(doc)}
      />

      {pendingDuplicateCheck && (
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
      )}
    </div>
  );
}
