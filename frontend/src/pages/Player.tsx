import { useShallow } from 'zustand/react/shallow';
import { podcastOwner } from '../lib/podcastBackend';
import { AnimatePresence, motion } from 'motion/react';
import { PodcastPicker, speedOptions } from '../components/PodcastPicker';
import { Check, ChevronDown, Download, MoreHorizontal, Play, Pause, RotateCcw, RotateCw, Trash2 } from 'lucide-react';
import { useState, useEffect, useLayoutEffect, useRef, useCallback } from 'react';
import type { CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { useAppStore } from '../store/useAppStore';
import { triggerMediumHaptic } from '../lib/haptics';
import { cn } from '../lib/utils';
import { MathRichText } from '../components/MathRichText';
import type { AppView } from '../lib/navigation';
import { updateMindSyncProgress } from '../api/mindSync';
import { updateDocumentPodcastProgress } from '../api/documentPodcast';
import { cacheAudioFile, isAudioCached, removeCachedAudio } from '../offline/audioCache';

export default function Player({
  onNavigate,
  onBack,
}: {
  onNavigate: (view: AppView) => void;
  onBack: () => void;
}) {
  const {
    theme,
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
    theme: state.theme,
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
  const isDarkMode = theme === 'dark';
  const DOUBLE_TAP_THRESHOLD_MS = 280;
  const AUTO_CENTER_SUPPRESS_MS = 640;
  const WORMHOLE_TRANSITION_MS = 460;
  const showTranscriptDebugHints = import.meta.env.DEV;

  const transcriptDuration = transcript.length > 0 ? transcript[transcript.length - 1].endTime : 0;
  const effectiveDuration = duration > 0 ? duration : transcriptDuration;
  const safeDuration = effectiveDuration > 0 ? effectiveDuration : 1;
  const displayCurrentTime = Math.min(currentTime, effectiveDuration || 0);

  const formatTime = (time: number) => {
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
  const scrollTimeoutRef = useRef<number | null>(null);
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
    currentAudioKind === 'document' && currentAudioDocumentId ? (currentAudioCacheOwnerId || podcastOwner(currentAudioDocumentId)) : currentMindSyncArchiveId;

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
      await updateMindSyncProgress(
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
      !state.currentReadingDocument?.id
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
      await updateDocumentPodcastProgress(
        state.currentReadingDocument.id,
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
      if (currentAudioKind === 'mind_sync') {
        persistProgress({ keepalive: true });
      } else if (currentAudioKind === 'document') {
        persistDocumentProgress({ keepalive: true });
      }
    };
  }, [currentAudioKind, persistProgress, persistDocumentProgress]);

  const handleScroll = () => {
    if (!isUserScrolling) return; // Only trigger if user initiated
    
    if (scrollTimeoutRef.current) {
      window.clearTimeout(scrollTimeoutRef.current);
    }
    
    scrollTimeoutRef.current = window.setTimeout(() => {
      setIsUserScrolling(false);
    }, 3000);
  };

  const handleTouchStart = () => {
    setIsUserScrolling(true);
    if (scrollTimeoutRef.current) {
      window.clearTimeout(scrollTimeoutRef.current);
    }
  };

  const centeredId = activeTranscriptId ?? transcript[0]?.id;
  const hasCentered = useRef(false);
  useLayoutEffect(() => {
    const container = transcriptContainerRef.current;
    const item = activeItemRef.current;
    if (isUserScrolling || !container || !item) return;

    const center = () => {
      const bounds = item.getBoundingClientRect();
      const pane = container.getBoundingClientRect();
      const landscape = window.matchMedia('(min-width: 1000px) and (orientation: landscape)').matches;
      const targetY = landscape ? window.innerHeight * 0.48 : pane.top + pane.height / 2;
      const offset = bounds.top + bounds.height / 2 - targetY;
      container.scrollTo({ top: container.scrollTop + offset, behavior: hasCentered.current ? 'smooth' : 'instant' });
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

  const handleTranscriptTap = async (item: typeof transcript[number]) => {
    if (currentAudioKind !== 'document') {
      replayTranscriptItem(item);
      return;
    }

    const targetDocId = item.sourceDocId || currentReadingDocument?.id || null;
    const targetParagraphId = item.sourceParagraphId || null;
    const targetParagraphIndex =
      typeof item.sourceParagraphIndex === 'number' ? item.sourceParagraphIndex : null;
    if (!targetDocId || (targetParagraphIndex === null && !targetParagraphId)) {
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
    if (isWormholeAnimating) {
      return;
    }
    const targetDocument =
      (currentReadingDocument?.id === targetDocId
        ? currentReadingDocument
        : documents.find((doc) => doc.id === targetDocId)) || null;

    if (!targetDocument) {
      console.warn('[Wormhole] Target document not found in store', targetDocId);
      return;
    }

    const detailedDocument = await ensureDocumentDetail(targetDocument);
    if (!detailedDocument) {
      console.warn('[Wormhole] Target document detail not available', targetDocId);
      return;
    }

    setCurrentReadingDocument(detailedDocument);
    setPendingWormholeTarget({
      docId: targetDocId,
      paragraphId: targetParagraphId,
      paragraphIndex: Math.max(0, targetParagraphIndex ?? 0),
      transcriptId: item.id,
      triggeredAt: now,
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
        transcript: currentAudioKind === 'document'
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

  return (
    <div ref={playerRootRef} className={cn(
      "player-layout relative h-screen flex flex-col font-sans transition-colors duration-700 overflow-hidden",
      isDarkMode ? "bg-[#151518] text-[#E0E0E0]" : "bg-[#F9F8F6] text-[#2C2C2C]"
    )}>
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
              className={cn(
                "absolute inset-0 backdrop-blur-[2px]",
                isDarkMode ? "bg-[#151518]/20" : "bg-[#F9F8F6]/24",
              )}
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
                className={cn(
                  "absolute inset-[22px] rounded-full",
                  isDarkMode ? "bg-[#D6BCFA]/30" : "bg-[#6B46C1]/22",
                )}
              />
            </div>
          </motion.div>
        )}
      </AnimatePresence>
      {/* Top Header (Fixed) */}
      <header className="relative z-[60] flex flex-shrink-0 items-center justify-between p-6">
        <button onClick={onBack} className={cn("p-2 -ml-2 rounded-full transition-colors", isDarkMode ? "hover:bg-white/10" : "hover:bg-black/5")}>
          <ChevronDown className={cn("w-6 h-6", isDarkMode ? "text-gray-300" : "text-gray-600")} />
        </button>
        <div className="absolute left-1/2 -translate-x-1/2 text-center">
          <span className={cn("text-[10px] font-bold uppercase tracking-[0.2em]", isDarkMode ? "text-gray-500" : "text-gray-400")}>AUDIO DIGEST</span>
        </div>
        <div className="relative flex items-center gap-2" ref={menuContainerRef}>

          <button
            onClick={() => setIsMenuOpen((open) => !open)}
            className={cn("p-2 -mr-2 rounded-full transition-colors", isDarkMode ? "hover:bg-white/10" : "hover:bg-black/5")}
          >
            <MoreHorizontal className={cn("w-6 h-6", isDarkMode ? "text-gray-300" : "text-gray-600")} />
          </button>
        </div>
      </header>

      {/* Center Carousel (Sliding Area) */}
      <main className="player-panes flex-1 overflow-x-auto overflow-y-hidden snap-x snap-mandatory hide-scrollbar flex">
        
        {/* Pane 1: Waveform View */}
        <section className="min-w-full h-full snap-center flex flex-col items-center justify-center px-8 relative">
          {/* Zen Waveform */}
          <div className="flex items-center justify-center gap-2.5 h-32 mb-12">
            {waveformBars.map((bar, i) => (
              <div
                key={i}
                className={cn(
                  "w-2.5 rounded-full transition-colors duration-700",
                  isDarkMode ? "bg-indigo-900/40" : "bg-indigo-100",
                  !isIdle && "animate-waveform"
                )}
                style={{ 
                  minHeight: '12px',
                  height: isIdle ? '12px' : '20%',
                  animationDuration: bar.duration,
                  animationDelay: bar.delay,
                  animationPlayState: playState,
                  '--max-height': bar.maxHeight
                } as CSSProperties}
              />
            ))}
          </div>

          {/* Meta Info */}
          <div className="w-full flex flex-col items-center text-center mt-12">
            <h1 className={cn("text-2xl font-bold leading-tight line-clamp-2 mb-5 transition-colors duration-700", isDarkMode ? "text-gray-100" : "text-gray-900")}>
              <MathRichText text={currentMindSyncTheme || '端侧大模型部署白皮书'} inline compact />
            </h1>
            <div className={cn("px-3.5 py-1.5 rounded-full text-[11px] font-medium border transition-colors duration-700", isDarkMode ? "bg-gray-800/50 border-gray-700 text-gray-400" : "bg-white/50 border-gray-200 text-gray-500")}>
              {currentMindSyncArchiveId ? '思想织锦双人回顾' : 'AI 伴读双人对谈'}
            </div>
          </div>
        </section>

        {/* Pane 2: Transcript View */}
        <section className="min-w-full h-full snap-center relative flex flex-col">
          {/* Top Blur Mask */}
          <div className={cn(
            "absolute top-0 left-0 right-0 h-24 z-10 pointer-events-none bg-gradient-to-b",
            isDarkMode ? "from-[#151518] to-transparent" : "from-[#F9F8F6] to-transparent"
          )} />
          
          <div 
            ref={transcriptContainerRef}
            onScroll={handleScroll}
            onTouchStart={handleTouchStart}
            onTouchEnd={handleScroll}
            className="flex-1 overflow-y-auto hide-scrollbar px-6 relative"
          >
            {/* Top Spacer */}
            <div aria-hidden="true" className="h-1/2" />
            
            <div className="transcript-list flex flex-col gap-6">
              {showTranscriptDebugHints && currentAudioKind === 'document' && (
                <div className="px-1">
                  <div
                    className={cn(
                      "inline-flex items-center rounded-full border px-3 py-1 text-[11px] tracking-[0.16em] uppercase backdrop-blur-xl transition-opacity duration-300",
                      isDarkMode
                        ? "border-[#6B46C1]/18 bg-[#2D1B4E]/24 text-[#C4B5FD]"
                        : "border-[#6B46C1]/14 bg-[#F4F0FF]/72 text-[#6B46C1]",
                      isWormholeAnimating && "opacity-0",
                    )}
                  >
                    单击定位 / 双击回跳原文
                  </div>
                </div>
              )}
              {transcript.map((item) => {
                const isActive = item.id === centeredId;
                return (
                  <div 
                    key={item.id}
                    ref={isActive ? activeItemRef : null}
                    aria-current={isActive ? 'true' : undefined}
                    onClick={() => void handleTranscriptTap(item)}
                    className={cn(
                      "p-5 rounded-3xl transition-all duration-500 cursor-pointer",
                      isActive 
                        ? (isDarkMode ? "bg-white/10 scale-100 opacity-100" : "bg-black/5 scale-100 opacity-100")
                        : "scale-95 opacity-40 hover:opacity-60"
                    )}
                  >
                    <div className={cn(
                      "text-[10px] font-bold uppercase tracking-wider mb-2",
                      isActive ? (isDarkMode ? "text-[#D6BCFA]" : "text-[#6B46C1]") : (isDarkMode ? "text-gray-500" : "text-gray-400")
                    )}>
                      {item.speaker}{item.voice ? ` · ${item.voice}` : ''}
                    </div>
                    <p className={cn(
                      "text-[17px] leading-relaxed font-serif transition-colors duration-500",
                      isActive ? (isDarkMode ? "text-gray-100" : "text-gray-900") : (isDarkMode ? "text-gray-400" : "text-gray-500")
                    )}>
                      <MathRichText text={item.text} inline compact />
                    </p>
                    {showTranscriptDebugHints && isActive && (
                      <div className="mt-3">
                        <div className={cn(
                          "h-1.5 w-full overflow-hidden rounded-full",
                          isDarkMode ? "bg-white/8" : "bg-black/6",
                        )}>
                          <motion.div
                            className={cn(
                              "h-full rounded-full",
                              isDarkMode ? "bg-[#C4B5FD]" : "bg-[#6B46C1]",
                            )}
                            animate={{ width: `${getSegmentProgress(item.startTime, item.endTime) * 100}%` }}
                            transition={{ duration: 0.12, ease: 'linear' }}
                          />
                        </div>
                        <div className={cn(
                          "mt-1 flex items-center justify-between text-[10px] tracking-[0.16em] uppercase",
                          isDarkMode ? "text-gray-500" : "text-gray-400",
                        )}>
                          <span>句级近似</span>
                          <span>{Math.max(1, item.speechUnits || 1)} 段节奏单元</span>
                        </div>
                      </div>
                    )}
                    {showTranscriptDebugHints && currentAudioKind === 'document' && typeof item.sourceParagraphIndex === 'number' && (
                      <div
                        className={cn(
                          "mt-3 text-[10px] uppercase tracking-[0.22em] transition-opacity duration-300",
                          isActive
                            ? (isDarkMode ? "text-[#C4B5FD]" : "text-[#6B46C1]")
                            : (isDarkMode ? "text-gray-500" : "text-gray-400"),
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
            <div aria-hidden="true" className="transcript-tail h-1/2" />
          </div>

          {/* Bottom Blur Mask */}
          <div className={cn(
            "absolute bottom-0 left-0 right-0 h-24 z-10 pointer-events-none bg-gradient-to-t",
            isDarkMode ? "from-[#151518] to-transparent" : "from-[#F9F8F6] to-transparent"
          )} />
        </section>
      </main>

      {/* Bottom Controls (Fixed) */}
      <footer className={cn(
        "flex-shrink-0 pb-12 pt-6 px-8 w-full z-20 backdrop-blur-xl transition-colors duration-700",
        isDarkMode ? "bg-[#151518]/80" : "bg-[#F9F8F6]/80"
      )}>
        <div className="max-w-md mx-auto">
          {/* Progress Bar */}
          <div className="flex items-center gap-4 mb-8">
            <span className={cn("text-[10px] font-mono tracking-wider", isDarkMode ? "text-gray-500" : "text-gray-400")}>
              {formatTime(displayCurrentTime)}
            </span>
            
            <div className="flex-1 relative w-full h-1.5 group cursor-pointer">
              {/* 底层背景 (Track) */}
              <div className={cn("absolute top-1/2 -translate-y-1/2 w-full h-1 rounded-full", isDarkMode ? "bg-gray-800" : "bg-gray-200")} />
              
              {/* 已播放进度 (Fill) */}
              <div 
                className={cn("absolute left-0 top-1/2 -translate-y-1/2 h-1 rounded-full transition-colors duration-700", isDarkMode ? "bg-white" : "bg-gray-900")} 
                style={{ width: `${Math.min(100, (displayCurrentTime / safeDuration) * 100)}%` }}
              />
              
              {/* 悬停/拖拽指示器 (Thumb) */}
              <div 
                className={cn("absolute top-1/2 -translate-y-1/2 w-3 h-3 rounded-full opacity-0 group-hover:opacity-100 group-active:opacity-100 transition-opacity duration-200 -ml-1.5", isDarkMode ? "bg-white" : "bg-gray-900")} 
                style={{ left: `${Math.min(100, (displayCurrentTime / safeDuration) * 100)}%` }}
              />
              
              {/* 原生触控层 (Invisible Input) */}
              <input 
                type="range" 
                min="0" 
                max={effectiveDuration || 100} 
                step="0.1" 
                value={displayCurrentTime} 
                onChange={(e) => {
                  const newTime = Number(e.target.value);
                  seekTo(newTime);
                  syncTime(newTime);
                }} 
                className="absolute inset-0 w-full h-full opacity-0 cursor-pointer z-10" 
              />
            </div>

            <span className={cn("text-[10px] font-mono tracking-wider", isDarkMode ? "text-gray-500" : "text-gray-400")}>
              {formatTime(effectiveDuration)}
            </span>
          </div>

          {/* Buttons */}
          {audioError && (
            <p role="alert" className="mb-3 text-center text-xs text-rose-500">
              {audioError}
            </p>
          )}
          <div className="relative flex items-center justify-center gap-[clamp(0.5rem,4vw,3rem)]">
            <button 
              onClick={() => {
                const newTime = Math.max(0, currentTime - 15);
                seekTo(newTime);
                syncTime(newTime);
              }}
              className={cn("transition-colors", isDarkMode ? "text-gray-400 hover:text-white" : "text-gray-500 hover:text-gray-900")}
            >
              <RotateCcw className="w-6 h-6 stroke-[1.5]" />
            </button>
            
            <motion.button 
              whileTap={{ scale: 0.9 }}
              aria-label={isPlaying ? "暂停" : "播放"}
              onClick={togglePlay}
              className={cn("w-20 h-20 rounded-full flex items-center justify-center shadow-lg transition-colors duration-700", isDarkMode ? "bg-white text-black" : "bg-black text-white")}
            >
              {isPlaying ? (
                <Pause className="w-8 h-8 fill-current" />
              ) : (
                <Play className="w-8 h-8 fill-current ml-1" />
              )}
            </motion.button>
            
            <button 
              onClick={() => {
                const newTime = Math.min(effectiveDuration || currentTime + 15, currentTime + 15);
                seekTo(newTime);
                syncTime(newTime);
              }}
              className={cn("transition-colors", isDarkMode ? "text-gray-400 hover:text-white" : "text-gray-500 hover:text-gray-900")}
            >
              <RotateCw className="w-6 h-6 stroke-[1.5]" />
            </button>
            <div className="absolute right-0">
              <PodcastPicker compact label="播放倍速" value={String(playbackRate)} options={speedOptions}
                onChange={value => updateTtsPreferences({ playbackRate: Number(value) })} />
            </div>
          </div>
        </div>
      </footer>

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
                  className={cn(
                    'absolute right-6 top-[72px] z-[70] min-w-[180px] rounded-2xl border p-2 shadow-2xl backdrop-blur-2xl',
                    isDarkMode ? 'border-white/10 bg-[#1C1C1E]/95' : 'border-black/8 bg-white/95',
                  )}
                >
                  {!isAudioCachedLocally && (
                    <button
                      onClick={() => void handleDownloadToLocal()}
                      disabled={isAudioActionPending || !audioUrl || audioUrl.startsWith('blob:')}
                      className={cn(
                        'flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left text-sm transition-colors',
                        isDarkMode ? 'text-gray-100 hover:bg-white/8' : 'text-gray-800 hover:bg-black/4',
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
                      className={cn(
                        'flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm',
                        isDarkMode ? 'text-emerald-200' : 'text-emerald-700',
                      )}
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
                        'mt-1 flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left text-sm transition-colors',
                        isDarkMode ? 'text-red-200 hover:bg-red-500/10' : 'text-red-700 hover:bg-red-50',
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
