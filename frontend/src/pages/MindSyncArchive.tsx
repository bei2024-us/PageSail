import { useShallow } from 'zustand/react/shallow';
import { motion } from 'motion/react';
import { AlertCircle, ArrowLeft, Headphones, Layers, Play, RotateCw, Trash2 } from 'lucide-react';
import { EXPLORE_TABS, SectionSubNav } from '../components/SectionSubNav';
import { getArtworkPath } from '../lib/aestheticPreferences';
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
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
import { readCachedDocuments } from '../offline/documentRepository';
import { shouldPollMindSyncArchives } from '../lib/mindSyncPolling';
import type { PodcastEpisodeItem, PodcastHostVoice } from '../types/podcastStudio';

const PodcastStudioDrawer = lazy(() => import('../components/PodcastStudioDrawer'));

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
    aesthetic,
    setAudioData,
    seekTo,
    ttsPreferences,
    currentAudioKind,
    currentMindSyncArchiveId,
    clearAudio,
  } = useAppStore(useShallow((state) => ({
    theme: state.theme,
    aesthetic: state.aesthetic,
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
  const [studioOpen, setStudioOpen] = useState(false);

  const availableStudioDocs = useMemo(() => {
    if (!studioOpen) return [];
    return readCachedDocuments().map((doc) => ({
      id: doc.id,
      title: doc.title || '未命名文档',
    }));
  }, [studioOpen]);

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
      className="min-h-dvh bg-[var(--ps-bg)] text-[color:var(--ps-ink)]"
    >
      <SectionSubNav
        eyebrow="Explore"
        title="知识探索"
        description="从已阅读文档中提炼主题脉络与周期复盘。"
        tabs={EXPLORE_TABS}
        activeView="archive"
        onNavigate={onNavigate}
        actions={(
          <button onClick={onBack} className="ps-btn-ghost p-2 text-sm md:hidden">
            <ArrowLeft className="size-4" /> 返回
          </button>
        )}
      />
      <div className="mx-auto flex max-w-6xl flex-col gap-6 px-4 py-5 sm:px-6 lg:px-8">
        <div className="ps-card relative isolate overflow-hidden p-5 sm:p-7">
          <img className="ps-artwork-adaptive absolute inset-0 -z-20 size-full object-cover" src={getArtworkPath(aesthetic, 'exploreHeader')} alt="" />
          <div className="ps-hero-scrim absolute inset-0 -z-10" />
          <p className="text-[11px] font-medium tracking-[0.18em] text-[color:var(--ps-ink-secondary)]">MIND SYNC</p>
          <h2 className="font-display mt-1 text-2xl font-semibold">思想织锦</h2>
        </div>
        {(isLoading || isGenerating) && (
          <div className="ps-card-subtle p-5 text-sm text-[color:var(--ps-ink-secondary)]">
            {isGenerating ? '正在生成本期思想织锦...' : '正在加载归档...'}
          </div>
        )}

        {!isLoading && !isGenerating && archives.length === 0 && (
          <div>
            <StatusCard
              isDarkMode={isDarkMode}
              tone="accent"
              icon={<Headphones className="size-4 text-[color:var(--ps-accent)]" />}
              title="暂无可播放归档"
              description="还没有可播放的思想织锦归档，点击下方按钮立即生成一期。"
              actionLabel="立即生成一期"
              onAction={handleTrigger}
            />
            {availableStudioDocs.length > 0 || !studioOpen ? (
              <div className="mt-3 flex justify-center">
                <button
                  type="button"
                  onClick={() => setStudioOpen(true)}
                  className="ps-btn-secondary min-h-11 px-4 text-sm"
                >
                  自定义编排（选文/风格/脚本）
                </button>
              </div>
            ) : null}
          </div>
        )}

        {SHOW_MIND_SYNC_DEBUG_STATUS && !isLoading && archives.length > 0 && (
          <div className="text-xs text-[color:var(--ps-ink-muted)]">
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
          <div>
            <StatusCard
              isDarkMode={isDarkMode}
              tone="danger"
              icon={<AlertCircle className="size-4 text-[color:var(--ps-danger)]" />}
              title="归档操作失败"
              description={explainArchiveRequestError(error)}
              actionLabel="重新拉取归档"
              onAction={loadInitialArchives}
            />
          </div>
        )}

        {monthGroups.map((group, groupIndex) => (
          <div key={groupIndex} className="relative">
            <div aria-hidden="true" className="absolute bottom-0 left-2 top-9 hidden border-l border-[var(--ps-border-strong)] sm:block" />
            <div className="mb-3 flex items-center gap-3">
              <Layers className="size-4 text-[color:var(--ps-accent)]" />
              <h2 className="font-display text-lg font-semibold">
                {group.month}
              </h2>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {group.items.map((item) => (
                <motion.div
                  key={item.archive_id}
                  whileHover={{ y: -2 }}
                  whileTap={{ scale: 0.99 }}
                  onClick={() => void handlePlayArchive(item)}
                  className={cn(
                    "ps-card flex items-start gap-4 p-5 transition-colors",
                    item.status === 'ready' ? "cursor-pointer hover:border-[var(--ps-accent)]!" : "cursor-not-allowed",
                  )}
                >
                  <button
                    type="button"
                    aria-label={`播放${item.theme}`}
                    disabled={item.status !== 'ready'}
                    className="relative grid size-20 sm:size-24 shrink-0 place-items-center overflow-hidden rounded-[12px]"
                  >
                    <img className="ps-artwork-adaptive absolute inset-0 size-full object-cover" src={getArtworkPath(aesthetic, 'mindsyncCover')} alt="" loading="lazy" />
                    {item.status === 'ready' && (
                      <span className="ps-btn-primary relative size-9 rounded-full!">
                        <Play className="ml-0.5 size-4" fill="currentColor" />
                      </span>
                    )}
                  </button>
                  <div className="flex-1 min-w-0 space-y-2">
                    <div className="font-mono-data text-[12px] tabular-nums text-[color:var(--ps-ink-muted)]">
                      {getDateLabel(item.created_at)} · {getDurationLabel(item.duration_sec)}
                    </div>

                    <h3 className="font-display text-[17px] font-semibold leading-[1.35] [overflow-wrap:anywhere] line-clamp-2">
                      {item.theme}
                      {item.status === 'ready' && !isMindSyncArchiveRead(item.archive_id) ? (
                        <span className="ps-tag ml-2 bg-[var(--ps-warm-soft)] align-middle text-[color:var(--ps-warm-ink)]">
                          新
                        </span>
                      ) : null}
                    </h3>

                    <p className="flex flex-wrap items-center gap-2 text-xs text-[color:var(--ps-ink-secondary)]">
                      来源文档 {item.source_doc_ids.length} 篇
                      <span className={cn('ps-tag',
                        item.status === 'ready' ? 'bg-[var(--ps-success-soft)] text-[color:var(--ps-success)]'
                          : item.status === 'failed' ? 'bg-[var(--ps-danger-soft)] text-[color:var(--ps-danger)]'
                          : 'bg-[var(--ps-warn-soft)] text-[color:var(--ps-warn)]',
                      )}>
                        {item.status === 'ready'
                          ? cachedArchiveIds[item.archive_id]
                            ? '已下载'
                            : '已就绪，可播放'
                          : item.status === 'pending'
                            ? '生成中'
                            : item.status === 'audio_removed' ? '本地音频已移除' : '生成失败'}
                      </span>
                    </p>
                    {item.status === 'failed' && (
                      <p className="line-clamp-2 text-xs leading-relaxed text-[color:var(--ps-danger)]">
                        失败原因：{getFriendlyErrorMessage(item.error_code)}
                      </p>
                    )}
                    <div className="flex flex-wrap gap-2 pt-1">
                      {(item.status === 'failed' || item.status === 'audio_removed') && (
                        <button
                          onClick={(event) => {
                            event.stopPropagation();
                            handleRetryArchive(item.archive_id);
                          }}
                          disabled={retryingArchiveId === item.archive_id || Boolean(deletingArchiveId)}
                          className="ps-btn-secondary h-8 px-3 text-xs disabled:cursor-not-allowed disabled:opacity-60"
                        >
                          <RotateCw className="size-3.5" />
                          {retryingArchiveId === item.archive_id ? '重试中...' : item.status === 'audio_removed' ? '重新生成' : '重试生成'}
                        </button>
                      )}
                      <button
                        onClick={(event) => {
                          event.stopPropagation();
                          void handleDeleteArchive(item);
                        }}
                        disabled={deletingArchiveId === item.archive_id || item.status === 'pending'}
                        className="ps-btn-ghost h-8 px-2 text-xs hover:text-[color:var(--ps-danger)]! disabled:cursor-not-allowed disabled:opacity-60"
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
          <div className="space-y-4 pb-4">
            {hasMore ? (
              <button
                onClick={handleLoadMore}
                disabled={isLoadingMore}
                className="ps-btn-secondary w-full py-2.5 text-sm disabled:opacity-60"
              >
                {isLoadingMore ? '加载中...' : '加载更多归档'}
              </button>
            ) : null}
            <div className="flex flex-wrap items-center justify-center gap-2 text-xs">
              {!hasMore && <span className="text-[color:var(--ps-ink-muted)]">已加载全部归档</span>}
              <button
                type="button"
                onClick={() => setStudioOpen(true)}
                className="ps-btn-secondary min-h-11 px-4 text-sm"
              >
                自定义编排
              </button>
              <button
                type="button"
                onClick={handleTrigger}
                disabled={isGenerating || archives.some(item => item.status === 'pending')}
                className="ps-btn-primary min-h-11 px-4 text-sm disabled:opacity-50"
              >
                {isGenerating || archives.some(item => item.status === 'pending') ? '正在整理新一期…' : '把最近的阅读整理成新一期'}
              </button>
            </div>
          </div>
        )}
      </div>
      {studioOpen && (
        <Suspense fallback={null}>
          <PodcastStudioDrawer
            open={studioOpen}
            scope="mind_sync"
            sourceDocIds={availableStudioDocs.slice(0, 3).map((d) => d.id)}
            availableDocs={availableStudioDocs}
            defaultHostA={ttsPreferences.hostA as PodcastHostVoice}
            defaultHostB={ttsPreferences.hostB as PodcastHostVoice}
            defaultSpeechRate={ttsPreferences.speechRate}
            onClose={() => setStudioOpen(false)}
            onEpisodeReady={(episode: PodcastEpisodeItem) => {
              if (!episode.stitched_audio_url) return;
              const items: TranscriptItem[] = episode.transcript.map((item, idx) => ({
                id: item.id || `chunk-${idx + 1}`,
                speaker: item.speaker,
                text: item.text,
                startTime: typeof item.startTime === 'number' ? item.startTime : idx * 6,
                endTime: typeof item.endTime === 'number' ? item.endTime : (idx + 1) * 6,
                source_doc_id: item.source_doc_id,
                source_paragraph_id: item.source_paragraph_id ?? null,
                source_paragraph_index: item.source_paragraph_index ?? 0,
              }));
              setAudioData(episode.stitched_audio_url, items, {
                archiveId: episode.legacy_mind_sync_archive_id || episode.episode_id,
                theme: episode.theme,
                audioKind: 'mind_sync',
              });
              setStudioOpen(false);
              seekTo(0);
              onNavigate('player');
            }}
          />
        </Suspense>
      )}
    </motion.div>
  );
}
