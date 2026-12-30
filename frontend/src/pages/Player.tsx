import { getArtworkPath } from '../lib/aestheticPreferences';
import { useShallow } from 'zustand/react/shallow';
import { AnimatePresence, motion } from 'motion/react';
import { PodcastPicker, speedOptions } from '../components/PodcastPicker';
import { ArrowUpRight, Check, ChevronDown, Download, MoreHorizontal, Play, Pause, RotateCcw, RotateCw, Trash2 } from 'lucide-react';
import { useState, useEffect, useLayoutEffect, useRef, useCallback } from 'react';
import type { CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { useAppStore } from '../store/useAppStore';
import { triggerMediumHaptic } from '../lib/haptics';
import { cn } from '../lib/utils';
import { MathRichText } from '../components/MathRichText';
import { sanitizeTranscriptDisplayText } from '../lib/podcastEpisodePlayback';
import type { AppView } from '../lib/navigation';
import { updatePodcastEpisodeProgress } from '../api/podcasts';
import { cacheAudioFile, isAudioCached, removeCachedAudio } from '../offline/audioCache';

export default function Player({
  onNavigate,
  onBack,
}: {
  onNavigate: (view: AppView) => void;
  onBack: () => void;
}) {
  const {
    aesthetic,
    isPlaying,
    currentTime,
    duration,
    currentAudioKind,
    currentAudioDocumentId,
    currentAudioCacheOwnerId,
    currentMindSyncArchiveId,
    currentDocumentPodcastId,
    currentMindSyncTheme,
    currentMindSyncSourceDocIds,
    documents,
    currentReadingDocument,
    audioUrl,
    audioError,
    transcript,
    activeTranscriptId,
    togglePlay,
    seekTo,
    syncTime,
    ensureDocumentDetail,
    setCurrentReadingDocument,
    setPendingWormholeTarget,
  } = useAppStore(useShallow((state) => ({
    aesthetic: state.aesthetic,
    isPlaying: state.isPlaying,
    currentTime: state.currentTime,
    duration: state.duration,
    currentAudioKind: state.currentAudioKind,
    currentAudioDocumentId: state.currentAudioDocumentId,
    currentAudioCacheOwnerId: state.currentAudioCacheOwnerId,
    currentMindSyncArchiveId: state.currentMindSyncArchiveId,
    currentDocumentPodcastId: state.currentDocumentPodcastId,
    currentMindSyncTheme: state.currentMindSyncTheme,
    currentMindSyncSourceDocIds: state.currentMindSyncSourceDocIds,
    documents: state.documents,
    currentReadingDocument: state.currentReadingDocument,
    audioUrl: state.audioUrl,
    audioError: state.audioError,
    transcript: state.transcript,
    activeTranscriptId: state.activeTranscriptId,
    togglePlay: state.togglePlay,
    seekTo: state.seekTo,
    syncTime: state.syncTime,
    ensureDocumentDetail: state.ensureDocumentDetail,
    setCurrentReadingDocument: state.setCurrentReadingDocument,
    setPendingWormholeTarget: state.setPendingWormholeTarget,
  })));

  const DOUBLE_TAP_THRESHOLD_MS = 280;
  const AUTO_CENTER_SUPPRESS_MS = 640;
  const WORMHOLE_TRANSITION_MS = 460;
  const showTranscriptDebugHints = import.meta.env.DEV;

  const transcriptDuration = transcript.length > 0 ? transcript[transcript.length - 1].endTime : 0;
  const effectiveDuration = duration > 0 ? duration : transcriptDuration;
  const safeDuration = effectiveDuration > 0 ? effectiveDuration : 1;
  const displayCurrentTime = Math.min(currentTime, effectiveDuration || 0);

  const formatTime = (time: number) => {
    if (!Number.isFinite(time) || time < 0) return '00:00';
    const mins = Math.floor(time / 60);
    const secs = Math.floor(time % 60);
    return `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
  };

  const getSegmentProgress = (startTime: number, endTime: number): number => {
    const segmentDuration = Math.max(0.001, endTime - startTime);
    if (currentTime <= startTime) {
      return 0;
    }
    if (currentTime >= endTime) {
      return 1;
    }
    return Math.max(0, Math.min(1, (currentTime - startTime) / segmentDuration));
  };

  const isIdle = currentTime === 0 || currentTime >= safeDuration;
  const playState = isPlaying ? 'running' : 'paused';

  const waveformBars = [
    { maxHeight: '50%', duration: '1.8s', delay: '0.1s' },
    { maxHeight: '70%', duration: '2.1s', delay: '0.3s' },
    { maxHeight: '90%', duration: '1.6s', delay: '0.5s' },
    { maxHeight: '100%', duration: '2.4s', delay: '0.2s' },
    { maxHeight: '80%', duration: '1.9s', delay: '0.6s' },
    { maxHeight: '60%', duration: '2.2s', delay: '0.4s' },
    { maxHeight: '40%', duration: '1.7s', delay: '0.0s' },
  ];

  // Smart Snap Logic
  const transcriptContainerRef = useRef<HTMLDivElement>(null);
  const activeItemRef = useRef<HTMLDivElement>(null);
  const [isUserScrolling, setIsUserScrolling] = useState(false);
  const playbackRate = useAppStore(s => s.ttsPreferences.playbackRate);
  const updateTtsPreferences = useAppStore(s => s.updateTtsPreferences);
  const [isMenuOpen, setIsMenuOpen] = useState(false);
  const [isAudioCachedLocally, setIsAudioCachedLocally] = useState(false);
  const [isAudioActionPending, setIsAudioActionPending] = useState(false);
  const [wormholeBurstCount, setWormholeBurstCount] = useState(0);
  const [isWormholeAnimating, setIsWormholeAnimating] = useState(false);
  const [jumpNotice, setJumpNotice] = useState<string | null>(null);
  const jumpNoticeTimerRef = useRef<number | null>(null);
  const programmaticScrollUntilRef = useRef(0);
  const currentTimeRef = useRef(currentTime);
  currentTimeRef.current = currentTime;
  const prevIsPlayingRef = useRef(isPlaying);
  const lastPersistedRef = useRef<{
    archiveId: string;
    progressSec: number;
    durationSec: number;
  } | null>(null);
  const transcriptTapRef = useRef<{ id: string; time: number } | null>(null);
  const wormholeNavigateTimerRef = useRef<number | null>(null);
  const singleTapTimerRef = useRef<number | null>(null);
  const suppressAutoCenterUntilRef = useRef(0);
  const menuContainerRef = useRef<HTMLDivElement>(null);
  const menuPanelRef = useRef<HTMLDivElement>(null);
  const playerRootRef = useRef<HTMLDivElement>(null);

  const currentAudioOwnerId =
    currentAudioKind === 'document' && currentAudioDocumentId ? (currentAudioCacheOwnerId || currentAudioDocumentId) : currentMindSyncArchiveId;

  const currentAudioTitle =
    currentAudioKind === 'document'
      ? currentMindSyncTheme || currentReadingDocument?.title || '本篇伴读播客'
      : currentMindSyncTheme || '思想织锦';

  const buildScriptTextFromTranscript = useCallback(
    () => transcript.map((item) => `${item.speaker}：${item.text}`).join(''),
    [transcript],
  );

  const syncCachedFlag = useCallback(async () => {
    if (!currentAudioKind || !currentAudioOwnerId) {
      setIsAudioCachedLocally(false);
      return;
    }
    const cached = await isAudioCached(currentAudioKind, currentAudioOwnerId);
    setIsAudioCachedLocally(cached);
  }, [currentAudioKind, currentAudioOwnerId]);

  const persistProgress = useCallback(async (options?: {
    progressSec?: number;
    durationSec?: number;
    keepalive?: boolean;
  }) => {
    const state = useAppStore.getState();
    if (!state.currentMindSyncArchiveId) {
      return;
    }

    const durationSec = Math.floor(
      Math.max(0, options?.durationSec ?? state.duration ?? effectiveDuration),
    );
    const progressRaw = Math.max(0, options?.progressSec ?? state.currentTime);
    const progressSec = Math.floor(
      durationSec > 0 ? Math.min(progressRaw, durationSec) : progressRaw,
    );
    const nextSnapshot = {
      archiveId: state.currentMindSyncArchiveId,
      progressSec,
      durationSec,
    };

    if (
      lastPersistedRef.current &&
      lastPersistedRef.current.archiveId === nextSnapshot.archiveId &&
      lastPersistedRef.current.progressSec === nextSnapshot.progressSec &&
      lastPersistedRef.current.durationSec === nextSnapshot.durationSec
    ) {
      return;
    }

    const previousSnapshot = lastPersistedRef.current;
    lastPersistedRef.current = nextSnapshot;
    try {
      await updatePodcastEpisodeProgress(
        nextSnapshot.archiveId,
        {
          progress_sec: nextSnapshot.progressSec,
          duration_sec: nextSnapshot.durationSec,
        },
        options?.keepalive ? { keepalive: true } : undefined,
      );
    } catch (error) {
      lastPersistedRef.current = previousSnapshot;
      console.warn('[MindSync] Failed to persist progress', error);
    }
  }, [effectiveDuration]);

  const persistDocumentProgress = useCallback(async (options?: {
    progressSec?: number;
    durationSec?: number;
    keepalive?: boolean;
  }) => {
    const state = useAppStore.getState();
    if (
      state.currentAudioKind !== 'document' ||
      !state.currentDocumentPodcastId ||
      !state.currentAudioDocumentId
    ) {
      return;
    }
    const durationSec = Math.floor(
      Math.max(0, options?.durationSec ?? state.duration ?? effectiveDuration),
    );
    const progressRaw = Math.max(0, options?.progressSec ?? state.currentTime);
    const progressSec = Math.floor(
      durationSec > 0 ? Math.min(progressRaw, durationSec) : progressRaw,
    );
    try {
      await updatePodcastEpisodeProgress(
        state.currentDocumentPodcastId,
        {
          progress_sec: progressSec,
          duration_sec: durationSec,
        },
        options?.keepalive ? { keepalive: true } : undefined,
      );
    } catch (error) {
      console.warn('[DocumentPodcast] Failed to persist progress', error);
    }
  }, [effectiveDuration]);

  useEffect(() => {
    lastPersistedRef.current = null;
  }, [currentMindSyncArchiveId]);

  useEffect(() => {
    void syncCachedFlag();
  }, [syncCachedFlag]);

  useEffect(() => {
    if (!isMenuOpen) {
      return;
    }

    const handlePointerDown = (event: MouseEvent) => {
    if (
      !menuContainerRef.current?.contains(event.target as Node) &&
      !menuPanelRef.current?.contains(event.target as Node)
    ) {
      setIsMenuOpen(false);
    }
    };

    window.addEventListener('mousedown', handlePointerDown);
    return () => {
      window.removeEventListener('mousedown', handlePointerDown);
    };
  }, [isMenuOpen]);

  useEffect(() => {
    const wasPlaying = prevIsPlayingRef.current;
    if (wasPlaying && !isPlaying) {
      if (currentAudioKind === 'mind_sync') {
        persistProgress();
      } else if (currentAudioKind === 'document') {
        persistDocumentProgress();
      }
    }
    prevIsPlayingRef.current = isPlaying;
  }, [isPlaying, currentAudioKind, persistProgress, persistDocumentProgress]);

  useEffect(() => {
    if (!isPlaying && effectiveDuration > 0 && currentTime >= effectiveDuration - 0.2) {
      if (currentAudioKind === 'mind_sync') {
        persistProgress({
          progressSec: effectiveDuration,
          durationSec: effectiveDuration,
        });
      } else if (currentAudioKind === 'document') {
        persistDocumentProgress({
          progressSec: effectiveDuration,
          durationSec: effectiveDuration,
        });
      }
    }
  }, [isPlaying, currentTime, effectiveDuration, currentAudioKind, persistProgress, persistDocumentProgress]);

  useEffect(() => {
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        if (currentAudioKind === 'mind_sync') {
          persistProgress({ keepalive: true });
        } else if (currentAudioKind === 'document') {
          persistDocumentProgress({ keepalive: true });
        }
      }
    };
    const handlePageHide = () => {
      if (currentAudioKind === 'mind_sync') {
        persistProgress({ keepalive: true });
      } else if (currentAudioKind === 'document') {
        persistDocumentProgress({ keepalive: true });
      }
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('pagehide', handlePageHide);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('pagehide', handlePageHide);
    };
  }, [currentAudioKind, persistProgress, persistDocumentProgress]);

  useEffect(() => {
    return () => {
      if (singleTapTimerRef.current) {
        window.clearTimeout(singleTapTimerRef.current);
      }
      if (wormholeNavigateTimerRef.current) {
        window.clearTimeout(wormholeNavigateTimerRef.current);
      }
      if (jumpNoticeTimerRef.current) {
        window.clearTimeout(jumpNoticeTimerRef.current);
      }
      if (currentAudioKind === 'mind_sync') {
        persistProgress({ keepalive: true });
      } else if (currentAudioKind === 'document') {
        persistDocumentProgress({ keepalive: true });
      }
    };
  }, [currentAudioKind, persistProgress, persistDocumentProgress]);

  const markUserScrolling = useCallback(() => {
    setIsUserScrolling(true);
  }, []);

  const handleScroll = useCallback(() => {
    if (Date.now() <= programmaticScrollUntilRef.current) return;
    setIsUserScrolling(true);
  }, []);

  const centeredId = activeTranscriptId ?? transcript[0]?.id;
  const hasCentered = useRef(false);

  useEffect(() => {
    hasCentered.current = false;
    setIsUserScrolling(false);
  }, [audioUrl]);

  useLayoutEffect(() => {
    const container = transcriptContainerRef.current;
    const item = activeItemRef.current;
    if (isUserScrolling || !container || !item) return;

    const center = () => {
      if (currentTimeRef.current <= 0 && centeredId === transcript[0]?.id) {
        programmaticScrollUntilRef.current = Date.now() + 150;
        container.scrollTo({ top: 0, behavior: 'instant' });
        hasCentered.current = true;
        return;
      }
      const bounds = item.getBoundingClientRect();
      const pane = container.getBoundingClientRect();
      const targetY = pane.top + Math.min(pane.height * 0.36, 220);
      const offset = bounds.top + bounds.height / 2 - targetY;
      const nextTop = Math.max(0, container.scrollTop + offset);
      programmaticScrollUntilRef.current = Date.now() + (hasCentered.current ? 600 : 150);
      container.scrollTo({ top: nextTop, behavior: hasCentered.current ? 'smooth' : 'instant' });
      hasCentered.current = true;
    };
    const delay = suppressAutoCenterUntilRef.current - Date.now();
    const timer = delay > 0 ? window.setTimeout(center, delay) : undefined;
    if (timer === undefined) center();

    let width = container.clientWidth;
    let height = container.clientHeight;
    let itemHeight = item.offsetHeight;
    const observer = new ResizeObserver(() => {
      if (width === container.clientWidth && height === container.clientHeight && itemHeight === item.offsetHeight) return;
      width = container.clientWidth;
      height = container.clientHeight;
      itemHeight = item.offsetHeight;
      if (Date.now() >= suppressAutoCenterUntilRef.current) center();
    });
    observer.observe(container);
    observer.observe(item);
    return () => {
      observer.disconnect();
      window.clearTimeout(timer);
    };
  }, [centeredId, isUserScrolling, transcript]);

  const replayTranscriptItem = useCallback((item: typeof transcript[number]) => {
    suppressAutoCenterUntilRef.current = Date.now() + AUTO_CENTER_SUPPRESS_MS;
    seekTo(item.startTime);
    syncTime(item.startTime);
    setIsUserScrolling(false);
  }, [seekTo, syncTime]);

  const resolveTranscriptJumpTarget = useCallback((item: typeof transcript[number]) => {
    const targetDocId =
      item.sourceDocId || (currentAudioKind === 'document' ? currentReadingDocument?.id : null) || null;
    const targetParagraphId = item.sourceParagraphId || null;
    const targetParagraphIndex =
      typeof item.sourceParagraphIndex === 'number' ? item.sourceParagraphIndex : null;
    if (!targetDocId || (targetParagraphIndex === null && !targetParagraphId)) {
      return null;
    }
    return { targetDocId, targetParagraphId, targetParagraphIndex };
  }, [currentAudioKind, currentReadingDocument?.id]);

  const showJumpNotice = useCallback((message: string) => {
    setJumpNotice(message);
    if (jumpNoticeTimerRef.current) {
      window.clearTimeout(jumpNoticeTimerRef.current);
    }
    jumpNoticeTimerRef.current = window.setTimeout(() => {
      setJumpNotice(null);
      jumpNoticeTimerRef.current = null;
    }, 3000);
  }, []);

  const jumpToTranscriptSource = useCallback(async (item: typeof transcript[number]) => {
    if (isWormholeAnimating) {
      return;
    }
    const target = resolveTranscriptJumpTarget(item);
    if (!target) {
      return;
    }
    const { targetDocId, targetParagraphId, targetParagraphIndex } = target;
    const targetDocument =
      (currentReadingDocument?.id === targetDocId
        ? currentReadingDocument
        : documents.find((doc) => doc.id === targetDocId)) || null;

    if (!targetDocument) {
      console.warn('[Wormhole] Target document not found in store', targetDocId);
      showJumpNotice('该来源文档已删除或不在本机，无法回跳');
      return;
    }

    const detailedDocument = await ensureDocumentDetail(targetDocument);
    if (!detailedDocument) {
      console.warn('[Wormhole] Target document detail not available', targetDocId);
      showJumpNotice('未能加载来源文档正文，请联网后重试');
      return;
    }

    setCurrentReadingDocument(detailedDocument);
    setPendingWormholeTarget({
      docId: targetDocId,
      paragraphId: targetParagraphId,
      paragraphIndex: Math.max(0, targetParagraphIndex ?? 0),
      transcriptId: item.id,
      triggeredAt: Date.now(),
    });
    setWormholeBurstCount((count) => count + 1);
    setIsWormholeAnimating(true);
    void triggerMediumHaptic();
    if (wormholeNavigateTimerRef.current) {
      window.clearTimeout(wormholeNavigateTimerRef.current);
    }
    wormholeNavigateTimerRef.current = window.setTimeout(() => {
      setIsWormholeAnimating(false);
      onNavigate('reader');
    }, WORMHOLE_TRANSITION_MS);
  }, [
    currentReadingDocument,
    documents,
    ensureDocumentDetail,
    isWormholeAnimating,
    onNavigate,
    resolveTranscriptJumpTarget,
    setCurrentReadingDocument,
    setPendingWormholeTarget,
    showJumpNotice,
  ]);

  const handleTranscriptTap = async (item: typeof transcript[number]) => {
    const target = resolveTranscriptJumpTarget(item);
    if (!target) {
      replayTranscriptItem(item);
      return;
    }

    const now = Date.now();
    const lastTap = transcriptTapRef.current;
    const isDoubleTap =
      !!lastTap &&
      lastTap.id === item.id &&
      now - lastTap.time <= DOUBLE_TAP_THRESHOLD_MS;

    if (!isDoubleTap) {
      transcriptTapRef.current = { id: item.id, time: now };
      if (singleTapTimerRef.current) {
        window.clearTimeout(singleTapTimerRef.current);
      }
      singleTapTimerRef.current = window.setTimeout(() => {
        replayTranscriptItem(item);
        transcriptTapRef.current = null;
        singleTapTimerRef.current = null;
      }, DOUBLE_TAP_THRESHOLD_MS);
      return;
    }

    if (singleTapTimerRef.current) {
      window.clearTimeout(singleTapTimerRef.current);
      singleTapTimerRef.current = null;
    }
    transcriptTapRef.current = null;
    await jumpToTranscriptSource(item);
  };

  const handleDownloadToLocal = async () => {
    if (
      isAudioActionPending ||
      !currentAudioKind ||
      !currentAudioOwnerId ||
      !audioUrl ||
      audioUrl.startsWith('blob:')
    ) {
      return;
    }

    setIsAudioActionPending(true);
    try {
      await cacheAudioFile({
        kind: currentAudioKind,
        ownerId: currentAudioOwnerId,
        remoteUrl: audioUrl,
        title: currentAudioTitle,
        podcastId: currentAudioKind === 'document' ? currentDocumentPodcastId : null,
        theme: currentMindSyncTheme || currentReadingDocument?.title || currentAudioTitle,
        sourceDocIds: currentAudioKind === 'mind_sync' ? currentMindSyncSourceDocIds : undefined,
        scriptText: buildScriptTextFromTranscript(),
        transcript: transcript.length > 0
          ? transcript.map((item) => ({
              id: item.id,
              speaker: item.speaker,
              text: item.text,
              source_doc_id: item.sourceDocId ?? null,
              source_paragraph_id: item.sourceParagraphId ?? null,
              source_paragraph_index: item.sourceParagraphIndex ?? null,
            }))
          : undefined,
        durationSec: effectiveDuration,
      });
      setIsAudioCachedLocally(true);
      setIsMenuOpen(false);
    } finally {
      setIsAudioActionPending(false);
    }
  };

  const handleDeleteLocalAudio = async () => {
    if (isAudioActionPending || !currentAudioKind || !currentAudioOwnerId) {
      return;
    }

    setIsAudioActionPending(true);
    try {
      await removeCachedAudio(currentAudioKind, currentAudioOwnerId);
      setIsAudioCachedLocally(false);
      setIsMenuOpen(false);
    } finally {
      setIsAudioActionPending(false);
    }
  };

  if (!audioUrl && transcript.length === 0) {
    return (
      <div className="mx-auto w-full max-w-[1160px] px-4 sm:px-6 lg:px-10 py-6 lg:py-9 space-y-6">
        <div className="flex flex-wrap items-end justify-between gap-3 border-b border-[var(--ps-border)] pb-3">
          <h1 className="font-display text-[24px] font-semibold tracking-tight text-[var(--ps-ink)]">
            伴读与织锦音频
          </h1>
        </div>
        <div className="ps-card p-8 sm:p-12 flex flex-col items-center text-center gap-4 max-w-xl mx-auto">
          <img
            src={getArtworkPath(aesthetic, 'audioCover')}
            alt=""
            className="w-40 h-40 rounded-[18px] object-cover ps-artwork-adaptive shadow-[var(--ps-shadow-md)]"
          />
          <div className="space-y-1.5">
            <h2 className="font-display text-[20px] font-semibold text-[var(--ps-ink)]">
              尚未选择正在播放的音频
            </h2>
            <p className="text-[13.5px] text-[var(--ps-ink-secondary)] leading-[1.6] max-w-[40ch]">
              可前往「思想织锦」收听多文档周期回顾，或在任意文章阅读页点击耳机图标生成单篇伴读播客。
            </p>
          </div>
          <div className="flex flex-wrap items-center justify-center gap-2.5 pt-2">
            <button type="button" onClick={() => onNavigate('archive')} className="ps-btn-primary h-9.5 px-4 text-[13.5px]">
              浏览思想织锦
            </button>
            <button type="button" onClick={() => onNavigate('home')} className="ps-btn-secondary h-9.5 px-4 text-[13.5px]">
              返回书架
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div ref={playerRootRef} className="relative flex min-h-0 flex-col bg-[var(--ps-bg)] text-[color:var(--ps-ink)]">
      <AnimatePresence>
        {isWormholeAnimating && (
          <motion.div
            key={`wormhole-${wormholeBurstCount}`}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.2, ease: 'easeOut' }}
            className="pointer-events-none absolute inset-0 z-40 overflow-hidden"
          >
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: [0.04, 0.12, 0.26, 0.08] }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.46, ease: 'easeOut' }}
              className="absolute inset-0 bg-[var(--ps-bg)] opacity-25"
            />
            <div className="absolute left-1/2 top-1/2 h-24 w-24 -translate-x-1/2 -translate-y-1/2">
              <motion.div
                initial={{ scale: 0.18, opacity: 0.95 }}
                animate={{ scale: 8.2, opacity: 0 }}
                transition={{ duration: 0.46, ease: [0.16, 1, 0.3, 1] }}
                className="wormhole-vortex-shell absolute inset-0 rounded-full"
              />
              <motion.div
                initial={{ scale: 0.34, opacity: 0.88 }}
                animate={{ scale: 5.9, opacity: 0 }}
                transition={{ duration: 0.42, ease: [0.16, 1, 0.3, 1], delay: 0.03 }}
                className="wormhole-vortex-ring absolute inset-[10px] rounded-full"
              />
              <motion.div
                initial={{ scale: 0.58, opacity: 0.78 }}
                animate={{ scale: 4.6, opacity: 0 }}
                transition={{ duration: 0.36, ease: [0.16, 1, 0.3, 1], delay: 0.06 }}
                className="absolute inset-[22px] rounded-full bg-[var(--ps-wormhole-bg)]"
              />
            </div>
          </motion.div>
        )}
      </AnimatePresence>
      {/* Prototype In-Shell Player Header */}
      <div className="mx-auto w-full max-w-[1160px] px-4 sm:px-6 lg:px-10 pt-6 lg:pt-9">
        <div className="flex flex-wrap items-end justify-between gap-3 border-b border-[var(--ps-border)] pb-3">
          <div className="flex items-center gap-2.5">
            <button onClick={onBack} aria-label="收起播放器" className="ps-btn-ghost w-8.5 h-8.5 p-0">
              <ChevronDown className="size-5" />
            </button>
            <h1 className="font-display text-[24px] font-semibold tracking-tight text-[var(--ps-ink)]">
              伴读与织锦音频
            </h1>
          </div>
          <div className="flex items-center gap-3">
            <span className="ps-tag bg-[var(--ps-warm-soft)] text-[color:var(--ps-warm-ink)]">
              {currentAudioKind === 'mind_sync' ? '思想织锦双人回顾' : '单篇 AI 伴读'}
            </span>
            <div className="relative flex items-center" ref={menuContainerRef}>
              <button
                onClick={() => setIsMenuOpen((open) => !open)}
                aria-label="音频缓存选项"
                aria-expanded={isMenuOpen}
                className="ps-btn-ghost w-8.5 h-8.5 p-0"
              >
                <MoreHorizontal className="size-5" />
              </button>
            </div>
          </div>
        </div>
      </div>

      <main className="mx-auto grid w-full max-w-[1160px] flex-1 min-h-0 grid-cols-1 lg:grid-cols-12 items-start gap-6 px-4 sm:px-6 lg:px-10 py-6">
        <section className="lg:col-span-5 ps-card p-6 sm:p-7 space-y-6">
          <img
            className="ps-artwork-adaptive w-full max-w-[300px] mx-auto aspect-square rounded-[18px] object-cover shadow-[var(--ps-shadow-md)]"
            src={getArtworkPath(aesthetic, currentAudioKind === 'mind_sync' ? 'mindsyncCover' : 'audioCover')}
            alt={currentAudioTitle}
          />
          <div aria-hidden="true" className="flex h-5 items-center justify-center gap-1">
            {waveformBars.map((bar, i) => (
              <div
                key={i}
                className={cn(
                  "w-1 rounded-full bg-[var(--ps-accent)] opacity-70",
                  !isIdle && "animate-waveform"
                )}
                style={{
                  minHeight: '4px',
                  height: isIdle ? '4px' : '20%',
                  animationDuration: bar.duration,
                  animationDelay: bar.delay,
                  animationPlayState: playState,
                  '--max-height': bar.maxHeight
                } as CSSProperties}
              />
            ))}
          </div>

          <div className="text-center space-y-1.5">
            <h2 className="font-display text-[20px] sm:text-[22px] font-semibold leading-[1.3] line-clamp-2 [overflow-wrap:anywhere] text-[var(--ps-ink)]">
              <MathRichText text={currentAudioTitle} inline compact />
            </h2>
            {isAudioCachedLocally && (
              <p className="inline-flex items-center gap-1 text-[11.5px] text-[var(--ps-success)] pt-0.5">
                <Check className="w-3 h-3" /> 已缓存本机（离线可听）
              </p>
            )}
          </div>

          <div className="space-y-4">
            {/* Progress Bar */}
            <div className="space-y-1.5">
              <div className="relative h-7 flex items-center rounded-sm focus-within:outline">
                <div className="absolute top-1/2 h-1.5 w-full -translate-y-1/2 rounded-full bg-[var(--ps-border-strong)]" />
                <div
                  className="absolute left-0 top-1/2 h-1.5 -translate-y-1/2 rounded-full bg-[var(--ps-accent)]"
                  style={{ width: `${Math.min(100, (displayCurrentTime / safeDuration) * 100)}%` }}
                />
                <div
                  className="absolute top-1/2 -ml-1.5 size-3 -translate-y-1/2 rounded-full bg-[var(--ps-accent)]"
                  style={{ left: `${Math.min(100, (displayCurrentTime / safeDuration) * 100)}%` }}
                />
                <input
                  type="range" aria-label="播放进度"
                  min="0"
                  max={effectiveDuration || 100}
                  step="0.1"
                  value={displayCurrentTime}
                  onChange={(e) => {
                    const newTime = Number(e.target.value);
                    setIsUserScrolling(false);
                    seekTo(newTime);
                    syncTime(newTime);
                  }}
                  className="absolute inset-0 w-full h-full opacity-0 cursor-pointer z-10"
                />
              </div>
              <div className="flex justify-between font-mono-data tabular-nums text-[12px] text-[color:var(--ps-ink-muted)]">
                <span>{formatTime(displayCurrentTime)}</span>
                <span>{formatTime(effectiveDuration)}</span>
              </div>
            </div>

            {audioError && (
              <p role="alert" className="text-center text-xs text-[color:var(--ps-danger)]">
                {audioError}
              </p>
            )}

            {/* Transport */}
            <div className="flex items-center justify-center gap-4">
              <button
                onClick={() => {
                  const newTime = Math.max(0, currentTime - 15);
                  seekTo(newTime);
                  syncTime(newTime);
                }}
                aria-label="后退 15 秒"
                className="grid place-items-center w-11 h-11 rounded-full border border-[var(--ps-border)] text-[var(--ps-ink-secondary)] hover:text-[var(--ps-ink)] hover:border-[var(--ps-border-strong)] transition-colors"
              >
                <RotateCcw className="w-4 h-4" />
              </button>

              <motion.button
                whileTap={{ scale: 0.92 }}
                aria-label={isPlaying ? "暂停" : "播放"}
                onClick={togglePlay}
                className="grid place-items-center w-14 h-14 rounded-full bg-[var(--ps-accent)] text-[var(--ps-accent-ink)] hover:bg-[var(--ps-accent-hover)] transition-colors shadow-[var(--ps-shadow-sm)]"
              >
                {isPlaying ? (
                  <Pause className="w-6 h-6 fill-current" />
                ) : (
                  <Play className="w-6 h-6 fill-current ml-0.5" />
                )}
              </motion.button>

              <button
                onClick={() => {
                  const newTime = Math.min(effectiveDuration || currentTime + 15, currentTime + 15);
                  seekTo(newTime);
                  syncTime(newTime);
                }}
                aria-label="前进 15 秒"
                className="grid place-items-center w-11 h-11 rounded-full border border-[var(--ps-border)] text-[var(--ps-ink-secondary)] hover:text-[var(--ps-ink)] hover:border-[var(--ps-border-strong)] transition-colors"
              >
                <RotateCw className="w-4 h-4" />
              </button>
            </div>

            <div className="flex items-center justify-center pt-2 border-t border-[var(--ps-border)]">
              <PodcastPicker
                compact
                label="播放倍速"
                value={String(playbackRate)}
                options={speedOptions}
                onChange={value => updateTtsPreferences({ playbackRate: Number(value) })}
              />
            </div>
          </div>
        </section>

        <section className="relative lg:col-span-7 ps-card flex min-h-[320px] max-h-[72dvh] min-w-0 flex-col overflow-hidden">
          <div className="flex items-center justify-between gap-2 border-b border-[var(--ps-border)] px-5 py-3">
            <h2 className="font-display font-semibold">同步文稿</h2>
            {transcript.some((item) => Boolean(resolveTranscriptJumpTarget(item))) && (
              <span className="text-[11.5px] text-[color:var(--ps-ink-muted)]">
                单击定位 · 双击或点右侧回跳原文
              </span>
            )}
          </div>
          <div
            ref={transcriptContainerRef}
            onScroll={handleScroll}
            onWheel={markUserScrolling}
            onTouchStart={markUserScrolling}
            onPointerDown={(e) => {
              if (e.target === e.currentTarget) markUserScrolling();
            }}
            className="relative min-h-0 flex-1 overflow-y-auto px-2 sm:px-4"
          >
            <div className="transcript-list flex flex-col gap-2 py-5">
              {transcript.map((item) => {
                const isActive = item.id === centeredId;
                const jumpTarget = resolveTranscriptJumpTarget(item);
                return (
                  <div
                    key={item.id}
                    ref={isActive ? activeItemRef : null}
                    aria-current={isActive ? 'true' : undefined}
                    onClick={() => void handleTranscriptTap(item)}
                    className={cn(
                      "cursor-pointer rounded-[var(--ps-radius-panel)] p-4 transition-colors",
                      isActive ? "bg-[var(--ps-accent-soft)] text-[color:var(--ps-ink)]" : "text-[color:var(--ps-ink-secondary)] hover:bg-[var(--ps-surface-tint)]"
                    )}
                  >
                    <div className="mb-2 flex items-center justify-between gap-2">
                      <div className={cn(
                        "text-[10px] font-bold uppercase tracking-wider",
                        isActive ? "text-[color:var(--ps-accent)]" : "text-[color:var(--ps-ink-muted)]"
                      )}>
                        {item.speaker}{item.voice ? ` · ${item.voice}` : ''}
                      </div>
                      {jumpTarget && (
                        <button
                          type="button"
                          aria-label="回跳原文段落"
                          onClick={(e) => {
                            e.stopPropagation();
                            void jumpToTranscriptSource(item);
                          }}
                          className={cn(
                            "inline-flex shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium transition-colors",
                            isActive
                              ? "border-[var(--ps-accent)]/30 bg-[var(--ps-surface)] text-[color:var(--ps-accent)] hover:bg-[var(--ps-surface-raised)]"
                              : "border-[var(--ps-border)] text-[color:var(--ps-ink-muted)] hover:border-[var(--ps-accent)]/40 hover:text-[color:var(--ps-accent)]",
                          )}
                        >
                          <span>回跳原文</span>
                          <ArrowUpRight className="size-3" />
                        </button>
                      )}
                    </div>
                    <p className="font-display text-base leading-relaxed sm:text-lg">
                      <MathRichText
                        text={currentAudioKind === 'mind_sync' ? sanitizeTranscriptDisplayText(item.text) : item.text}
                        inline
                        compact
                      />
                    </p>
                    {showTranscriptDebugHints && isActive && (
                      <div className="mt-3">
                        <div className="h-1 overflow-hidden rounded-full bg-[var(--ps-border)]">
                          <motion.div
                            className="h-full bg-[var(--ps-accent)]"
                            animate={{ width: `${getSegmentProgress(item.startTime, item.endTime) * 100}%` }}
                            transition={{ duration: 0.12, ease: 'linear' }}
                          />
                        </div>
                        <div className="mt-1 flex justify-between text-[10px] text-[color:var(--ps-ink-muted)]">
                          <span>句级近似</span>
                          <span>{Math.max(1, item.speechUnits || 1)} 段节奏单元</span>
                        </div>
                      </div>
                    )}
                    {showTranscriptDebugHints && currentAudioKind === 'document' && typeof item.sourceParagraphIndex === 'number' && (
                      <div
                        className={cn(
                          "mt-3 text-[10px] uppercase tracking-[0.22em] transition-opacity duration-300",
                          isActive ? "text-[color:var(--ps-accent)]" : "text-[color:var(--ps-ink-muted)]",
                          isWormholeAnimating && "opacity-0",
                        )}
                      >
                        Wormhole Ready
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
            <div aria-hidden="true" className="transcript-tail h-24" />
          </div>
          {isUserScrolling && transcript.length > 0 && (
            <button
              type="button"
              onClick={() => setIsUserScrolling(false)}
              className="ps-btn-primary absolute bottom-4 left-1/2 z-20 -translate-x-1/2 rounded-full! px-4 py-2 text-xs shadow-[var(--ps-shadow-md)]"
            >
              回到当前播放段落
            </button>
          )}
          {jumpNotice && (
            <div
              role="status"
              className="pointer-events-none absolute top-14 left-1/2 z-30 -translate-x-1/2 whitespace-nowrap rounded-full border border-[var(--ps-border-strong)] bg-[var(--ps-surface-raised)] px-4 py-2 text-xs font-medium text-[color:var(--ps-ink)] shadow-[var(--ps-shadow-md)]"
            >
              {jumpNotice}
            </div>
          )}
        </section>
      </main>

      {playerRootRef.current
        ? createPortal(
            <AnimatePresence>
              {isMenuOpen && (
                <motion.div
                  ref={menuPanelRef}
                  initial={{ opacity: 0, y: -6, scale: 0.98 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0, y: -6, scale: 0.98 }}
                  transition={{ duration: 0.16, ease: 'easeOut' }}
                  className="ps-card-elevated absolute right-4 top-14 z-[70] min-w-[180px] p-2"
                >
                  {!isAudioCachedLocally && (
                    <button
                      onClick={() => void handleDownloadToLocal()}
                      disabled={isAudioActionPending || !audioUrl || audioUrl.startsWith('blob:')}
                      className={cn(
                        'ps-btn-ghost w-full px-3 py-2.5 text-sm',
                        (isAudioActionPending || !audioUrl || audioUrl.startsWith('blob:')) &&
                          'cursor-not-allowed opacity-50',
                      )}
                    >
                      <Download className="h-4 w-4" />
                      <span>{isAudioActionPending ? '下载中...' : '下载到本地'}</span>
                    </button>
                  )}
                  {isAudioCachedLocally && (
                    <div
                      className="flex items-center gap-3 px-3 py-2.5 text-sm text-[color:var(--ps-success)]"
                    >
                      <Check className="h-4 w-4" />
                      <span>已缓存到本机</span>
                    </div>
                  )}
                  {isAudioCachedLocally && (
                    <button
                      onClick={() => void handleDeleteLocalAudio()}
                      disabled={isAudioActionPending}
                      className={cn(
                        'mt-1 flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-sm text-[color:var(--ps-danger)] hover:bg-[var(--ps-danger-soft)]',
                        isAudioActionPending && 'cursor-not-allowed opacity-50',
                      )}
                    >
                      <Trash2 className="h-4 w-4" />
                      <span>删除本地音频缓存</span>
                    </button>
                  )}
                </motion.div>
              )}
            </AnimatePresence>,
            playerRootRef.current,
          )
        : null}
    </div>
  );
}
