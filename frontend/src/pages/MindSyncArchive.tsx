import { useShallow } from 'zustand/react/shallow';
import { motion } from 'motion/react';
import { AlertCircle, ArrowLeft, CheckCircle2, Headphones, Layers, Play, RotateCw, Sparkles, Trash2 } from 'lucide-react';
import { EXPLORE_TABS, SectionSubNav } from '../components/SectionSubNav';
import { getArtworkPath } from '../lib/aestheticPreferences';
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAppStore } from '../store/useAppStore';
import { cn } from '../lib/utils';
import type { AppView } from '../lib/navigation';
import {
  autoTriggerPodcastMindSync,
  deletePodcastEpisode,
  listPodcastEpisodes,
  synthesizePodcastEpisode,
} from '../api/podcasts';
import {
  isAudioCached,
  listCachedAudioRecords,
  removeCachedAudio,
  resolveArchiveAudio,
  updateCachedAudioMetadata,
} from '../offline/audioCache';
import StatusCard from '../components/StatusCard';
import { isMindSyncArchiveRead, markMindSyncArchiveRead } from '../offline/mindSyncReadState';
import { finishMindSyncAutoCheck, reserveMindSyncAutoCheck } from '../offline/mindSyncAutoCheck';
import { readCachedDocuments } from '../offline/documentRepository';
import { getDefaultPodcastPreset } from '../lib/podcastPresets';
import { episodeToTranscriptItems, shouldPollPodcastEpisodes } from '../lib/podcastEpisodePlayback';
import type { PodcastEpisodeItem } from '../types/podcastStudio';

const PodcastQuickGenerateModal = lazy(() => import('../components/PodcastQuickGenerateModal'));

const getMonthLabel = (iso: string) =>
  new Date(iso).toLocaleString('en-US', { month: 'long', year: 'numeric' }).toUpperCase();

const getDateLabel = (iso: string) =>
  new Date(iso).toLocaleString('en-US', { month: 'short', day: '2-digit' }).toUpperCase();

const getDurationLabel = (durationSec: number) =>
  `${Math.max(1, Math.ceil((durationSec || 0) / 60))} MIN`;

const explainArchiveRequestError = (rawError: string): string => {
  const text = rawError.toLowerCase();
  if (text.includes('failed to fetch') || text.includes('network') || text.includes('connection')) {
    return '网络连接异常，请检查网络后重试。';
  }
  if (text.includes('timeout') || text.includes('timed out')) {
    return '请求超时，服务器响应较慢，请稍后重试。';
  }
  if (text.includes('401') || text.includes('403')) {
    return '服务鉴权异常，请检查设备认证或模型配置。';
  }
  if (text.includes('429')) {
    return '当前请求较多，请稍后再试。';
  }
  if (text.includes('500') || text.includes('502') || text.includes('503') || text.includes('504')) {
    return '服务器暂时异常，正在恢复中，请稍后重试。';
  }
  return rawError || '归档请求失败，请稍后重试。';
};

const POLL_INTERVAL_MS = 4000;
const RESUME_RESTART_THRESHOLD_SEC = 2;

const buildEpisodeFromCacheRecord = (
  record: Awaited<ReturnType<typeof listCachedAudioRecords>>[number],
): PodcastEpisodeItem => ({
  episode_id: record.ownerId,
  device_uuid: 'local-cache',
  scope: 'mind_sync',
  source_doc_ids: record.sourceDocIds || [],
  legacy_document_podcast_id: null,
  legacy_mind_sync_archive_id: null,
  mode: 'overview',
  focus_topic: '',
  target_length: 'medium',
  density: 'balanced',
  host_a: 'Cherry',
  host_b: 'Cherry',
  speech_rate: 'normal',
  host_mode: 'solo',
  preset_id: '',
  preset_name: '离线缓存',
  review_meta: {},
  script_engine: 'user_edited',
  fallback_reason: null,
  theme: record.theme || record.title || '已下载思想织锦',
  outline: [],
  status: 'ready',
  revision: 1,
  options_fingerprint: '',
  stitched_audio_url: record.remoteUrl,
  duration_sec: record.durationSec ?? 0,
  progress_sec: 0,
  error_code: null,
  error_message: null,
  script_text: record.scriptText || '',
  transcript: Array.isArray(record.transcript) ? record.transcript : [],
  segments: [],
  cache_stats: {
    total_segments: 0,
    reused_segments: 0,
    pending_synthesis_segments: 0,
    ready_segments: 0,
    failed_segments: 0,
  },
  capabilities: [],
  created_at: record.cachedAt,
  updated_at: record.cachedAt,
});

const getStatusLabel = (item: PodcastEpisodeItem, cached: boolean): { text: string; toneClass: string } => {
  if (item.status === 'ready') {
    return {
      text: cached ? '已下载' : '已就绪，可播放',
      toneClass: 'bg-[var(--ps-success-soft)] text-[color:var(--ps-success)]',
    };
  }
  if (item.status === 'planning') {
    return {
      text: 'AI 写稿审稿中',
      toneClass: 'bg-[var(--ps-warn-soft)] text-[color:var(--ps-warn)]',
    };
  }
  if (item.status === 'synthesizing') {
    return {
      text: '语音合成中',
      toneClass: 'bg-[var(--ps-warn-soft)] text-[color:var(--ps-warn)]',
    };
  }
  if (item.status === 'draft') {
    return {
      text: '脚本已就绪 · 待合成',
      toneClass: 'bg-[var(--ps-surface-tint)] text-[color:var(--ps-ink-secondary)]',
    };
  }
  if (item.status === 'partial_failed') {
    return {
      text: '部分片段失败',
      toneClass: 'bg-[var(--ps-danger-soft)] text-[color:var(--ps-danger)]',
    };
  }
  return {
    text: '生成失败',
    toneClass: 'bg-[var(--ps-danger-soft)] text-[color:var(--ps-danger)]',
  };
};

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
    podcastPresetStore,
    currentAudioKind,
    currentMindSyncArchiveId,
    clearAudio,
  } = useAppStore(
    useShallow((state) => ({
      theme: state.theme,
      aesthetic: state.aesthetic,
      setAudioData: state.setAudioData,
      seekTo: state.seekTo,
      podcastPresetStore: state.podcastPresetStore,
      currentAudioKind: state.currentAudioKind,
      currentMindSyncArchiveId: state.currentMindSyncArchiveId,
      clearAudio: state.clearAudio,
    })),
  );
  const isDarkMode = theme === 'dark';
  const [episodes, setEpisodes] = useState<PodcastEpisodeItem[]>([]);
  const episodesRef = useRef<PodcastEpisodeItem[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [retryingEpisodeId, setRetryingEpisodeId] = useState<string | null>(null);
  const [deletingEpisodeId, setDeletingEpisodeId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [cachedIds, setCachedIds] = useState<Record<string, boolean>>({});
  const [quickOpen, setQuickOpen] = useState(false);
  const [quickMounted, setQuickMounted] = useState(false);
  const openQuickModal = () => {
    setQuickMounted(true);
    setQuickOpen(true);
  };
  const [startNotice, setStartNotice] = useState<string | null>(null);
  const startNoticeTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (startNoticeTimerRef.current !== null) {
        window.clearTimeout(startNoticeTimerRef.current);
      }
    };
  }, []);

  const showStartNotice = useCallback((message: string) => {
    setStartNotice(message);
    if (startNoticeTimerRef.current !== null) {
      window.clearTimeout(startNoticeTimerRef.current);
    }
    startNoticeTimerRef.current = window.setTimeout(() => {
      setStartNotice(null);
      startNoticeTimerRef.current = null;
    }, 4500);
  }, []);

  const availableDocs = useMemo(() => {
    if (!quickOpen) return [];
    return readCachedDocuments().map((doc) => ({
      id: doc.id,
      title: doc.title || '未命名文档',
    }));
  }, [quickOpen]);

  const quickSourceDocIds = useMemo(
    () => availableDocs.slice(0, 3).map((d) => d.id),
    [availableDocs],
  );

  useEffect(() => {
    episodesRef.current = episodes;
  }, [episodes]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const pairs = await Promise.all(
        episodes.map(async (item) => [item.episode_id, await isAudioCached('mind_sync', item.episode_id)] as const),
      );
      if (!cancelled) {
        setCachedIds(Object.fromEntries(pairs));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [episodes]);

  const loadCachedEpisodes = useCallback(async (): Promise<PodcastEpisodeItem[]> => {
    const cachedRecords = await listCachedAudioRecords('mind_sync');
    const cachedList = cachedRecords.map(buildEpisodeFromCacheRecord);
    setEpisodes(cachedList);
    setCachedIds(Object.fromEntries(cachedList.map((item) => [item.episode_id, true] as const)));
    return cachedList;
  }, []);

  const loadEpisodes = useCallback(async () => {
    setIsLoading(true);
    setError(null);
    try {
      const list = await listPodcastEpisodes({ scope: 'mind_sync', limit: 50 });
      setEpisodes(list);
      await Promise.all(
        list.map((item) =>
          updateCachedAudioMetadata({
            kind: 'mind_sync',
            ownerId: item.episode_id,
            sourceDocIds: item.source_doc_ids,
          }),
        ),
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : '加载失败';
      const cachedList = await loadCachedEpisodes();
      if (cachedList.length === 0) {
        setError(message);
      }
    } finally {
      setIsLoading(false);
    }
  }, [loadCachedEpisodes]);

  const runAutoCheck = useCallback(async () => {
    if (!reserveMindSyncAutoCheck()) return;
    try {
      const preset = getDefaultPodcastPreset(podcastPresetStore);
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
      if (result.status !== 'triggered' || !result.episode) {
        return;
      }
      setEpisodes((prev) => [
        result.episode!,
        ...prev.filter((item) => item.episode_id !== result.episode!.episode_id),
      ]);
    } catch {
      finishMindSyncAutoCheck(false);
    }
  }, [podcastPresetStore]);

  useEffect(() => {
    void (async () => {
      await loadEpisodes();
      await runAutoCheck();
    })();
  }, [loadEpisodes, runAutoCheck]);

  const shouldPoll = shouldPollPodcastEpisodes(episodes);
  useEffect(() => {
    if (!shouldPoll) return;
    let cancelled = false;
    let timer: number;
    const tick = async () => {
      if (cancelled || !shouldPollPodcastEpisodes(episodesRef.current)) return;
      try {
        const list = await listPodcastEpisodes({ scope: 'mind_sync', limit: 50 });
        if (cancelled) return;
        setEpisodes(list);
      } catch {
        // 轮询偶发失败时静默重试。
      }
      if (!cancelled && shouldPollPodcastEpisodes(episodesRef.current)) {
        timer = window.setTimeout(() => void tick(), POLL_INTERVAL_MS);
      }
    };
    timer = window.setTimeout(() => void tick(), POLL_INTERVAL_MS);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [shouldPoll]);

  const monthGroups = useMemo(() => {
    const grouped = new Map<string, PodcastEpisodeItem[]>();
    for (const item of episodes) {
      const month = getMonthLabel(item.created_at);
      const prev = grouped.get(month) || [];
      prev.push(item);
      grouped.set(month, prev);
    }
    return Array.from(grouped.entries()).map(([month, items]) => ({ month, items }));
  }, [episodes]);

  const handlePlayEpisode = async (item: PodcastEpisodeItem) => {
    if (item.status !== 'ready') return;
    if (!item.stitched_audio_url && !cachedIds[item.episode_id]) {
      setError('该归档尚无可播放音频');
      return;
    }

    const savedProgress = Math.max(0, item.progress_sec || 0);
    const savedDuration = Math.max(0, item.duration_sec || 0);
    const nearEnd =
      savedDuration > 0 &&
      savedProgress >= Math.max(0, savedDuration - RESUME_RESTART_THRESHOLD_SEC);
    const resumeSec = nearEnd ? 0 : savedProgress;
    const baseTranscript = episodeToTranscriptItems(item);

    const source = await resolveArchiveAudio({
      kind: 'mind_sync',
      ownerId: item.episode_id,
      remoteUrl: item.stitched_audio_url,
      title: item.theme,
      theme: item.theme,
      scriptText: item.script_text,
      sourceDocIds: item.source_doc_ids,
      transcript: baseTranscript,
      durationSec: item.duration_sec,
    });
    const effectiveTheme = source.source === 'local' ? source.record?.theme || item.theme : item.theme;
    const effectiveTranscript =
      source.source === 'local' && Array.isArray(source.record?.transcript) && source.record.transcript.length
        ? source.record.transcript
        : baseTranscript;

    setAudioData(source.playbackUrl, effectiveTranscript, {
      archiveId: item.episode_id,
      theme: effectiveTheme,
      audioKind: 'mind_sync',
      sourceDocIds: item.source_doc_ids,
    });
    markMindSyncArchiveRead(item.episode_id);
    seekTo(resumeSec);
    onNavigate('player');
  };

  const handleRetryFailedSegments = async (item: PodcastEpisodeItem) => {
    if (retryingEpisodeId || deletingEpisodeId) return;
    const failedIds = (item.segments || [])
      .filter((seg) => seg.status === 'failed')
      .map((seg) => seg.segment_id);
    setRetryingEpisodeId(item.episode_id);
    setError(null);
    try {
      const updated = await synthesizePodcastEpisode(item.episode_id, {
        segment_ids: failedIds.length > 0 ? failedIds : undefined,
      });
      setEpisodes((prev) =>
        prev.map((ep) => (ep.episode_id === item.episode_id ? updated : ep)),
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : '重试失败');
    } finally {
      setRetryingEpisodeId(null);
    }
  };

  const handleDeleteEpisode = async (item: PodcastEpisodeItem) => {
    if (deletingEpisodeId || item.status === 'planning' || item.status === 'synthesizing') {
      return;
    }
    setDeletingEpisodeId(item.episode_id);
    setError(null);
    try {
      await deletePodcastEpisode(item.episode_id);
      await removeCachedAudio('mind_sync', item.episode_id);
      setEpisodes((prev) => prev.filter((ep) => ep.episode_id !== item.episode_id));
      setCachedIds((prev) => {
        const next = { ...prev };
        delete next[item.episode_id];
        return next;
      });
      if (currentAudioKind === 'mind_sync' && currentMindSyncArchiveId === item.episode_id) {
        clearAudio();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '删除失败');
    } finally {
      setDeletingEpisodeId(null);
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
        description="基于懒摘要缓存、图谱跨文关联与多 AI 审稿的周期复盘。"
        tabs={EXPLORE_TABS}
        activeView="archive"
        onNavigate={onNavigate}
        actions={(
          <button onClick={onBack} className="ps-btn-ghost min-h-11 px-2 text-sm md:hidden">
            <ArrowLeft className="size-4" /> 返回
          </button>
        )}
      />
      <div className="mx-auto flex max-w-6xl flex-col gap-6 px-4 py-5 sm:px-6 lg:px-8">
        <div className="ps-card relative isolate overflow-hidden p-5 sm:p-7">
          <img className="ps-artwork-adaptive absolute inset-0 -z-20 size-full object-cover" src={getArtworkPath(aesthetic, 'exploreHeader')} alt="" />
          <div className="ps-hero-scrim absolute inset-0 -z-10" />
          <p className="text-[11px] font-medium tracking-[0.18em] text-[color:var(--ps-ink-secondary)]">MIND SYNC V2</p>
          <h2 className="font-display mt-1 text-2xl font-semibold">思想织锦</h2>
        </div>

        {startNotice && (
          <div
            role="status"
            className="flex items-center gap-2 rounded-xl border px-4 py-3 text-sm font-medium"
            style={{
              borderColor: 'color-mix(in srgb, var(--ps-success) 45%, var(--ps-border))',
              backgroundColor: 'var(--ps-success-soft)',
              color: 'var(--ps-success)',
            }}
          >
            <CheckCircle2 className="size-4 shrink-0" />
            <span>{startNotice}</span>
          </div>
        )}

        {isLoading && (
          <div className="ps-card-subtle p-5 text-sm text-[color:var(--ps-ink-secondary)]">
            正在加载新版思想织锦归档...
          </div>
        )}

        {!isLoading && episodes.length === 0 && (
          <StatusCard
            isDarkMode={isDarkMode}
            tone="accent"
            icon={<Headphones className="size-4 text-[color:var(--ps-accent)]" />}
            title="暂无新版思想织锦"
            description="使用你的预设方案，AI 会先提炼文章摘要，再结合知识图谱与阅读记忆生成并审稿。"
            actionLabel="生成新一期思想织锦"
            onAction={openQuickModal}
          />
        )}

        {error && (
          <StatusCard
            isDarkMode={isDarkMode}
            tone="danger"
            icon={<AlertCircle className="size-4 text-[color:var(--ps-danger)]" />}
            title="归档操作失败"
            description={explainArchiveRequestError(error)}
            actionLabel="重新拉取归档"
            onAction={() => void loadEpisodes()}
          />
        )}

        {monthGroups.map((group) => (
          <div key={group.month} className="relative">
            <div aria-hidden="true" className="absolute bottom-0 left-2 top-9 hidden border-l border-[var(--ps-border-strong)] sm:block" />
            <div className="mb-3 flex items-center gap-3">
              <Layers className="size-4 text-[color:var(--ps-accent)]" />
              <h2 className="font-display text-lg font-semibold">{group.month}</h2>
            </div>

            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              {group.items.map((item) => {
                const badge = getStatusLabel(item, Boolean(cachedIds[item.episode_id]));
                const busy = item.status === 'planning' || item.status === 'synthesizing';
                const reviewed = Boolean(item.review_meta && item.review_meta.reviewed);
                return (
                  <motion.div
                    key={item.episode_id}
                    whileHover={{ y: -2 }}
                    whileTap={{ scale: 0.99 }}
                    onClick={() => void handlePlayEpisode(item)}
                    className={cn(
                      'ps-card flex items-start gap-4 p-5 transition-colors',
                      item.status === 'ready' ? 'cursor-pointer hover:border-[var(--ps-accent)]!' : 'cursor-default',
                    )}
                  >
                    <button
                      type="button"
                      aria-label={`播放${item.theme || '思想织锦'}`}
                      disabled={item.status !== 'ready'}
                      className="relative grid size-20 shrink-0 place-items-center overflow-hidden rounded-[12px] sm:size-24"
                    >
                      <img className="ps-artwork-adaptive absolute inset-0 size-full object-cover" src={getArtworkPath(aesthetic, 'mindsyncCover')} alt="" loading="lazy" />
                      {item.status === 'ready' && (
                        <span className="ps-btn-primary relative size-9 rounded-full!">
                          <Play className="ml-0.5 size-4" fill="currentColor" />
                        </span>
                      )}
                    </button>
                    <div className="min-w-0 flex-1 space-y-2">
                      <div className="font-mono-data text-[12px] tabular-nums text-[color:var(--ps-ink-muted)]">
                        {getDateLabel(item.created_at)} · {getDurationLabel(item.duration_sec)}
                      </div>

                      <h3 className="font-display line-clamp-2 text-[17px] font-semibold leading-[1.35] [overflow-wrap:anywhere]">
                        {item.theme || (busy ? 'AI 正在生成本期思想织锦…' : '未命名思想织锦')}
                        {item.status === 'ready' && !isMindSyncArchiveRead(item.episode_id) ? (
                          <span className="ps-tag ml-2 bg-[var(--ps-warm-soft)] align-middle text-[color:var(--ps-warm-ink)]">
                            新
                          </span>
                        ) : null}
                      </h3>

                      <div className="flex flex-wrap items-center gap-1.5 text-xs text-[color:var(--ps-ink-secondary)]">
                        <span>来源 {item.source_doc_ids.length} 篇</span>
                        <span className="ps-tag bg-[var(--ps-surface-tint)] text-[color:var(--ps-ink-secondary)]">
                          {item.preset_name || (item.host_mode === 'solo' ? '单人领读' : '双人对谈')}
                        </span>
                        <span className="ps-tag bg-[var(--ps-surface-tint)] text-[color:var(--ps-ink-muted)]">
                          {item.host_mode === 'solo' ? '单人' : '双人'}
                        </span>
                        {reviewed && (
                          <span className="ps-tag inline-flex items-center gap-1 bg-[var(--ps-accent-soft)] text-[color:var(--ps-accent)]">
                            <Sparkles className="size-3" />
                            已审稿
                          </span>
                        )}
                        <span className={cn('ps-tag', badge.toneClass)}>{badge.text}</span>
                      </div>

                      {(item.status === 'failed' || item.status === 'partial_failed') && item.error_message && (
                        <p className="line-clamp-2 text-xs leading-relaxed text-[color:var(--ps-danger)]">
                          {item.error_message}
                        </p>
                      )}

                      <div className="flex flex-wrap gap-2 pt-1">
                        {item.status === 'partial_failed' && (
                          <button
                            type="button"
                            onClick={(event) => {
                              event.stopPropagation();
                              void handleRetryFailedSegments(item);
                            }}
                            disabled={retryingEpisodeId === item.episode_id || Boolean(deletingEpisodeId)}
                            className="ps-btn-secondary min-h-11 px-3 text-xs sm:min-h-9"
                          >
                            <RotateCw className="size-3.5" />
                            {retryingEpisodeId === item.episode_id ? '重试中...' : '重试失败片段'}
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={(event) => {
                            event.stopPropagation();
                            void handleDeleteEpisode(item);
                          }}
                          disabled={deletingEpisodeId === item.episode_id || busy}
                          className="ps-btn-ghost min-h-11 px-2 text-xs hover:text-[color:var(--ps-danger)]! disabled:opacity-60 sm:min-h-9"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                          {deletingEpisodeId === item.episode_id ? '删除中...' : busy ? '生成中不可删' : '删除归档'}
                        </button>
                      </div>
                    </div>
                  </motion.div>
                );
              })}
            </div>
          </div>
        ))}

        {!isLoading && episodes.length > 0 && (
          <div className="flex flex-wrap items-center justify-center gap-2 pb-4">
            <button
              type="button"
              onClick={openQuickModal}
              className="ps-btn-primary min-h-11 px-5 text-sm"
            >
              把最近的阅读整理成新一期
            </button>
          </div>
        )}
      </div>

      {quickMounted && (
        <Suspense fallback={null}>
          <PodcastQuickGenerateModal
            open={quickOpen}
            scope="mind_sync"
            sourceDocIds={quickSourceDocIds}
            availableDocs={availableDocs}
            onClose={() => setQuickOpen(false)}
            onNavigate={onNavigate}
            onEpisodeStarted={(ep) => {
              setEpisodes((prev) => [ep, ...prev.filter((item) => item.episode_id !== ep.episode_id)]);
              showStartNotice(`已发起「${ep.preset_name || '思想织锦'}」后台生成，列表将自动刷新进度。`);
            }}
            onEpisodeReady={(episode) => {
              setEpisodes((prev) => [episode, ...prev.filter((item) => item.episode_id !== episode.episode_id)]);
              setQuickOpen(false);
              void handlePlayEpisode(episode);
            }}
          />
        </Suspense>
      )}
    </motion.div>
  );
}
