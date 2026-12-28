import { useEffect, useState } from 'react';
import {
  AlertCircle,
  ArrowDown,
  ArrowUp,
  BookOpen,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Headphones,
  Loader2,
  Play,
  Plus,
  RotateCw,
  Save,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { podcastVoices, TTS_SPEECH_RATE_OPTIONS } from '../lib/ttsPreferences';
import type { EvidenceRef } from '../types/evidence';
import {
  PODCAST_DENSITY_OPTIONS,
  PODCAST_LENGTH_OPTIONS,
  PODCAST_MODE_OPTIONS,
  type PodcastEpisodeItem,
  type PodcastHostVoice,
  type PodcastScope,
  type PodcastSpeechRate,
} from '../types/podcastStudio';
import { toggleSegmentSpeaker, usePodcastStudio } from '../hooks/usePodcastStudio';

export interface PodcastStudioDocOption {
  id: string;
  title: string;
}

export interface PodcastStudioDrawerProps {
  open: boolean;
  scope: PodcastScope;
  sourceDocIds: string[];
  availableDocs?: PodcastStudioDocOption[];
  defaultHostA: PodcastHostVoice;
  defaultHostB: PodcastHostVoice;
  defaultSpeechRate: PodcastSpeechRate;
  initialMode?: import('../types/podcastStudio').PodcastMode;
  initialFocusTopic?: string;
  onClose: () => void;
  onEpisodeReady: (episode: PodcastEpisodeItem) => void | Promise<void>;
  onJumpToEvidence?: (ref: EvidenceRef) => void;
}

const ENGINE_LABELS: Record<string, string> = {
  llm_byok: 'BYOK LLM 编排',
  deterministic: '确定性编排',
  user_edited: '手动编辑脚本',
};

export default function PodcastStudioDrawer({
  open,
  scope,
  sourceDocIds,
  availableDocs = [],
  defaultHostA,
  defaultHostB,
  defaultSpeechRate,
  initialMode,
  initialFocusTopic,
  onClose,
  onEpisodeReady,
  onJumpToEvidence,
}: PodcastStudioDrawerProps) {
  const [outlineExpanded, setOutlineExpanded] = useState(true);
  const studio = usePodcastStudio({
    open,
    scope,
    initialDocIds: sourceDocIds,
    defaultHostA,
    defaultHostB,
    defaultSpeechRate,
    initialMode,
    initialFocusTopic,
  });

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const toggleDocSelection = (docId: string) => {
    studio.setSelectedDocIds((prev) => {
      if (prev.includes(docId)) {
        return prev.length <= 1 ? prev : prev.filter((id) => id !== docId);
      }
      if (prev.length >= 5) return prev;
      return [...prev, docId];
    });
  };

  return (
    <div
      className="fixed inset-0 z-[80] flex items-end justify-center bg-black/45 p-0 sm:items-center sm:p-4"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="播客自定义编排"
        onClick={(event) => event.stopPropagation()}
        className="flex h-[90dvh] w-full max-w-2xl flex-col overflow-hidden rounded-t-2xl border shadow-2xl sm:h-[85dvh] sm:rounded-2xl"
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
            <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.14em]" style={{ color: 'var(--ps-accent)' }}>
              <Headphones className="h-4 w-4 shrink-0" />
              <span>{scope === 'single_doc' ? '单篇播客编排' : '思想织锦编排'}</span>
            </div>
            <h3 className="font-display truncate text-base font-semibold sm:text-lg">
              {studio.step === 'configure'
                ? '配置风格、主题与时长'
                : studio.episode?.theme || '大纲与分句脚本'}
            </h3>
          </div>
          <button
            type="button"
            aria-label="关闭播客编排"
            onClick={onClose}
            className="ps-btn-ghost flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-full"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto overscroll-contain px-4 py-4 sm:px-6">
          {studio.error && (
            <div
              role="alert"
              className="mb-3 flex items-start gap-2 rounded-xl border px-3 py-2.5 text-sm"
              style={{
                borderColor: 'var(--ps-danger)',
                backgroundColor: 'color-mix(in srgb, var(--ps-danger) 10%, transparent)',
                color: 'var(--ps-danger)',
              }}
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{studio.error}</span>
            </div>
          )}

          {studio.notice && (
            <div
              className="mb-3 rounded-xl border px-3 py-2.5 text-xs leading-5"
              style={{
                borderColor: 'var(--ps-border-strong)',
                backgroundColor: 'var(--ps-surface-tint)',
                color: 'var(--ps-ink-secondary)',
              }}
            >
              {studio.notice}
            </div>
          )}

          {studio.step === 'configure' && (
            <div className="space-y-5">
              <section>
                <div className="mb-2 text-xs font-semibold" style={{ color: 'var(--ps-ink-secondary)' }}>
                  播客模式
                </div>
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                  {PODCAST_MODE_OPTIONS.map((option) => {
                    const active = studio.mode === option.value;
                    return (
                      <button
                        key={option.value}
                        type="button"
                        aria-pressed={active}
                        onClick={() => studio.setMode(option.value)}
                        className="min-h-11 rounded-xl border px-3 py-2 text-left transition-colors"
                        style={{
                          borderColor: active ? 'var(--ps-accent)' : 'var(--ps-border)',
                          backgroundColor: active ? 'var(--ps-accent-soft)' : 'var(--ps-surface)',
                          color: active ? 'var(--ps-accent)' : 'var(--ps-ink)',
                        }}
                      >
                        <div className="text-sm font-semibold">{option.label}</div>
                        <div className="mt-0.5 text-[11px]" style={{ color: 'var(--ps-ink-muted)' }}>
                          {option.hint}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </section>

              <section>
                <label
                  htmlFor="podcast-focus-topic"
                  className="mb-2 block text-xs font-semibold"
                  style={{ color: 'var(--ps-ink-secondary)' }}
                >
                  焦点主题（可选，优先抽取相关原文段落）
                </label>
                <input
                  id="podcast-focus-topic"
                  type="text"
                  maxLength={120}
                  value={studio.focusTopic}
                  onChange={(event) => studio.setFocusTopic(event.target.value)}
                  placeholder="例如：混合检索延迟、量化误差边界、实验反例"
                  className="min-h-11 w-full rounded-xl border px-3 text-sm outline-none"
                  style={{
                    borderColor: 'var(--ps-border)',
                    backgroundColor: 'var(--ps-surface)',
                    color: 'var(--ps-ink)',
                  }}
                />
              </section>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <section>
                  <div className="mb-2 text-xs font-semibold" style={{ color: 'var(--ps-ink-secondary)' }}>
                    目标时长
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {PODCAST_LENGTH_OPTIONS.map((option) => (
                      <button
                        key={option.value}
                        type="button"
                        aria-pressed={studio.targetLength === option.value}
                        onClick={() => studio.setTargetLength(option.value)}
                        className="min-h-11 flex-1 rounded-xl border px-2.5 text-xs font-medium"
                        style={{
                          borderColor:
                            studio.targetLength === option.value ? 'var(--ps-accent)' : 'var(--ps-border)',
                          backgroundColor:
                            studio.targetLength === option.value ? 'var(--ps-accent-soft)' : 'var(--ps-surface)',
                          color:
                            studio.targetLength === option.value ? 'var(--ps-accent)' : 'var(--ps-ink)',
                        }}
                      >
                        {option.label}
                      </button>
                    ))}
                  </div>
                </section>

                <section>
                  <div className="mb-2 text-xs font-semibold" style={{ color: 'var(--ps-ink-secondary)' }}>
                    信息密度
                  </div>
                  <div className="flex gap-2">
                    {PODCAST_DENSITY_OPTIONS.map((option) => (
                      <button
                        key={option.value}
                        type="button"
                        aria-pressed={studio.density === option.value}
                        onClick={() => studio.setDensity(option.value)}
                        className="min-h-11 flex-1 rounded-xl border px-3 text-xs font-medium"
                        style={{
                          borderColor:
                            studio.density === option.value ? 'var(--ps-accent)' : 'var(--ps-border)',
                          backgroundColor:
                            studio.density === option.value ? 'var(--ps-accent-soft)' : 'var(--ps-surface)',
                          color:
                            studio.density === option.value ? 'var(--ps-accent)' : 'var(--ps-ink)',
                        }}
                      >
                        {option.label}
                      </button>
                    ))}
                  </div>
                </section>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <label className="block text-xs font-semibold" style={{ color: 'var(--ps-ink-secondary)' }}>
                  主持人 A
                  <select
                    value={studio.hostA}
                    onChange={(event) => studio.setHostA(event.target.value as PodcastHostVoice)}
                    className="mt-1.5 min-h-11 w-full rounded-xl border px-3 text-sm font-normal"
                    style={{
                      borderColor: 'var(--ps-border)',
                      backgroundColor: 'var(--ps-surface)',
                      color: 'var(--ps-ink)',
                    }}
                  >
                    {podcastVoices.map((voice) => (
                      <option key={voice.id} value={voice.id}>
                        {voice.name}（{voice.gender}）
                      </option>
                    ))}
                  </select>
                </label>

                <label className="block text-xs font-semibold" style={{ color: 'var(--ps-ink-secondary)' }}>
                  主持人 B
                  <select
                    value={studio.hostB}
                    onChange={(event) => studio.setHostB(event.target.value as PodcastHostVoice)}
                    className="mt-1.5 min-h-11 w-full rounded-xl border px-3 text-sm font-normal"
                    style={{
                      borderColor: 'var(--ps-border)',
                      backgroundColor: 'var(--ps-surface)',
                      color: 'var(--ps-ink)',
                    }}
                  >
                    {podcastVoices.map((voice) => (
                      <option key={voice.id} value={voice.id}>
                        {voice.name}（{voice.gender}）
                      </option>
                    ))}
                  </select>
                </label>

                <label className="block text-xs font-semibold" style={{ color: 'var(--ps-ink-secondary)' }}>
                  语速
                  <select
                    value={studio.speechRate}
                    onChange={(event) => studio.setSpeechRate(event.target.value as PodcastSpeechRate)}
                    className="mt-1.5 min-h-11 w-full rounded-xl border px-3 text-sm font-normal"
                    style={{
                      borderColor: 'var(--ps-border)',
                      backgroundColor: 'var(--ps-surface)',
                      color: 'var(--ps-ink)',
                    }}
                  >
                    {TTS_SPEECH_RATE_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              {scope === 'mind_sync' && availableDocs.length > 0 && (
                <section>
                  <div className="mb-2 flex items-center justify-between text-xs font-semibold" style={{ color: 'var(--ps-ink-secondary)' }}>
                    <span>选择源文档（1–5 篇）</span>
                    <span>已选 {studio.selectedDocIds.length}/5</span>
                  </div>
                  <div className="max-h-40 space-y-1.5 overflow-y-auto rounded-xl border p-2" style={{ borderColor: 'var(--ps-border)' }}>
                    {availableDocs.slice(0, 20).map((doc) => {
                      const checked = studio.selectedDocIds.includes(doc.id);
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

              <label
                className="flex min-h-11 cursor-pointer items-center gap-3 rounded-xl border px-3 py-2 text-sm"
                style={{ borderColor: 'var(--ps-border)', backgroundColor: 'var(--ps-surface)' }}
              >
                <input
                  type="checkbox"
                  checked={studio.useLlm}
                  onChange={(event) => studio.setUseLlm(event.target.checked)}
                  className="h-4 w-4 accent-[var(--ps-accent)]"
                />
                <span>
                  优先使用 BYOK 模型润色大纲与脚本
                  <span className="block text-xs" style={{ color: 'var(--ps-ink-muted)' }}>
                    未配置或超时时自动降级到确定性编排引擎，仍保留原文段落锚点
                  </span>
                </span>
              </label>

              {studio.recentEpisodes.length > 0 && (
                <section className="border-t pt-4" style={{ borderColor: 'var(--ps-border)' }}>
                  <div className="mb-2 text-xs font-semibold" style={{ color: 'var(--ps-ink-secondary)' }}>
                    继续编辑最近编排
                  </div>
                  <div className="space-y-2">
                    {studio.recentEpisodes.slice(0, 3).map((item) => (
                      <button
                        key={item.episode_id}
                        type="button"
                        onClick={() => studio.loadEpisode(item)}
                        className="flex min-h-11 w-full items-center justify-between gap-2 rounded-xl border px-3 py-2 text-left text-sm"
                        style={{ borderColor: 'var(--ps-border)', backgroundColor: 'var(--ps-surface)' }}
                      >
                        <div className="min-w-0">
                          <div className="truncate font-medium">{item.theme}</div>
                          <div className="text-xs" style={{ color: 'var(--ps-ink-muted)' }}>
                            v{item.revision} · {item.segments.length} 段 · 缓存 {item.cache_stats.reused_segments} 段
                          </div>
                        </div>
                        <span className="shrink-0 text-xs font-medium" style={{ color: 'var(--ps-accent)' }}>
                          载入
                        </span>
                      </button>
                    ))}
                  </div>
                </section>
              )}
            </div>
          )}

          {studio.step === 'editor' && studio.episode && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border px-3 py-2 text-xs" style={{ borderColor: 'var(--ps-border)', backgroundColor: 'var(--ps-surface-tint)' }}>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="rounded-full px-2 py-0.5 font-semibold" style={{ backgroundColor: 'var(--ps-accent-soft)', color: 'var(--ps-accent)' }}>
                    {ENGINE_LABELS[studio.episode.script_engine] || studio.episode.script_engine}
                  </span>
                  <span style={{ color: 'var(--ps-ink-secondary)' }}>v{studio.episode.revision}</span>
                </div>
                <span className="tabular-nums font-medium" style={{ color: 'var(--ps-ink)' }}>
                  复用缓存 {studio.localCacheStats.reused} 段 · 需新合成 {studio.localCacheStats.needsSynthesis} 段
                </span>
              </div>

              {studio.episode.outline.length > 0 && (
                <div className="rounded-xl border" style={{ borderColor: 'var(--ps-border)' }}>
                  <button
                    type="button"
                    onClick={() => setOutlineExpanded((prev) => !prev)}
                    className="flex min-h-11 w-full items-center justify-between px-3 text-xs font-semibold"
                    style={{ color: 'var(--ps-ink-secondary)' }}
                  >
                    <span>大纲预览（{studio.episode.outline.length} 节）</span>
                    {outlineExpanded ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
                  </button>
                  {outlineExpanded && (
                    <ol className="space-y-1 border-t px-3 py-2 text-xs" style={{ borderColor: 'var(--ps-border)', color: 'var(--ps-ink-secondary)' }}>
                      {studio.episode.outline.map((sec, idx) => (
                        <li key={sec.id}>
                          <span className="font-semibold" style={{ color: 'var(--ps-ink)' }}>
                            {idx + 1}. {sec.title}
                          </span>
                          {sec.goal ? ` — ${sec.goal}` : ''}
                        </li>
                      ))}
                    </ol>
                  )}
                </div>
              )}

              <div className="space-y-3">
                {studio.drafts.map((draft, idx) => {
                  const unchanged =
                    draft.cachedReady &&
                    draft.text.trim() === draft.originalText.trim() &&
                    draft.speaker === draft.originalSpeaker;
                  return (
                    <div
                      key={draft.localKey}
                      className="rounded-xl border p-3"
                      style={{ borderColor: 'var(--ps-border)', backgroundColor: 'var(--ps-surface)' }}
                    >
                      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() =>
                              studio.updateDraft(idx, {
                                speaker: toggleSegmentSpeaker(draft.speaker),
                              })
                            }
                            className="ps-btn-secondary min-h-11 px-3 text-xs font-semibold"
                          >
                            {draft.speaker}
                          </button>
                          <span className="text-[11px]" style={{ color: unchanged ? 'var(--ps-accent)' : 'var(--ps-ink-muted)' }}>
                            {unchanged ? '命中缓存' : '待合成'}
                          </span>
                        </div>
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            aria-label="上移"
                            disabled={idx === 0}
                            onClick={() => studio.moveDraft(idx, -1)}
                            className="ps-btn-ghost flex min-h-11 min-w-11 items-center justify-center rounded-lg disabled:opacity-40"
                          >
                            <ArrowUp className="h-4 w-4" />
                          </button>
                          <button
                            type="button"
                            aria-label="下移"
                            disabled={idx === studio.drafts.length - 1}
                            onClick={() => studio.moveDraft(idx, 1)}
                            className="ps-btn-ghost flex min-h-11 min-w-11 items-center justify-center rounded-lg disabled:opacity-40"
                          >
                            <ArrowDown className="h-4 w-4" />
                          </button>
                          <button
                            type="button"
                            aria-label="删除本句"
                            disabled={studio.drafts.length <= 1}
                            onClick={() => studio.removeDraft(idx)}
                            className="ps-btn-ghost flex min-h-11 min-w-11 items-center justify-center rounded-lg disabled:opacity-40"
                          >
                            <Trash2 className="h-4 w-4" />
                          </button>
                        </div>
                      </div>

                      <textarea
                        value={draft.text}
                        maxLength={600}
                        rows={3}
                        aria-label={`第 ${idx + 1} 句台词`}
                        onChange={(event) => studio.updateDraft(idx, { text: event.target.value })}
                        className="w-full resize-y rounded-lg border px-3 py-2 text-sm leading-6 outline-none"
                        style={{
                          borderColor: 'var(--ps-border)',
                          backgroundColor: 'var(--ps-surface-raised)',
                          color: 'var(--ps-ink)',
                        }}
                      />

                      {draft.evidence_refs.length > 0 && (
                        <div className="mt-2 flex flex-wrap gap-1.5">
                          {draft.evidence_refs.map((ref, rIdx) => (
                            <button
                              key={`${ref.doc_id}-${ref.paragraph_id ?? ref.paragraph_index ?? rIdx}`}
                              type="button"
                              onClick={() => onJumpToEvidence?.(ref)}
                              className="inline-flex min-h-11 items-center gap-1 rounded-full border px-2.5 text-[11px]"
                              style={{
                                borderColor: 'var(--ps-border)',
                                color: 'var(--ps-ink-secondary)',
                              }}
                            >
                              <BookOpen className="h-3 w-3 shrink-0" />
                              <span className="max-w-[180px] truncate">
                                {ref.doc_title || '原文'}{ref.paragraph_index !== null ? ` · 第${ref.paragraph_index + 1}段` : ''}
                              </span>
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>

              <button
                type="button"
                onClick={studio.addDraft}
                className="ps-btn-secondary flex min-h-11 w-full items-center justify-center gap-1.5 text-sm"
              >
                <Plus className="h-4 w-4" />
                <span>添加一句台词</span>
              </button>
            </div>
          )}

          {(studio.step === 'synthesizing' || studio.step === 'partial_failed' || studio.step === 'ready') &&
            studio.episode && (
              <div className="space-y-4">
                <div className="rounded-xl border p-3 text-sm" style={{ borderColor: 'var(--ps-border)', backgroundColor: 'var(--ps-surface-tint)' }}>
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 font-semibold">
                      {studio.step === 'synthesizing' && <Loader2 className="h-4 w-4 animate-spin text-[color:var(--ps-accent)]" />}
                      {studio.step === 'ready' && <CheckCircle2 className="h-4 w-4 text-[color:var(--ps-accent)]" />}
                      {studio.step === 'partial_failed' && <AlertCircle className="h-4 w-4 text-[color:var(--ps-danger)]" />}
                      <span>
                        {studio.step === 'synthesizing'
                          ? '正在按片段增量合成音频...'
                          : studio.step === 'ready'
                            ? `合成完成（${studio.episode.duration_sec} 秒）`
                            : '部分片段合成失败，成功片段已保留'}
                      </span>
                    </div>
                    <span className="tabular-nums text-xs" style={{ color: 'var(--ps-ink-muted)' }}>
                      缓存 {studio.episode.cache_stats.reused_segments} / {studio.episode.cache_stats.total_segments}
                    </span>
                  </div>
                </div>

                <div className="space-y-2">
                  {studio.episode.segments.map((seg, idx) => (
                    <div
                      key={seg.segment_id}
                      className="rounded-xl border px-3 py-2.5 text-sm"
                      style={{
                        borderColor: seg.status === 'failed' ? 'var(--ps-danger)' : 'var(--ps-border)',
                        backgroundColor: 'var(--ps-surface)',
                      }}
                    >
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <span className="font-semibold">
                          #{idx + 1} {seg.speaker}
                        </span>
                        <span
                          style={{
                            color:
                              seg.status === 'failed'
                                ? 'var(--ps-danger)'
                                : seg.status === 'ready'
                                  ? 'var(--ps-accent)'
                                  : 'var(--ps-ink-muted)',
                          }}
                        >
                          {seg.status === 'ready'
                            ? seg.cache_hit
                              ? '已就绪（复用缓存）'
                              : '已就绪'
                            : seg.status === 'failed'
                              ? seg.error_message || '合成失败'
                              : seg.status === 'synthesizing'
                                ? '合成中…'
                                : '等待合成'}
                        </span>
                      </div>
                      <p className="mt-1 text-xs leading-5" style={{ color: 'var(--ps-ink-secondary)' }}>
                        {seg.text}
                      </p>
                    </div>
                  ))}
                </div>
              </div>
            )}
        </div>

        <div
          className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t px-4 py-3 sm:px-6"
          style={{ borderColor: 'var(--ps-border)', backgroundColor: 'var(--ps-surface-raised)' }}
        >
          {studio.step === 'configure' && (
            <>
              <button type="button" onClick={onClose} className="ps-btn-secondary min-h-11 px-4 text-sm">
                取消
              </button>
              <button
                type="button"
                disabled={studio.busy}
                onClick={() => void studio.generatePlan()}
                className="ps-btn-primary inline-flex min-h-11 items-center gap-1.5 px-4 text-sm disabled:opacity-60"
              >
                {studio.busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}
                <span>生成大纲与脚本（不耗 TTS）</span>
              </button>
            </>
          )}

          {studio.step === 'editor' && (
            <>
              <button
                type="button"
                onClick={() => studio.setStep('configure')}
                className="ps-btn-secondary min-h-11 px-4 text-sm"
              >
                返回配置
              </button>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={studio.busy}
                  onClick={() => void studio.saveScript()}
                  className="ps-btn-secondary inline-flex min-h-11 items-center gap-1.5 px-3 text-sm disabled:opacity-60"
                >
                  <Save className="h-4 w-4" />
                  <span>保存脚本</span>
                </button>
                <button
                  type="button"
                  disabled={studio.busy}
                  onClick={() => void studio.startSynthesis()}
                  className="ps-btn-primary inline-flex min-h-11 items-center gap-1.5 px-4 text-sm disabled:opacity-60"
                >
                  {studio.busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Headphones className="h-4 w-4" />}
                  <span>增量合成音频</span>
                </button>
              </div>
            </>
          )}

          {studio.step === 'synthesizing' && (
            <button type="button" onClick={onClose} className="ps-btn-secondary ml-auto min-h-11 px-4 text-sm">
              后台继续，先关闭
            </button>
          )}

          {studio.step === 'partial_failed' && (
            <>
              <button
                type="button"
                onClick={() => studio.setStep('editor')}
                className="ps-btn-secondary min-h-11 px-4 text-sm"
              >
                编辑脚本
              </button>
              <button
                type="button"
                disabled={studio.busy}
                onClick={() => void studio.startSynthesis({ onlyFailed: true })}
                className="ps-btn-primary inline-flex min-h-11 items-center gap-1.5 px-4 text-sm disabled:opacity-60"
              >
                <RotateCw className="h-4 w-4" />
                <span>仅重试失败段（{studio.failedSegmentIds.length}）</span>
              </button>
            </>
          )}

          {studio.step === 'ready' && studio.episode && (
            <>
              <button
                type="button"
                onClick={() => studio.setStep('editor')}
                className="ps-btn-secondary min-h-11 px-4 text-sm"
              >
                编辑脚本再合成
              </button>
              <button
                type="button"
                onClick={() => void onEpisodeReady(studio.episode!)}
                className="ps-btn-primary inline-flex min-h-11 items-center gap-1.5 px-4 text-sm"
              >
                <Play className="h-4 w-4" />
                <span>立即播放</span>
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
