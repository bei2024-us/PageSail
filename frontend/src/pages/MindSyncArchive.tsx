import { useShallow } from 'zustand/react/shallow';
import { motion } from 'motion/react';
import { AlertCircle, ArrowLeft, Play, Sparkles, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAppStore } from '../store/useAppStore';
import { cn } from '../lib/utils';
import type { AppView } from '../lib/navigation';
import {
  autoTriggerMindSyncIfNeeded,
  deleteMindSyncArchive,
  fetchMindSyncArchives,
  retryMindSyncArchive,
  triggerMindSync,
} from '../api/mindSync';
import {
  isAudioCached,
  listCachedAudioRecords,
  removeCachedAudio,
  resolveArchiveAudio,
  updateCachedAudioMetadata,
} from '../offline/audioCache';
import type { MindSyncArchiveItem } from '../types/mindSync';
import type { TranscriptItem } from '../store/useAppStore';
import StatusCard from '../components/StatusCard';
import { isMindSyncArchiveRead, markMindSyncArchiveRead } from '../offline/mindSyncReadState';
import { finishMindSyncAutoCheck, reserveMindSyncAutoCheck } from '../offline/mindSyncAutoCheck';
import { shouldPollMindSyncArchives } from '../lib/mindSyncPolling';

const buildFallbackTranscript = (theme: string): TranscriptItem[] => [
  {
    id: '1',
    speaker: '主持人A',
    text: `这里是本期思想织锦：${theme}。`,
    startTime: 0,
    endTime: 8,
  },
  {
    id: '2',
    speaker: '主持人B',
    text: '音频正文已开始播放，当前文稿为占位文本，后续会接入真实转录。',
    startTime: 8,
    endTime: 20,
  },
];

const buildTranscriptFromScript = (scriptText: string, theme: string): TranscriptItem[] => {
  const normalized = scriptText.trim();
  if (!normalized) {
    return buildFallbackTranscript(theme);
  }

  const segments = normalized
    .split(/(?=主持人[AB]：)/g)
    .map((item) => item.trim())
    .filter(Boolean);

  if (segments.length === 0) {
    return buildFallbackTranscript(theme);
  }

  return segments.map((segment, index) => {
    const match = segment.match(/^主持人([AB])：(.+)$/);
    const speaker = match ? `主持人${match[1]}` : '主持人';
    const text = match ? match[2].trim() : segment;
    const startTime = index * 8;
    return {
      id: String(index + 1),
      speaker,
      text,
      startTime,
      endTime: startTime + 8,
    };
  });
};

const getMonthLabel = (iso: string) =>
  new Date(iso).toLocaleString('en-US', { month: 'long', year: 'numeric' }).toUpperCase();

const getDateLabel = (iso: string) =>
  new Date(iso).toLocaleString('en-US', { month: 'short', day: '2-digit' }).toUpperCase();

const getDurationLabel = (durationSec: number) =>
  `${Math.max(1, Math.ceil((durationSec || 0) / 60))} MIN`;

const getFriendlyErrorMessage = (errorCode?: string | null): string => {
  switch (errorCode) {
    case 'MIND_SYNC_TTS_TIMEOUT':
      return '生成超时，请稍后重试。';
    case 'MIND_SYNC_TTS_AUTH':
      return '语音服务鉴权失败，请联系管理员检查配置。';
    case 'MIND_SYNC_TTS_INVALID_PARAM':
      return '语音参数异常，请稍后重试。';
    case 'MIND_SYNC_TTS_RATE_LIMIT':
      return '当前请求较多，请稍后重试。';
    case 'MIND_SYNC_TTS_NETWORK':
      return '网络连接异常，请检查网络后重试。';
    default:
      return '生成失败，请稍后重试。';
  }
};

const explainArchiveRequestError = (rawError: string): string => {
  const text = rawError.toLowerCase();
  if (text.includes('failed to fetch') || text.includes('network') || text.includes('connection')) {
    return '网络连接异常，请检查网络后重试。';
  }
  if (text.includes('timeout') || text.includes('timed out')) {
    return '请求超时，服务器响应较慢，请稍后重试。';
  }
  if (text.includes('401') || text.includes('403')) {
    return '服务鉴权异常，暂时无法拉取归档，请稍后再试。';
  }
  if (text.includes('404')) {
    return '归档服务暂不可用，请稍后重试。';
  }
  if (text.includes('429')) {
    return '当前请求较多，请稍后再试。';
  }
  if (text.includes('500') || text.includes('502') || text.includes('503') || text.includes('504')) {
    return '服务器暂时异常，正在恢复中，请稍后重试。';
  }
  return '归档请求失败，请稍后重试。';
};

const POLL_INTERVAL_MS = 5000;
const PAGE_SIZE = 10;
const RESUME_RESTART_THRESHOLD_SEC = 2;
const SHOW_MIND_SYNC_DEBUG_STATUS = import.meta.env.DEV;

const buildArchiveFromCacheRecord = (record: Awaited<ReturnType<typeof listCachedAudioRecords>>[number]): MindSyncArchiveItem => ({
  archive_id: record.ownerId,
  device_uuid: 'local-cache',
  theme: record.theme || record.title || '已下载思想织锦',
  status: 'ready',
  audio_url: record.remoteUrl,
  script_text: record.scriptText || '',
  error_code: null,
  error_message: null,
  source_doc_ids: record.sourceDocIds || [],
  progress_sec: 0,
  duration_sec: record.durationSec ?? 0,
  created_at: record.cachedAt,
});

export default function MindSyncArchive({
  onNavigate,
  onBack,
}: {
  onNavigate: (view: AppView) => void;
  onBack: () => void;
}) {
  const {
    theme,
    setAudioData,
    seekTo,
    ttsPreferences,
    currentAudioKind,
    currentMindSyncArchiveId,
    clearAudio,
  } = useAppStore(useShallow((state) => ({
    theme: state.theme,
    setAudioData: state.setAudioData,
    seekTo: state.seekTo,
    ttsPreferences: state.ttsPreferences,
    currentAudioKind: state.currentAudioKind,
    currentMindSyncArchiveId: state.currentMindSyncArchiveId,
    clearAudio: state.clearAudio,
  })));
  const isDarkMode = theme === 'dark';
  const [archives, setArchives] = useState<MindSyncArchiveItem[]>([]);
  const archivesRef = useRef<MindSyncArchiveItem[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [isGenerating, setIsGenerating] = useState(false);
  const [retryingArchiveId, setRetryingArchiveId] = useState<string | null>(null);
  const [deletingArchiveId, setDeletingArchiveId] = useState<string | null>(null);
  const [isPolling, setIsPolling] = useState(false);
  const [hasMore, setHasMore] = useState(true);
  const [nextOffset, setNextOffset] = useState(0);
  const [lastCheckedAt, setLastCheckedAt] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [cachedArchiveIds, setCachedArchiveIds] = useState<Record<string, boolean>>({});

  useEffect(() => {
    archivesRef.current = archives;
  }, [archives]);

  useEffect(() => {
    let cancelled = false;

    const syncCacheFlags = async () => {
      const pairs = await Promise.all(
        archives.map(async (item) => [item.archive_id, await isAudioCached('mind_sync', item.archive_id)] as const),
      );

      if (!cancelled) {
        setCachedArchiveIds(Object.fromEntries(pairs));
      }
    };

    void syncCacheFlags();

    return () => {
      cancelled = true;
    };
  }, [archives]);

  const loadCachedArchives = useCallback(async (): Promise<MindSyncArchiveItem[]> => {
    const cachedRecords = await listCachedAudioRecords('mind_sync');
    const cachedList = cachedRecords.map(buildArchiveFromCacheRecord);
    setArchives(cachedList);
    setNextOffset(cachedList.length);
    setHasMore(false);
    setLastCheckedAt(cachedList.length > 0 ? '离线缓存' : null);
    setCachedArchiveIds(
      Object.fromEntries(cachedList.map((item) => [item.archive_id, true] as const)),
    );
    return cachedList;
  }, []);

  const loadInitialArchives = useCallback(async () => {
    setIsLoading(true);
    setError(null);
    try {
      const list = await fetchMindSyncArchives(PAGE_SIZE, 0);
      setArchives(list);
      await Promise.all(
        list.map((item) =>
          updateCachedAudioMetadata({
            kind: 'mind_sync',
            ownerId: item.archive_id,
            sourceDocIds: item.source_doc_ids,
          }),
        ),
      );
      setNextOffset(list.length);
      setHasMore(list.length === PAGE_SIZE);
      setLastCheckedAt(new Date().toLocaleTimeString('zh-CN', { hour12: false }));
    } catch (err) {
      const message = err instanceof Error ? err.message : '加载失败';
      if (message.includes('404')) {
        setArchives([]);
        setNextOffset(0);
        setHasMore(false);
      } else {
        const cachedList = await loadCachedArchives();
        if (cachedList.length === 0) {
          setError(message);
        }
      }
    } finally {
      setIsLoading(false);
    }
  }, [loadCachedArchives]);

  const runAutoMindSyncCheck = useCallback(async () => {
    if (!reserveMindSyncAutoCheck()) {
      return;
    }
    try {
      const result = await autoTriggerMindSyncIfNeeded();
      finishMindSyncAutoCheck(true);
      if (result.status !== 'triggered' || !result.archive) {
        console.debug('[MindSync] Auto-trigger skipped', result.reason);
        return;
      }
      setArchives((prev) => [
        result.archive as MindSyncArchiveItem,
        ...prev.filter((item) => item.archive_id !== result.archive?.archive_id),
      ]);
      setNextOffset((prev) => prev + 1);
      setHasMore(true);
    } catch (error) {
      finishMindSyncAutoCheck(false);
      console.debug('[MindSync] Auto-trigger check skipped', error);
    }
  }, []);

  const refreshLoadedArchives = useCallback(async (cancelled: () => boolean) => {
    const loaded = archivesRef.current;
    const loadedCount = loaded.length;
    if (loadedCount === 0) {
      return;
    }
    setError(null);
    try {
      const list = await fetchMindSyncArchives(Math.min(Math.max(loadedCount, PAGE_SIZE), 100), 0);
      if (cancelled() || archivesRef.current !== loaded) return;
      // Keep already loaded pages beyond the API limit; refresh pending rows there too.
      for (let offset = 100; offset < loadedCount; offset += 100) {
        const page = loaded.slice(offset, offset + 100);
        list.push(...(shouldPollMindSyncArchives(page)
          ? await fetchMindSyncArchives(page.length, offset)
          : page));
        if (cancelled() || archivesRef.current !== loaded) return;
      }
      await Promise.all(
        list.map((item) =>
          updateCachedAudioMetadata({
            kind: 'mind_sync',
            ownerId: item.archive_id,
            sourceDocIds: item.source_doc_ids,
          }),
        ),
      );
      if (cancelled() || archivesRef.current !== loaded) return;
      setArchives(list);
      setNextOffset(list.length);
      setLastCheckedAt(new Date().toLocaleTimeString('zh-CN', { hour12: false }));
    } catch (err) {
      const message = err instanceof Error ? err.message : '加载失败';
      if (!cancelled()) setError(`归档刷新失败，将自动重试：${message}`);
    }
  }, []);

  useEffect(() => {
    void (async () => {
      await loadInitialArchives();
      await runAutoMindSyncCheck();
    })();
  }, [loadInitialArchives, runAutoMindSyncCheck]);

  const shouldPoll = shouldPollMindSyncArchives(archives);
  const pollInFlight = useRef<Promise<void> | null>(null);
  useEffect(() => {
    setIsPolling(shouldPoll);
    if (!shouldPoll) return;

    let cancelled = false;
    let timer: number;
    const schedule = () => {
      if (!cancelled && shouldPollMindSyncArchives(archivesRef.current)) {
        timer = window.setTimeout(tick, POLL_INTERVAL_MS);
      }
    };
    const tick = async () => {
      if (cancelled || !shouldPollMindSyncArchives(archivesRef.current)) return;
      pollInFlight.current = refreshLoadedArchives(() => cancelled);
      await pollInFlight.current;
      pollInFlight.current = null;
      schedule();
    };
    if (pollInFlight.current) void pollInFlight.current.then(schedule);
    else schedule();
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [shouldPoll, refreshLoadedArchives]);

  const monthGroups = useMemo(() => {
    if (archives.length === 0) {
      return [];
    }
    const grouped = new Map<string, MindSyncArchiveItem[]>();
    for (const item of archives) {
      const month = getMonthLabel(item.created_at);
      const prev = grouped.get(month) || [];
      prev.push(item);
      grouped.set(month, prev);
    }
    return Array.from(grouped.entries()).map(([month, items]) => ({ month, items }));
  }, [archives]);

  const handleTrigger = async () => {
    setIsGenerating(true);
    setError(null);
    try {
      const created = await triggerMindSync({
        force_regenerate: true,
        speech_rate: ttsPreferences.speechRate,
        host_a: ttsPreferences.hostA, host_b: ttsPreferences.hostB,
      });
      setArchives((prev) => [created, ...prev.filter((item) => item.archive_id !== created.archive_id)]);
      setNextOffset((prev) => prev + 1);
      setHasMore(true);
    } catch (err) {
      const message = err instanceof Error ? err.message : '触发失败';
      setError(message);
    } finally {
      setIsGenerating(false);
    }
  };

  const handleLoadMore = async () => {
    if (isLoadingMore || !hasMore) {
      return;
    }
    setIsLoadingMore(true);
    setError(null);
    try {
      const list = await fetchMindSyncArchives(PAGE_SIZE, nextOffset);
      await Promise.all(
        list.map((item) =>
          updateCachedAudioMetadata({
            kind: 'mind_sync',
            ownerId: item.archive_id,
            sourceDocIds: item.source_doc_ids,
          }),
        ),
      );
      setArchives((prev) => {
        const seen = new Set(prev.map((item) => item.archive_id));
        const appended = list.filter((item) => !seen.has(item.archive_id));
        return [...prev, ...appended];
      });
      setNextOffset((prev) => prev + list.length);
      setHasMore(list.length === PAGE_SIZE);
      setLastCheckedAt(new Date().toLocaleTimeString('zh-CN', { hour12: false }));
    } catch (err) {
      const message = err instanceof Error ? err.message : '加载失败';
      setError(message);
    } finally {
      setIsLoadingMore(false);
    }
  };

  const handlePlayArchive = async (item: MindSyncArchiveItem) => {
    if (item.status !== 'ready') {
      return;
    }

    if (!item.audio_url && !cachedArchiveIds[item.archive_id]) {
      setError('该归档尚无可播放音频');
      return;
    }

    const savedProgress = Math.max(0, item.progress_sec || 0);
    const savedDuration = Math.max(0, item.duration_sec || 0);
    const nearEnd =
      savedDuration > 0 &&
      savedProgress >= Math.max(0, savedDuration - RESUME_RESTART_THRESHOLD_SEC);
    const resumeSec = nearEnd ? 0 : savedProgress;
    const source = await resolveArchiveAudio({kind: 'mind_sync', ownerId: item.archive_id, remoteUrl: item.audio_url,
      title: item.theme, theme: item.theme, scriptText: item.script_text, sourceDocIds: item.source_doc_ids,
      transcript: item.transcript, durationSec: item.duration_sec});
    const effectiveTheme = source.source === 'local' ? source.record?.theme || item.theme : item.theme;
    const effectiveScript =
      source.source === 'local'
        ? source.record?.scriptText || item.script_text
        : item.script_text;

    setAudioData(
      source.playbackUrl,
      Array.isArray(source.record?.transcript) && source.record.transcript.length ? source.record.transcript : item.transcript?.length ? item.transcript : buildTranscriptFromScript(effectiveScript, effectiveTheme),
      {
        archiveId: item.archive_id,
        theme: effectiveTheme,
        audioKind: 'mind_sync',
        sourceDocIds: item.source_doc_ids,
      },
    );
    markMindSyncArchiveRead(item.archive_id);
    seekTo(resumeSec);
    onNavigate('player');
  };

  const handleRetryArchive = async (archiveId: string) => {
    if (retryingArchiveId || deletingArchiveId) {
      return;
    }
    setRetryingArchiveId(archiveId);
    setError(null);
    try {
      const updated = await retryMindSyncArchive(archiveId, {
        speech_rate: ttsPreferences.speechRate,
        host_a: ttsPreferences.hostA, host_b: ttsPreferences.hostB,
      });
      setArchives((prev) => prev.map((item) => (item.archive_id === archiveId ? updated : item)));
      setHasMore(true);
    } catch (err) {
      const message = err instanceof Error ? err.message : '重试失败';
      setError(message);
    } finally {
      setRetryingArchiveId(null);
    }
  };

  const handleDeleteArchive = async (item: MindSyncArchiveItem) => {
    if (deletingArchiveId || item.status === 'pending') {
      return;
    }
    setDeletingArchiveId(item.archive_id);
    setError(null);
    try {
      await deleteMindSyncArchive(item.archive_id);
      await removeCachedAudio('mind_sync', item.archive_id);
      setArchives((prev) => prev.filter((archive) => archive.archive_id !== item.archive_id));
      setCachedArchiveIds((prev) => {
        const next = { ...prev };
        delete next[item.archive_id];
        return next;
      });
      setNextOffset((prev) => Math.max(0, prev - 1));
      if (currentAudioKind === 'mind_sync' && currentMindSyncArchiveId === item.archive_id) {
        clearAudio();
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : '删除失败';
      setError(message);
    } finally {
      setDeletingArchiveId(null);
    }
  };

  return (
    <motion.div 
      initial={{ opacity: 0.85 }}
      animate={{ opacity: 1 }}
      transition={{ duration: 0.12 }}
      className={cn(
        "archive-view min-h-screen flex flex-col font-sans transition-colors duration-700 relative overflow-hidden",
        isDarkMode ? "bg-[#151518] text-[#E0E0E0]" : "bg-[#F9F8F6] text-[#2C2C2C]"
      )}
    >
      <div
        className={cn(
          "pointer-events-none absolute -top-24 -left-20 w-72 h-72 rounded-full blur-3xl opacity-30",
          isDarkMode ? "bg-[#6B46C1]/45" : "bg-[#6B46C1]/20",
        )}
      />
      <div
        className={cn(
          "pointer-events-none absolute top-40 -right-24 w-64 h-64 rounded-full blur-3xl opacity-30",
          isDarkMode ? "bg-[#3B82F6]/35" : "bg-[#3B82F6]/15",
        )}
      />

      {/* Header */}
      <header className={cn(
        "section-header sticky top-0 z-50 flex items-center justify-between p-6 backdrop-blur-2xl transition-colors duration-700 border-b",
        isDarkMode ? "bg-[#151518]/72 border-white/5" : "bg-[#F9F8F6]/78 border-black/5"
      )}>
        <button onClick={onBack} className={cn("p-2 -ml-2 rounded-full transition-colors", isDarkMode ? "hover:bg-white/10" : "hover:bg-black/5")}>
          <ArrowLeft className={cn("w-6 h-6", isDarkMode ? "text-gray-300" : "text-gray-600")} />
        </button>
        <div className="text-center"><div className={cn("text-[11px] font-medium tracking-[0.3em] uppercase", isDarkMode ? "text-gray-400" : "text-gray-500")}>Mind Sync Archive</div>
          <h1 className="mt-2 text-lg font-semibold">思想织锦</h1>
        </div>
        <div className="w-10" />
      </header>

      {/* Content Area - Vertical Flow */}
      <main className="relative z-10 flex-1 overflow-y-auto hide-scrollbar px-4 pt-4 pb-24 flex flex-col gap-10">
        {(isLoading || isGenerating) && (
          <div className={cn("px-8 py-10 text-sm", isDarkMode ? "text-gray-400" : "text-gray-500")}>
            {isGenerating ? '正在生成本期思想织锦...' : '正在加载归档...'}
          </div>
        )}

        {!isLoading && !isGenerating && archives.length === 0 && (
          <div className="mx-8">
            <StatusCard
              isDarkMode={isDarkMode}
              tone="accent"
              icon={<Sparkles className={cn("w-4 h-4", isDarkMode ? "text-[#D6BCFA]" : "text-[#6B46C1]")} />}
              title="暂无可播放归档"
              description="还没有可播放的思想织锦归档，点击下方按钮立即生成一期。"
              actionLabel="立即生成一期"
              onAction={handleTrigger}
            />
          </div>
        )}

        {SHOW_MIND_SYNC_DEBUG_STATUS && !isLoading && archives.length > 0 && (
          <div className={cn("px-8 text-xs", isDarkMode ? "text-gray-500" : "text-gray-500")}>
            {lastCheckedAt === '离线缓存'
              ? '当前显示离线已下载归档'
              : isPolling
                ? `状态轮询中（每 ${POLL_INTERVAL_MS / 1000} 秒）`
                : '状态已就绪'}
            {lastCheckedAt ? ` · 最近检查 ${lastCheckedAt}` : ''}
            {` · 共 ${archives.length} 条归档`}
          </div>
        )}

        {error && (
          <div className="mx-8">
            <StatusCard
              isDarkMode={isDarkMode}
              tone="danger"
              icon={<AlertCircle className={cn("w-4 h-4", isDarkMode ? "text-red-300" : "text-red-600")} />}
              title="归档操作失败"
              description={explainArchiveRequestError(error)}
              actionLabel="重新拉取归档"
              onAction={loadInitialArchives}
            />
          </div>
        )}

        {monthGroups.map((group, groupIndex) => (
          <div key={groupIndex} className="relative">
            {/* Timeline Line */}
            <div className={cn(
              "absolute left-[15px] top-10 bottom-[-40px] border-l border-dashed opacity-50",
              isDarkMode ? "border-gray-700" : "border-gray-300"
            )} />

            {/* Month Header */}
            <div className="flex items-center gap-4 mb-6 relative z-10">
              <div className="w-[30px] flex justify-center">
                <Sparkles className={cn(
                  "w-3.5 h-3.5",
                  isDarkMode ? "text-[#D6BCFA] drop-shadow-[0_0_8px_rgba(214,188,250,0.6)]" : "text-[#6B46C1] drop-shadow-[0_0_8px_rgba(107,70,193,0.6)]"
                )} />
              </div>
              <h2 className={cn("text-lg font-bold tracking-wider uppercase", isDarkMode ? "text-gray-200" : "text-gray-800")}>
                {group.month}
              </h2>
            </div>

            {/* Memory Cards */}
            <div className="archive-month flex flex-col gap-5 pl-12">
              {group.items.map((item) => (
                <motion.div
                  key={item.archive_id}
                  whileHover={{ y: -4, scale: 1.01 }}
                  whileTap={{ scale: 0.98 }}
                  onClick={() => void handlePlayArchive(item)}
                  className={cn(
                    "p-4 rounded-3xl transition-all duration-700 border flex items-center gap-5 backdrop-blur-xl",
                    item.status === 'ready' ? "cursor-pointer" : "cursor-not-allowed opacity-85",
                    isDarkMode 
                      ? "bg-[#1C1C1E]/85 border-white/6 shadow-[0_12px_30px_rgba(0,0,0,0.32)] hover:border-[#D6BCFA]/25 hover:shadow-[0_16px_40px_rgba(0,0,0,0.45)]" 
                      : "bg-white/85 border-black/5 shadow-[0_12px_30px_rgba(0,0,0,0.06)] hover:border-[#6B46C1]/18 hover:shadow-[0_16px_40px_rgba(0,0,0,0.1)]"
                  )}
                >
                  {/* Left: Play Engine */}
                  <div className="flex-shrink-0">
                    <div className={cn(
                      "w-14 h-14 rounded-full flex items-center justify-center transition-colors duration-700 border",
                      isDarkMode ? "bg-[#2D1B4E]/36 border-[#D6BCFA]/15 text-[#D6BCFA]" : "bg-[#F4F0FF]/90 border-[#6B46C1]/12 text-[#6B46C1]"
                    )}>
                      <Play className="w-6 h-6 ml-1" fill="currentColor" />
                    </div>
                  </div>

                  {/* Right: Content */}
                  <div className="flex-1 min-w-0 py-1">
                    <div className={cn(
                      "font-mono text-[10px] tracking-widest uppercase mb-1.5",
                      isDarkMode ? "text-gray-500" : "text-gray-400"
                    )}>
                      {getDateLabel(item.created_at)} · {getDurationLabel(item.duration_sec)}
                    </div>
                    
                    <h3 className={cn(
                      "font-serif text-[17px] leading-snug mb-1.5 truncate transition-colors duration-700",
                      isDarkMode ? "text-gray-100" : "text-gray-900"
                    )}>
                      {item.theme}
                      {item.status === 'ready' && !isMindSyncArchiveRead(item.archive_id) ? (
                        <span className={cn(
                          "ml-2 inline-flex align-middle rounded-full px-2 py-0.5 font-sans text-[10px] font-semibold",
                          isDarkMode ? "bg-[#D6BCFA]/15 text-[#D6BCFA]" : "bg-[#EEE7FF] text-[#6B46C1]",
                        )}>
                          新
                        </span>
                      ) : null}
                    </h3>
                    
                    <p className={cn(
                      "text-[13px] leading-relaxed line-clamp-2 transition-colors duration-700",
                      isDarkMode ? "text-gray-400" : "text-gray-500"
                    )}>
                      来源文档 {item.source_doc_ids.length} 篇 · {item.status === 'ready'
                        ? cachedArchiveIds[item.archive_id]
                          ? '已下载'
                          : '已就绪，可播放'
                        : item.status === 'pending'
                          ? '生成中'
                          : item.status === 'audio_removed' ? '本地音频已移除' : '生成失败'}
                    </p>
                    {item.status === 'failed' && (
                      <p className={cn(
                        "mt-1 text-[12px] leading-relaxed line-clamp-2",
                        isDarkMode ? "text-red-300" : "text-red-600"
                      )}>
                        失败原因：{getFriendlyErrorMessage(item.error_code)}
                      </p>
                    )}
                    <div className="mt-2 flex flex-wrap gap-2">
                      {(item.status === 'failed' || item.status === 'audio_removed') && (
                        <button
                          onClick={(event) => {
                            event.stopPropagation();
                            handleRetryArchive(item.archive_id);
                          }}
                          disabled={retryingArchiveId === item.archive_id || Boolean(deletingArchiveId)}
                          className={cn(
                            "px-3 py-1.5 rounded-lg text-xs font-medium transition-colors border",
                            retryingArchiveId === item.archive_id || deletingArchiveId ? "opacity-60 cursor-not-allowed" : "",
                            isDarkMode
                              ? "bg-[#3A1E1E]/45 border-red-400/30 text-red-200 hover:bg-[#4A2323]/55"
                              : "bg-red-50 border-red-300/55 text-red-700 hover:bg-red-100"
                          )}
                        >
                          {retryingArchiveId === item.archive_id ? '重试中...' : item.status === 'audio_removed' ? '重新生成' : '重试生成'}
                        </button>
                      )}
                      <button
                        onClick={(event) => {
                          event.stopPropagation();
                          void handleDeleteArchive(item);
                        }}
                        disabled={deletingArchiveId === item.archive_id || item.status === 'pending'}
                        className={cn(
                          "inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-colors border",
                          deletingArchiveId === item.archive_id || item.status === 'pending' ? "opacity-60 cursor-not-allowed" : "",
                          isDarkMode
                            ? "bg-white/[0.04] border-white/10 text-gray-300 hover:bg-red-500/10 hover:text-red-200 hover:border-red-400/25"
                            : "bg-white/70 border-black/8 text-gray-600 hover:bg-red-50 hover:text-red-700 hover:border-red-200"
                        )}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        {deletingArchiveId === item.archive_id
                          ? '删除中...'
                          : item.status === 'pending'
                            ? '生成中不可删'
                            : '删除归档'}
                      </button>
                    </div>
                  </div>
                </motion.div>
              ))}
            </div>
          </div>
        ))}

        {!isLoading && archives.length > 0 && (
          <div className="px-8 pb-4">
            {hasMore ? (
              <button
                onClick={handleLoadMore}
                disabled={isLoadingMore}
                className={cn(
                  "w-full py-2.5 rounded-xl text-sm font-medium transition-colors border backdrop-blur-md",
                  isLoadingMore ? "opacity-60 cursor-not-allowed" : "",
                  isDarkMode
                    ? "bg-white/5 border-white/10 text-gray-300 hover:bg-white/10 hover:border-[#D6BCFA]/20"
                    : "bg-white/75 border-black/8 text-gray-700 hover:bg-white hover:border-[#6B46C1]/20"
                )}
              >
                {isLoadingMore ? '加载中...' : '加载更多归档'}
              </button>
            ) : null}
            <div className="flex flex-wrap items-center justify-center gap-x-2 text-xs">
              {!hasMore && <span className="text-gray-500">已加载全部归档</span>}
              <button
                type="button"
                onClick={handleTrigger}
                disabled={isGenerating || archives.some(item => item.status === 'pending')}
                className={cn(
                  "min-h-11 px-1 font-medium hover:underline disabled:opacity-50",
                  isDarkMode ? "text-blue-300" : "text-blue-700",
                )}
              >
                {isGenerating || archives.some(item => item.status === 'pending') ? '正在整理新一期…' : '把最近的阅读整理成新一期'}
              </button>
            </div>
          </div>
        )}
      </main>
    </motion.div>
  );
}
