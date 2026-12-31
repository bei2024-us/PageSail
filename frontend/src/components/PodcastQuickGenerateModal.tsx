import { useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  AlertCircle,
  CheckCircle2,
  Headphones,
  Loader2,
  Settings2,
  Sparkles,
  WifiOff,
  X,
} from 'lucide-react';
import { generatePodcastEpisode } from '../api/podcasts';
import type { AppView } from '../lib/navigation';
import {
  buildGeneratePayloadFromPreset,
  formatPodcastPresetSummary,
  getPodcastPresetById,
  type PodcastPresetId,
} from '../lib/podcastPresets';
import { isByokOrQuotaError } from '../lib/podcastEpisodePlayback';
import { useAppStore } from '../store/useAppStore';
import type {
  PodcastEpisodeItem,
  PodcastMode,
  PodcastScope,
} from '../types/podcastStudio';

export interface PodcastQuickDocOption {
  id: string;
  title: string;
}

export interface PodcastQuickGenerateModalProps {
  open: boolean;
  scope: PodcastScope;
  sourceDocIds: string[];
  availableDocs?: PodcastQuickDocOption[];
  initialFocusTopic?: string;
  initialMode?: PodcastMode;
  forceRegenerate?: boolean;
  onClose: () => void;
  onNavigate: (view: AppView) => void;
  onEpisodeReady: (episode: PodcastEpisodeItem) => void | Promise<void>;
  onEpisodeStarted?: (episode: PodcastEpisodeItem) => void;
}

const EMPTY_DOCS: PodcastQuickDocOption[] = [];

export default function PodcastQuickGenerateModal({
  open,
  scope,
  sourceDocIds,
  availableDocs = EMPTY_DOCS,
  initialFocusTopic = '',
  initialMode,
  forceRegenerate = false,
  onClose,
  onNavigate,
  onEpisodeReady,
  onEpisodeStarted,
}: PodcastQuickGenerateModalProps) {
  const podcastPresetStore = useAppStore((state) => state.podcastPresetStore);
  const setSettingsFocusSection = useAppStore((state) => state.setSettingsFocusSection);

  const [selectedPresetId, setSelectedPresetId] = useState<PodcastPresetId>(
    podcastPresetStore.defaultPresetId,
  );
  const [selectedDocIds, setSelectedDocIds] = useState<string[]>(sourceDocIds);
  const [focusTopic, setFocusTopic] = useState(initialFocusTopic);
  const [isOnline, setIsOnline] = useState(() =>
    typeof navigator === 'undefined' ? true : navigator.onLine !== false,
  );
  const [submitting, setSubmitting] = useState(false);
  const [startedEpisode, setStartedEpisode] = useState<PodcastEpisodeItem | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [needsByokConfig, setNeedsByokConfig] = useState(false);
  const pollAbortRef = useRef<AbortController | null>(null);
  const autoCloseTimerRef = useRef<number | null>(null);
  const wasOpenRef = useRef(false);

  const selectedPreset = useMemo(
    () => getPodcastPresetById(podcastPresetStore, selectedPresetId),
    [podcastPresetStore, selectedPresetId],
  );

  useEffect(() => {
    if (!open) {
      if (autoCloseTimerRef.current !== null) {
        window.clearTimeout(autoCloseTimerRef.current);
        autoCloseTimerRef.current = null;
      }
      pollAbortRef.current?.abort();
      pollAbortRef.current = null;
      wasOpenRef.current = false;
      return;
    }
    if (wasOpenRef.current) {
      return;
    }
    wasOpenRef.current = true;
    setSelectedPresetId(podcastPresetStore.defaultPresetId);
    const defaultDocs =
      scope === 'mind_sync'
        ? (sourceDocIds.length > 0 ? sourceDocIds : availableDocs.slice(0, 3).map((d) => d.id)).slice(0, 5)
        : sourceDocIds.slice(0, 1);
    setSelectedDocIds(defaultDocs);
    setFocusTopic(initialFocusTopic || '');
    setSubmitting(false);
    setStartedEpisode(null);
    setErrorMessage(null);
    setNeedsByokConfig(false);
    setIsOnline(typeof navigator === 'undefined' ? true : navigator.onLine !== false);
  }, [open, scope, sourceDocIds, availableDocs, initialFocusTopic, podcastPresetStore.defaultPresetId]);

  useEffect(() => {
    if (!open) return;
    const onOnline = () => setIsOnline(true);
    const onOffline = () => setIsOnline(false);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open, onClose]);

  useEffect(
    () => () => {
      if (autoCloseTimerRef.current !== null) {
        window.clearTimeout(autoCloseTimerRef.current);
        autoCloseTimerRef.current = null;
      }
      pollAbortRef.current?.abort();
      pollAbortRef.current = null;
    },
    [],
  );

  const toggleDocSelection = (docId: string) => {
    setSelectedDocIds((prev) => {
      if (prev.includes(docId)) {
        return prev.length <= 1 ? prev : prev.filter((id) => id !== docId);
      }
      if (prev.length >= 5) return prev;
      return [...prev, docId];
    });
  };

  const goToSettings = (section: 'podcast' | 'byok') => {
    if (autoCloseTimerRef.current !== null) {
      window.clearTimeout(autoCloseTimerRef.current);
      autoCloseTimerRef.current = null;
    }
    pollAbortRef.current?.abort();
    pollAbortRef.current = null;
    setSettingsFocusSection(section);
    onClose();
    onNavigate('settings');
  };

  const handleGenerate = async () => {
    if (submitting || startedEpisode || !isOnline) return;
    if (selectedDocIds.length === 0) {
      setErrorMessage('请至少选择 1 篇文章。');
      return;
    }

    if (autoCloseTimerRef.current !== null) {
      window.clearTimeout(autoCloseTimerRef.current);
      autoCloseTimerRef.current = null;
    }
    pollAbortRef.current?.abort();
    const controller = new AbortController();
    pollAbortRef.current = controller;
    setSubmitting(true);
    setStartedEpisode(null);
    setErrorMessage(null);
    setNeedsByokConfig(false);

    try {
      const payload = buildGeneratePayloadFromPreset(selectedPreset, {
        scope,
        sourceDocIds: selectedDocIds,
        focusTopic: focusTopic.trim() || selectedPreset.defaultFocusTopic,
        mode: initialMode,
        forceRegenerate,
      });
      const episode = await generatePodcastEpisode(payload, controller.signal);
      if (controller.signal.aborted) return;

      if (episode.status === 'ready' && episode.stitched_audio_url) {
        await onEpisodeReady(episode);
        return;
      }

      if (episode.status === 'planning' || episode.status === 'synthesizing') {
        setStartedEpisode(episode);
        onEpisodeStarted?.(episode);
        autoCloseTimerRef.current = window.setTimeout(() => {
          autoCloseTimerRef.current = null;
          onClose();
        }, 950);
        return;
      }

      if (episode.status === 'partial_failed') {
        setErrorMessage(
          episode.error_message || '部分语音片段合成失败，请前往思想织锦或稍后重试。',
        );
      } else {
        setErrorMessage(episode.error_message || '播客生成失败，请检查模型配置后重试。');
        if (isByokOrQuotaError(episode.error_code) || isByokOrQuotaError(episode.error_message)) {
          setNeedsByokConfig(true);
        }
      }
    } catch (error) {
      if (controller.signal.aborted) return;
      const byokIssue = isByokOrQuotaError(error);
      if (byokIssue) {
        setNeedsByokConfig(true);
        setErrorMessage(
          byokIssue === 'free_quota_exceeded'
            ? '今日免费体验额度已用完，请前往设置配置自带模型（BYOK）后继续生成。'
            : '当前未配置可用的 AI 模型，请前往设置配置自带模型（BYOK）后再生成。',
        );
      } else {
        setErrorMessage(
          error instanceof Error && error.message
            ? error.message
            : '生成请求失败，请稍后重试。',
        );
      }
    } finally {
      if (pollAbortRef.current === controller) {
        pollAbortRef.current = null;
      }
      setSubmitting(false);
    }
  };

  const isStarted = Boolean(startedEpisode);
  const isRunning = submitting;

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          key="podcast-quick-generate-backdrop"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0, pointerEvents: 'none' }}
          transition={{ duration: 0.16, ease: 'easeOut' }}
          className="fixed inset-0 z-[80] flex items-end justify-center bg-black/45 p-0 sm:items-center sm:p-4"
          onClick={onClose}
        >
          <motion.div
            key="podcast-quick-generate-dialog"
            initial={{ opacity: 0, y: 18, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 14, scale: 0.98, pointerEvents: 'none' }}
            transition={{ type: 'spring', stiffness: 420, damping: 34 }}
            role="dialog"
            aria-modal="true"
            aria-label={scope === 'single_doc' ? '生成本篇伴读播客' : '生成新一期思想织锦'}
            onClick={(event) => event.stopPropagation()}
            className="flex max-h-[88dvh] w-full max-w-lg flex-col overflow-hidden rounded-t-2xl border shadow-2xl sm:rounded-2xl"
            style={{
              backgroundColor: 'var(--ps-surface-raised)',
              borderColor: 'var(--ps-border-strong)',
              color: 'var(--ps-ink)',
            }}
          >
        <div
          className="flex shrink-0 items-center justify-between border-b px-4 py-3 sm:px-6"
          style={{ borderColor: 'var(--ps-border)' }}
        >
          <div className="min-w-0">
            <div
              className="flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.14em]"
              style={{ color: 'var(--ps-accent)' }}
            >
              <Headphones className="h-4 w-4 shrink-0" />
              <span>{scope === 'single_doc' ? '伴读播客' : '思想织锦'}</span>
            </div>
            <h3 className="font-display truncate text-base font-semibold sm:text-lg">
              {scope === 'single_doc' ? '使用预设方案生成本篇' : '使用预设方案生成新一期'}
            </h3>
          </div>
          <button
            type="button"
            aria-label="关闭弹窗"
            onClick={onClose}
            className="ps-btn-ghost flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-full"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto overscroll-contain px-4 py-4 sm:px-6">
          {!isOnline && (
            <div
              role="status"
              className="flex items-start gap-2 rounded-xl border px-3 py-2.5 text-sm"
              style={{
                borderColor: 'var(--ps-warn)',
                backgroundColor: 'var(--ps-warn-soft)',
                color: 'var(--ps-warn)',
              }}
            >
              <WifiOff className="mt-0.5 h-4 w-4 shrink-0" />
              <span>当前处于离线状态，联网后可调用 AI 生成新版播客。已下载音频仍可直接离线收听。</span>
            </div>
          )}

          {errorMessage && (
            <div
              role="alert"
              className="space-y-2 rounded-xl border px-3 py-2.5 text-sm"
              style={{
                borderColor: 'var(--ps-danger)',
                backgroundColor: 'color-mix(in srgb, var(--ps-danger) 10%, transparent)',
                color: 'var(--ps-danger)',
              }}
            >
              <div className="flex items-start gap-2">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                <span className="leading-relaxed">{errorMessage}</span>
              </div>
              {needsByokConfig && (
                <button
                  type="button"
                  onClick={() => goToSettings('byok')}
                  className="ps-btn-secondary min-h-11 w-full px-3 text-xs sm:w-auto"
                >
                  前往设置配置模型（BYOK）
                </button>
              )}
            </div>
          )}

          {isStarted && startedEpisode ? (
            <div
              role="status"
              className="flex flex-col items-center justify-center gap-3 rounded-2xl border px-4 py-8 text-center"
              style={{
                borderColor: 'color-mix(in srgb, var(--ps-success) 45%, var(--ps-border))',
                backgroundColor: 'var(--ps-success-soft)',
              }}
            >
              <CheckCircle2 className="h-8 w-8" style={{ color: 'var(--ps-success)' }} />
              <div className="text-sm font-semibold" style={{ color: 'var(--ps-success)' }}>
                已成功发起生成任务（{startedEpisode.preset_name || selectedPreset.name}）
              </div>
              <p className="max-w-sm text-xs leading-6" style={{ color: 'var(--ps-ink-secondary)' }}>
                AI 正在后台完成摘要、撰稿审稿与语音合成，弹窗即将自动关闭；完成后可点右上角耳机或前往「伴读与织锦音频」收听。
              </p>
            </div>
          ) : isRunning ? (
            <div
              className="flex flex-col items-center justify-center gap-3 rounded-2xl border px-4 py-8 text-center"
              style={{
                borderColor: 'var(--ps-border)',
                backgroundColor: 'var(--ps-surface)',
              }}
            >
              <Loader2 className="h-7 w-7 animate-spin" style={{ color: 'var(--ps-accent)' }} />
              <div className="text-sm font-medium">正在提交生成请求…</div>
              <p className="max-w-sm text-xs leading-6" style={{ color: 'var(--ps-ink-muted)' }}>
                提交成功后将自动转入后台执行，不打断当前阅读。
              </p>
            </div>
          ) : (
            <>
              <section>
                <div className="mb-2 flex items-center justify-between text-xs font-semibold" style={{ color: 'var(--ps-ink-secondary)' }}>
                  <span>选择预设方案（默认已选中）</span>
                  <span className="text-[11px]" style={{ color: 'var(--ps-ink-muted)' }}>
                    共 3 套可随时切换
                  </span>
                </div>
                <div className="grid grid-cols-3 gap-2">
                  {podcastPresetStore.presets.map((preset) => {
                    const isSelected = preset.id === selectedPreset.id;
                    const isDefault = preset.id === podcastPresetStore.defaultPresetId;
                    return (
                      <button
                        key={preset.id}
                        type="button"
                        aria-pressed={isSelected}
                        onClick={() => setSelectedPresetId(preset.id)}
                        className="flex min-h-11 flex-col items-center justify-center rounded-xl border px-2 py-2 text-center transition-colors"
                        style={{
                          borderColor: isSelected ? 'var(--ps-accent)' : 'var(--ps-border)',
                          backgroundColor: isSelected ? 'var(--ps-accent-soft)' : 'var(--ps-surface)',
                          color: isSelected ? 'var(--ps-accent)' : 'var(--ps-ink)',
                        }}
                      >
                        <span className="w-full truncate text-xs font-semibold">{preset.name}</span>
                        <span className="mt-0.5 text-[10px]" style={{ color: isSelected ? 'var(--ps-accent)' : 'var(--ps-ink-muted)' }}>
                          {isDefault ? '默认 · ' : ''}
                          {preset.hostMode === 'solo' ? '单人' : '双人'}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </section>

              <section
                className="rounded-xl border px-3.5 py-3"
                style={{
                  borderColor: 'var(--ps-border)',
                  backgroundColor: 'var(--ps-surface)',
                }}
              >
                <div className="flex items-center gap-1.5 text-xs font-semibold" style={{ color: 'var(--ps-accent)' }}>
                  <Sparkles className="h-3.5 w-3.5" />
                  <span>当前将采用：{selectedPreset.name}</span>
                </div>
                <p className="mt-1.5 text-sm leading-6" style={{ color: 'var(--ps-ink-secondary)' }}>
                  {formatPodcastPresetSummary(selectedPreset)}
                </p>
                <p className="mt-1 text-[11px] leading-5" style={{ color: 'var(--ps-ink-muted)' }}>
                  后台将自动完成：懒摘要缓存 → AI 撰稿 → 独立主编审稿与返修 → 分段语音合成（绝不降级死模板）。
                </p>
              </section>

              <section>
                <label
                  htmlFor="podcast-quick-focus"
                  className="mb-1.5 block text-xs font-semibold"
                  style={{ color: 'var(--ps-ink-secondary)' }}
                >
                  本次想聚焦的话题（可选）
                </label>
                <input
                  id="podcast-quick-focus"
                  type="text"
                  maxLength={120}
                  value={focusTopic}
                  onChange={(event) => setFocusTopic(event.target.value)}
                  placeholder={selectedPreset.defaultFocusTopic || '留空则由 AI 自动梳理核心主线'}
                  className="min-h-11 w-full rounded-xl border px-3 text-sm outline-none"
                  style={{
                    borderColor: 'var(--ps-border)',
                    backgroundColor: 'var(--ps-surface)',
                    color: 'var(--ps-ink)',
                  }}
                />
              </section>

              {scope === 'mind_sync' && availableDocs.length > 0 && (
                <section>
                  <div
                    className="mb-1.5 flex items-center justify-between text-xs font-semibold"
                    style={{ color: 'var(--ps-ink-secondary)' }}
                  >
                    <span>选择源文档（1–5 篇）</span>
                    <span>已选 {selectedDocIds.length}/5</span>
                  </div>
                  <div
                    className="max-h-36 space-y-1 overflow-y-auto rounded-xl border p-2"
                    style={{ borderColor: 'var(--ps-border)', backgroundColor: 'var(--ps-surface)' }}
                  >
                    {availableDocs.slice(0, 20).map((doc) => {
                      const checked = selectedDocIds.includes(doc.id);
                      return (
                        <button
                          key={doc.id}
                          type="button"
                          aria-pressed={checked}
                          onClick={() => toggleDocSelection(doc.id)}
                          className="flex min-h-11 w-full items-center justify-between gap-2 rounded-lg px-3 text-left text-sm"
                          style={{
                            backgroundColor: checked ? 'var(--ps-accent-soft)' : 'transparent',
                            color: checked ? 'var(--ps-accent)' : 'var(--ps-ink)',
                          }}
                        >
                          <span className="truncate">{doc.title}</span>
                          {checked && <CheckCircle2 className="h-4 w-4 shrink-0" />}
                        </button>
                      );
                    })}
                  </div>
                </section>
              )}
            </>
          )}
        </div>

        <div
          className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t px-4 py-3 sm:px-6"
          style={{ borderColor: 'var(--ps-border)' }}
        >
          <button
            type="button"
            onClick={() => goToSettings('podcast')}
            className="ps-btn-ghost min-h-11 px-3 text-xs font-medium"
          >
            <Settings2 className="h-4 w-4" />
            去配置预设
          </button>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="ps-btn-secondary min-h-11 px-4 text-sm"
            >
              {isStarted ? '知道了' : isRunning ? '转入后台' : '取消'}
            </button>
            {!isRunning && !isStarted && (
              <button
                type="button"
                disabled={!isOnline || selectedDocIds.length === 0}
                onClick={() => void handleGenerate()}
                className="ps-btn-primary min-h-11 px-4 text-sm disabled:opacity-50"
              >
                按此方案生成
              </button>
            )}
          </div>
        </div>
      </motion.div>
    </motion.div>
      )}
    </AnimatePresence>
  );
}
