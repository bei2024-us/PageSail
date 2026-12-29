import { useShallow } from 'zustand/react/shallow';
import { useEffect, useRef, useState } from 'react';
import { motion } from 'motion/react';
import { ArrowLeft, BookOpen, Play, Square, Headphones, MessageCircle, RotateCcw, Check, Moon, SlidersHorizontal, Sun } from 'lucide-react';
import { AESTHETIC_PRESETS, getArtworkPath } from '../lib/aestheticPreferences';
import { cn } from '../lib/utils';
import { useAppStore } from '../store/useAppStore';
import {
  FONT_SIZE_MAX,
  FONT_SIZE_MIN,
  LINE_HEIGHT_OPTIONS,
  resolveParagraphSpacingClass,
  resolveReadingWidthClass,
  type ParagraphSpacing,
  type ReadingWidth,
} from '../lib/readingPreferences';
import { ANSWER_LENGTH_OPTIONS, EVIDENCE_DENSITY_OPTIONS } from '../lib/readerQaPreferences';
import { PodcastPicker, VoiceLabel, speedOptions } from '../components/PodcastPicker';
import { FontPackManagerCard } from '../components/FontPackManagerCard';
import ByokSettingsCard from '../components/ByokSettingsCard';
import { DEFAULT_TTS_PREFERENCES, podcastVoices, TTS_SPEECH_RATE_OPTIONS } from '../lib/ttsPreferences';
import type { PodcastPresetId } from '../lib/podcastPresets';
import {
  PODCAST_DENSITY_OPTIONS,
  PODCAST_HOST_MODE_OPTIONS,
  PODCAST_LENGTH_OPTIONS,
  PODCAST_MODE_OPTIONS,
  type PodcastDensity,
  type PodcastHostMode,
  type PodcastHostVoice,
  type PodcastLength,
  type PodcastMode,
  type PodcastSpeechRate,
} from '../types/podcastStudio';

type SettingsSectionMeta = {
  key: string;
  title: string;
  eyebrow: string;
  description: string;
  icon: typeof BookOpen;
  placeholder: string;
};

const PENDING_SECTIONS: SettingsSectionMeta[] = [
  {
    key: 'feedback',
    title: '反馈',
    eyebrow: 'Feedback',
    description: '对 RAG 命中、问答与网页导入的轻量反馈设置。',
    icon: MessageCircle,
    placeholder: '即将开放：反馈入口偏好，当前可直接在阅读页使用有用 / 无用按钮。',
  },
];
const SHOW_PENDING_SETTINGS = import.meta.env.DEV;

export default function Settings({ onBack }: { onBack: () => void }) {
  const {
    theme,
    setAesthetic,
    aesthetic,
    toggleTheme,
    readingPreferences,
    updateReadingPreferences,
    resetReadingPreferences,
    readerQaPreferences,
    updateReaderQaPreferences,
    resetReaderQaPreferences,
    ttsPreferences,
    updateTtsPreferences,
    podcastPresetStore,
    updatePodcastPreset,
    setDefaultPodcastPreset,
    resetPodcastPresets,
    settingsFocusSection,
    setSettingsFocusSection,
  } = useAppStore(useShallow((state) => ({
    theme: state.theme,
    setAesthetic: state.setAesthetic,
    aesthetic: state.aesthetic,
    toggleTheme: state.toggleTheme,
    readingPreferences: state.readingPreferences,
    updateReadingPreferences: state.updateReadingPreferences,
    resetReadingPreferences: state.resetReadingPreferences,
    readerQaPreferences: state.readerQaPreferences,
    updateReaderQaPreferences: state.updateReaderQaPreferences,
    resetReaderQaPreferences: state.resetReaderQaPreferences,
    ttsPreferences: state.ttsPreferences,
    updateTtsPreferences: state.updateTtsPreferences,
    podcastPresetStore: state.podcastPresetStore,
    updatePodcastPreset: state.updatePodcastPreset,
    setDefaultPodcastPreset: state.setDefaultPodcastPreset,
    resetPodcastPresets: state.resetPodcastPresets,
    settingsFocusSection: state.settingsFocusSection,
    setSettingsFocusSection: state.setSettingsFocusSection,
  })));
  const [activePresetId, setActivePresetId] = useState<PodcastPresetId>(
    podcastPresetStore.defaultPresetId,
  );
  const activePreset =
    podcastPresetStore.presets.find((preset) => preset.id === activePresetId) ??
    podcastPresetStore.presets[0];

  useEffect(() => {
    if (!settingsFocusSection) return;
    const targetId =
      settingsFocusSection === 'byok' ? 'settings-section-byok' : 'settings-section-podcast';
    const frame = window.requestAnimationFrame(() => {
      document.getElementById(targetId)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      setSettingsFocusSection(null);
    });
    return () => window.cancelAnimationFrame(frame);
  }, [settingsFocusSection, setSettingsFocusSection]);
  const preview = useRef<HTMLAudioElement | null>(null);
  const [playingPreview, setPlayingPreview] = useState('');
  const [previewError, setPreviewError] = useState('');
  useEffect(() => () => { preview.current?.pause(); }, []);
  useEffect(() => {
    if (preview.current) preview.current.playbackRate = ttsPreferences.playbackRate;
  }, [ttsPreferences.playbackRate]);
  function stopPreview() {
    preview.current?.pause();
    preview.current = null;
    setPlayingPreview('');
    setPreviewError('');
  }
  async function playPreview(host: string, voice: string) {
    const wasPlaying = host === playingPreview;
    stopPreview();
    if (wasPlaying) return;
    useAppStore.getState().pausePlayback();
    const audio = new Audio(import.meta.env.BASE_URL + 'voice-previews/' + encodeURIComponent(voice) + '.mp3');
    audio.defaultPlaybackRate = ttsPreferences.playbackRate;
    audio.playbackRate = ttsPreferences.playbackRate;
    audio.preservesPitch = true;
    preview.current = audio;
    setPlayingPreview(host);
    audio.onended = () => { if (preview.current === audio) stopPreview(); };
    try { await audio.play(); }
    catch { if (preview.current === audio) { stopPreview(); setPreviewError('此版本尚未包含该音色的试听。'); } }
  }
  const isDarkMode = theme === 'dark';

  const segmentClass = (active: boolean) =>
    cn('min-h-9 flex-1 text-xs tabular-nums', active ? 'ps-btn-primary' : 'ps-btn-ghost');
  const segmentGroupClass = 'flex gap-1 rounded-[var(--ps-radius-control)] bg-[var(--ps-bg-subtle)] p-1';

  return (
    <motion.div
      initial={{ opacity: 0.85 }}
      animate={{ opacity: 1 }}
      transition={{ duration: 0.12 }}
      className="min-h-screen bg-[var(--ps-bg)] font-sans text-[color:var(--ps-ink)]"
    >
      <header className="mx-auto flex max-w-[920px] items-center gap-3 px-4 pt-6 sm:px-6 lg:pt-9">
        <button type="button" onClick={onBack} aria-label="返回" className="ps-btn-ghost size-10 lg:hidden">
          <ArrowLeft size={20} />
        </button>
        <div>
          <h1 className="font-display text-[26px] font-semibold tracking-tight">偏好设置</h1>
          <p className="mt-1 text-[13.5px] text-[color:var(--ps-ink-muted)]">
            定制视觉风格、阅读字体与模型接入。
          </p>
        </div>
      </header>

      <div className="settings-grid mx-auto flex max-w-[920px] flex-col gap-6 px-4 pb-16 pt-6 sm:px-6">
        <section className="ps-card p-4 sm:p-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <p className="text-[11px] font-medium uppercase tracking-[0.16em] text-[color:var(--ps-ink-muted)]">Appearance</p>
              <h2 className="mt-1 font-display text-lg font-semibold">外观与主题风格</h2>
            </div>
            <div role="group" aria-label="明暗模式" className={segmentGroupClass}>
              <button type="button" aria-pressed={!isDarkMode} onClick={() => isDarkMode && toggleTheme()}
                className={cn(segmentClass(!isDarkMode), 'min-w-20')}>
                <Sun size={15} />浅色
              </button>
              <button type="button" aria-pressed={isDarkMode} onClick={() => !isDarkMode && toggleTheme()}
                className={cn(segmentClass(isDarkMode), 'min-w-20')}>
                <Moon size={15} />深色
              </button>
            </div>
          </div>
          <div className="mt-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {AESTHETIC_PRESETS.map(({ id, name, enName, desc, swatches }) => {
              const active = aesthetic === id;
              return (
                <button key={id} type="button" aria-pressed={active} onClick={() => setAesthetic(id)}
                  className={cn(
                    'flex flex-col rounded-[var(--ps-radius-panel)] border p-3 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ps-accent)]',
                    active
                      ? 'border-[var(--ps-accent)] bg-[var(--ps-accent-soft)]'
                      : 'border-[var(--ps-border)] hover:border-[var(--ps-border-strong)] hover:bg-[var(--ps-surface-tint)]',
                  )}
                >
                  <span className="relative mb-3 block h-20 w-full overflow-hidden rounded-[var(--ps-radius-control)] border border-[var(--ps-border)]">
                    <img
                      src={getArtworkPath(id, 'heroBanner')}
                      alt=""
                      loading="lazy"
                      className="ps-artwork-adaptive size-full object-cover object-right"
                    />
                    {active && (
                      <span
                        aria-hidden="true"
                        className="absolute right-2 top-2 grid size-6 place-items-center rounded-full bg-[var(--ps-accent)] text-[color:var(--ps-accent-ink)] shadow-sm"
                      >
                        <Check size={14} />
                      </span>
                    )}
                  </span>
                  <span aria-hidden="true" className="mb-2 flex items-center gap-1.5">
                    {Object.entries(swatches).map(([key, color]) => (
                      <span key={key} className="size-4 rounded-full border border-[var(--ps-border)]" style={{ backgroundColor: color }} />
                    ))}
                  </span>
                  <span className="font-display text-sm font-semibold">{name}</span>
                  <span className="mt-0.5 text-[11px] text-[color:var(--ps-ink-muted)]">{enName}</span>
                  <span className="mt-1.5 text-xs leading-5 text-[color:var(--ps-ink-secondary)]">{desc}</span>
                </button>
              );
            })}
          </div>
          <p className="mt-3 text-xs leading-5 text-[color:var(--ps-ink-muted)]">
            内置 8 套主题均支持浅色 / 深色双模式与独立场景插画，未来亦可接入自定义 DIY 模板。
          </p>
        </section>

        <FontPackManagerCard />

        <section className="ps-card min-w-0 p-4 sm:p-6">
          <div className="flex items-start justify-between gap-3">
            <div>
              <p className="text-[11px] font-medium uppercase tracking-[0.16em] text-[color:var(--ps-ink-muted)]">
                Reading
              </p>
              <h2 className="mt-1 font-display text-lg font-semibold">
                阅读偏好
              </h2>
              <p className="mt-1 text-sm leading-6 text-[color:var(--ps-ink-secondary)]">
                字体大小、行距、段落间距与阅读宽度，仅保存在本机并对所有文章生效。
              </p>
            </div>
            <div className="grid size-10 shrink-0 place-items-center rounded-[var(--ps-radius-control)] bg-[var(--ps-accent-soft)] text-[color:var(--ps-accent)]">
              <BookOpen className="h-5 w-5" />
            </div>
          </div>
          <div className="reading-controls mt-4 space-y-5">
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-sm font-medium text-[color:var(--ps-ink-secondary)]">字号</span>
                <span className="text-xs text-[color:var(--ps-ink-muted)]">
                  {readingPreferences.fontSize}px
                </span>
              </div>
              <div className="flex items-center gap-3">
                <span className="text-sm text-[color:var(--ps-ink-muted)]">A</span>
                <input
                  type="range"
                  min={FONT_SIZE_MIN}
                  max={FONT_SIZE_MAX}
                  value={readingPreferences.fontSize}
                  onChange={(event) => updateReadingPreferences({ fontSize: Number(event.target.value) })}
                  aria-label="字号"
                  className="min-w-0 flex-1 cursor-pointer accent-[var(--ps-accent)]"
                />
                <span className="text-lg text-[color:var(--ps-ink-muted)]">A</span>
              </div>
            </div>

            <div className="space-y-2">
              <span className="text-sm font-medium text-[color:var(--ps-ink-secondary)]">行距</span>
              <div className={segmentGroupClass}>
                {LINE_HEIGHT_OPTIONS.map((option, index) => (
                  <button
                    key={option}
                    onClick={() => updateReadingPreferences({ lineHeight: option })}
                    aria-pressed={readingPreferences.lineHeight === option}
                    className={segmentClass(readingPreferences.lineHeight === option)}
                  >
                    {['紧凑', '标准', '宽松'][index]}（{option}）
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-2">
              <span className="text-sm font-medium text-[color:var(--ps-ink-secondary)]">段落密度</span>
              <div className={segmentGroupClass}>
                {(['compact', 'standard', 'relaxed'] as ParagraphSpacing[]).map((option, index) => (
                  <button
                    key={option}
                    onClick={() => updateReadingPreferences({ paragraphSpacing: option })}
                    aria-pressed={readingPreferences.paragraphSpacing === option}
                    className={segmentClass(readingPreferences.paragraphSpacing === option)}
                  >
                    {['紧凑', '标准', '宽松'][index]}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-2">
              <span className="text-sm font-medium text-[color:var(--ps-ink-secondary)]">阅读宽度</span>
              <div className={segmentGroupClass}>
                {(['standard', 'wide'] as ReadingWidth[]).map((option, index) => (
                  <button
                    key={option}
                    onClick={() => updateReadingPreferences({ readingWidth: option })}
                    aria-pressed={readingPreferences.readingWidth === option}
                    className={segmentClass(readingPreferences.readingWidth === option)}
                  >
                    {['标准', '加宽'][index]}
                  </button>
                ))}
              </div>
            </div>

            <div className="overflow-x-auto ps-card-subtle px-4 py-4">
              <div
                className={cn(
                  'mx-auto transition-[max-width,width] duration-300',
                  resolveReadingWidthClass(readingPreferences.readingWidth),
                  readingPreferences.readingWidth === 'standard' ? 'w-[88%]' : 'w-full',
                )}
              >
                <div
                  className={cn(
                    'font-serif tracking-[0.02em] transition-all',
                    resolveParagraphSpacingClass(readingPreferences.paragraphSpacing),
                    'text-[color:var(--ps-ink-secondary)]',
                  )}
                  style={{ fontSize: `${readingPreferences.fontSize}px`, lineHeight: readingPreferences.lineHeight }}
                >
                  <p>阅读像沿着一条安静的小径前行，合适的留白让思绪有停驻的地方。</p>
                  <p>调整段落密度时，这几段文字会真实拉近或散开，帮助你感受阅读节奏。</p>
                  <p>切换阅读宽度，正文容器也会按阅读页的同一规则变宽或变窄。</p>
                </div>
              </div>
            </div>

            <button
              onClick={resetReadingPreferences}
              className="ps-btn-secondary px-4 py-2 text-xs"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              恢复默认排版
            </button>
          </div>
        </section>

        <section className="ps-card min-w-0 p-4 sm:p-6">
          <div className="flex items-start justify-between gap-3">
            <div>
              <p className="text-[11px] font-medium uppercase tracking-[0.16em] text-[color:var(--ps-ink-muted)]">
                Reader QA
              </p>
              <h2 className="mt-1 font-display text-lg font-semibold">
                AI 回答偏好
              </h2>
              <p className="mt-1 text-sm leading-6 text-[color:var(--ps-ink-secondary)]">
                控制 Reader 问答的回答长度和证据展开程度，来源行仍会保留。
              </p>
            </div>
            <div className="grid size-10 shrink-0 place-items-center rounded-[var(--ps-radius-control)] bg-[var(--ps-accent-soft)] text-[color:var(--ps-accent)]">
              <SlidersHorizontal className="h-5 w-5" />
            </div>
          </div>
          <div className="mt-4 space-y-5">
            <div className="space-y-2">
              <span className="text-sm font-medium text-[color:var(--ps-ink-secondary)]">回答长度</span>
              <div className={segmentGroupClass}>
                {ANSWER_LENGTH_OPTIONS.map((option) => (
                  <button
                    key={option.value}
                    onClick={() => updateReaderQaPreferences({ answerLength: option.value })}
                    aria-pressed={readerQaPreferences.answerLength === option.value}
                    className={segmentClass(readerQaPreferences.answerLength === option.value)}
                    title={option.helper}
                  >
                    {option.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-2">
              <span className="text-sm font-medium text-[color:var(--ps-ink-secondary)]">证据密度</span>
              <div className={segmentGroupClass}>
                {EVIDENCE_DENSITY_OPTIONS.map((option) => (
                  <button
                    key={option.value}
                    onClick={() => updateReaderQaPreferences({ evidenceDensity: option.value })}
                    aria-pressed={readerQaPreferences.evidenceDensity === option.value}
                    className={segmentClass(readerQaPreferences.evidenceDensity === option.value)}
                    title={option.helper}
                  >
                    {option.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="ps-card-subtle px-4 py-3 text-sm leading-6 text-[color:var(--ps-ink-secondary)]">
              当前：{ANSWER_LENGTH_OPTIONS.find((option) => option.value === readerQaPreferences.answerLength)?.label}
              回答 · {EVIDENCE_DENSITY_OPTIONS.find((option) => option.value === readerQaPreferences.evidenceDensity)?.label}
              证据
            </div>

            <button
              onClick={resetReaderQaPreferences}
              className="ps-btn-secondary px-4 py-2 text-xs"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              恢复默认回答偏好
            </button>
          </div>
        </section>

        <section id="settings-section-podcast" className="ps-card min-w-0 p-4 sm:p-6">
          <div className="flex items-start justify-between gap-3">
            <div>
              <p className="text-[11px] font-medium uppercase tracking-[0.16em] text-[color:var(--ps-ink-muted)]">
                Podcast Presets
              </p>
              <h2 className="mt-1 font-display text-lg font-semibold">
                播客预设配置（3 套方案）
              </h2>
              <p className="mt-1 text-sm leading-6 text-[color:var(--ps-ink-secondary)]">
                设置好后，生成伴读播客和思想织锦时会默认选用你的默认方案，也可在弹窗内 1 秒切换。
              </p>
            </div>
            <div className="grid size-10 shrink-0 place-items-center rounded-[var(--ps-radius-control)] bg-[var(--ps-accent-soft)] text-[color:var(--ps-accent)]">
              <Headphones size={18} />
            </div>
          </div>

          <div className="mt-4 space-y-5">
            <div className="space-y-2">
              <span id="podcast-speed-label" className="text-sm font-medium">播放与试听倍速</span>
              <div role="group" aria-labelledby="podcast-speed-label" className={segmentGroupClass}>
                {speedOptions.map(({ value, label }) => (
                  <button
                    key={value}
                    type="button"
                    aria-pressed={ttsPreferences.playbackRate === Number(value)}
                    className={cn(segmentClass(ttsPreferences.playbackRate === Number(value)), 'min-h-11')}
                    onClick={() => updateTtsPreferences({ playbackRate: Number(value) })}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            <div className="border-t border-[var(--ps-border)] pt-4 space-y-4">
              <div role="tablist" aria-label="播客预设槽位" className="grid grid-cols-3 gap-2">
                {podcastPresetStore.presets.map((preset) => {
                  const selected = preset.id === activePreset.id;
                  const isDefault = preset.id === podcastPresetStore.defaultPresetId;
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      role="tab"
                      aria-selected={selected}
                      onClick={() => {
                        stopPreview();
                        setActivePresetId(preset.id);
                      }}
                      className="flex min-h-11 flex-col items-center justify-center rounded-xl border px-2 py-2 text-center transition-colors"
                      style={{
                        borderColor: selected ? 'var(--ps-accent)' : 'var(--ps-border)',
                        backgroundColor: selected ? 'var(--ps-accent-soft)' : 'var(--ps-surface)',
                        color: selected ? 'var(--ps-accent)' : 'var(--ps-ink)',
                      }}
                    >
                      <span className="w-full truncate text-xs font-semibold">{preset.name}</span>
                      <span className="mt-0.5 text-[10px]" style={{ color: selected ? 'var(--ps-accent)' : 'var(--ps-ink-muted)' }}>
                        {isDefault ? '默认 · ' : ''}
                        {preset.hostMode === 'solo' ? '单人' : '双人'}
                      </span>
                    </button>
                  );
                })}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <label className="min-w-0 flex-1 text-xs font-medium text-[color:var(--ps-ink-secondary)]">
                  方案名称
                  <input
                    type="text"
                    maxLength={24}
                    value={activePreset.name}
                    onChange={(event) => updatePodcastPreset(activePreset.id, { name: event.target.value })}
                    className="mt-1 min-h-11 w-full rounded-xl border px-3 text-sm text-[color:var(--ps-ink)] outline-none"
                    style={{ borderColor: 'var(--ps-border)', backgroundColor: 'var(--ps-surface)' }}
                  />
                </label>
                <button
                  type="button"
                  disabled={activePreset.id === podcastPresetStore.defaultPresetId}
                  onClick={() => setDefaultPodcastPreset(activePreset.id)}
                  className={cn(
                    'mt-5 min-h-11 shrink-0 px-3 text-xs font-medium',
                    activePreset.id === podcastPresetStore.defaultPresetId ? 'ps-btn-primary opacity-80' : 'ps-btn-secondary',
                  )}
                >
                  {activePreset.id === podcastPresetStore.defaultPresetId ? '当前默认' : '设为默认方案'}
                </button>
              </div>

              <div className="space-y-2">
                <span className="text-sm font-medium">主持形式</span>
                <div className="grid grid-cols-2 gap-2">
                  {PODCAST_HOST_MODE_OPTIONS.map((option) => {
                    const active = activePreset.hostMode === option.value;
                    return (
                      <button
                        key={option.value}
                        type="button"
                        aria-pressed={active}
                        onClick={() => {
                          stopPreview();
                          updatePodcastPreset(activePreset.id, { hostMode: option.value as PodcastHostMode });
                        }}
                        className="min-h-11 rounded-xl border px-3 py-2 text-left transition-colors"
                        style={{
                          borderColor: active ? 'var(--ps-accent)' : 'var(--ps-border)',
                          backgroundColor: active ? 'var(--ps-accent-soft)' : 'var(--ps-surface)',
                          color: active ? 'var(--ps-accent)' : 'var(--ps-ink)',
                        }}
                      >
                        <div className="text-sm font-semibold">{option.label}</div>
                        <div className="text-[11px]" style={{ color: 'var(--ps-ink-muted)' }}>{option.hint}</div>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="space-y-3">
                {(activePreset.hostMode === 'solo' ? (['hostA'] as const) : (['hostA', 'hostB'] as const)).map((host) => {
                  const label = activePreset.hostMode === 'solo'
                    ? '主持人音色'
                    : '主持人 ' + (host === 'hostA' ? 'A' : 'B');
                  const listening = playingPreview === host;
                  const voiceId = activePreset[host];
                  const selected = podcastVoices.find((v) => v.id === voiceId) ?? podcastVoices[0];
                  return (
                    <div key={host} className="space-y-2">
                      <div className="text-sm font-medium">{label}</div>
                      <div className="flex flex-wrap items-center gap-2">
                        <div className="ps-card-subtle min-w-0 basis-full px-3 py-2 sm:flex-1">
                          <VoiceLabel name={selected.name + ' ' + selected.id} gender={selected.gender} />
                        </div>
                        <button
                          type="button"
                          aria-label={(listening ? '停止试听' : '试听') + label}
                          aria-pressed={listening}
                          className={cn('min-h-11 min-w-11 shrink-0', listening ? 'ps-btn-primary' : 'ps-btn-secondary')}
                          onClick={() => void playPreview(host, voiceId)}
                        >
                          {listening ? <Square size={14} fill="currentColor" /> : <Play size={12} fill="currentColor" className="ml-px" />}
                        </button>
                        <PodcastPicker
                          label={'选择' + label}
                          value={voiceId}
                          options={podcastVoices.map((v) => ({ value: v.id, label: v.name + ' ' + v.id, gender: v.gender }))}
                          onChange={(value) => {
                            stopPreview();
                            updatePodcastPreset(activePreset.id, { [host]: value as PodcastHostVoice });
                            updateTtsPreferences({ [host]: value });
                          }}
                        />
                      </div>
                    </div>
                  );
                })}
                {previewError && <p role="status" className="text-xs text-[color:var(--ps-danger)]">{previewError}</p>}
              </div>

              <div className="space-y-2">
                <span className="text-sm font-medium">内容模式</span>
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                  {PODCAST_MODE_OPTIONS.map((option) => {
                    const active = activePreset.mode === option.value;
                    return (
                      <button
                        key={option.value}
                        type="button"
                        aria-pressed={active}
                        onClick={() => updatePodcastPreset(activePreset.id, { mode: option.value as PodcastMode })}
                        className="min-h-11 rounded-xl border px-3 py-2 text-left transition-colors"
                        style={{
                          borderColor: active ? 'var(--ps-accent)' : 'var(--ps-border)',
                          backgroundColor: active ? 'var(--ps-accent-soft)' : 'var(--ps-surface)',
                          color: active ? 'var(--ps-accent)' : 'var(--ps-ink)',
                        }}
                      >
                        <div className="text-xs font-semibold">{option.label}</div>
                        <div className="text-[11px]" style={{ color: 'var(--ps-ink-muted)' }}>{option.hint}</div>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <label className="block text-xs font-medium text-[color:var(--ps-ink-secondary)]">
                  目标时长
                  <select
                    value={activePreset.targetLength}
                    onChange={(event) =>
                      updatePodcastPreset(activePreset.id, { targetLength: event.target.value as PodcastLength })
                    }
                    className="mt-1 min-h-11 w-full rounded-xl border px-3 text-sm font-normal text-[color:var(--ps-ink)]"
                    style={{ borderColor: 'var(--ps-border)', backgroundColor: 'var(--ps-surface)' }}
                  >
                    {PODCAST_LENGTH_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>{opt.label}</option>
                    ))}
                  </select>
                </label>

                <label className="block text-xs font-medium text-[color:var(--ps-ink-secondary)]">
                  信息密度
                  <select
                    value={activePreset.density}
                    onChange={(event) =>
                      updatePodcastPreset(activePreset.id, { density: event.target.value as PodcastDensity })
                    }
                    className="mt-1 min-h-11 w-full rounded-xl border px-3 text-sm font-normal text-[color:var(--ps-ink)]"
                    style={{ borderColor: 'var(--ps-border)', backgroundColor: 'var(--ps-surface)' }}
                  >
                    {PODCAST_DENSITY_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>{opt.label}</option>
                    ))}
                  </select>
                </label>

                <label className="block text-xs font-medium text-[color:var(--ps-ink-secondary)]">
                  生成语速
                  <select
                    value={activePreset.speechRate}
                    onChange={(event) => {
                      const nextRate = event.target.value as PodcastSpeechRate;
                      updatePodcastPreset(activePreset.id, { speechRate: nextRate });
                      updateTtsPreferences({ speechRate: nextRate });
                    }}
                    className="mt-1 min-h-11 w-full rounded-xl border px-3 text-sm font-normal text-[color:var(--ps-ink)]"
                    style={{ borderColor: 'var(--ps-border)', backgroundColor: 'var(--ps-surface)' }}
                  >
                    {TTS_SPEECH_RATE_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>{opt.label}</option>
                    ))}
                  </select>
                </label>
              </div>

              <label className="block text-xs font-medium text-[color:var(--ps-ink-secondary)]">
                默认焦点偏好（可选）
                <input
                  type="text"
                  maxLength={120}
                  value={activePreset.defaultFocusTopic}
                  onChange={(event) =>
                    updatePodcastPreset(activePreset.id, { defaultFocusTopic: event.target.value })
                  }
                  placeholder="例如：优先讲清楚现实应用与边界条件"
                  className="mt-1 min-h-11 w-full rounded-xl border px-3 text-sm font-normal text-[color:var(--ps-ink)] outline-none"
                  style={{ borderColor: 'var(--ps-border)', backgroundColor: 'var(--ps-surface)' }}
                />
              </label>
            </div>

            <button
              type="button"
              onClick={() => {
                stopPreview();
                resetPodcastPresets();
                setActivePresetId('preset-1');
                const { hostA, hostB, speechRate } = DEFAULT_TTS_PREFERENCES;
                updateTtsPreferences({ hostA, hostB, speechRate });
              }}
              className="ps-btn-secondary min-h-11 px-4 py-2 text-xs"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              恢复出厂预设
            </button>
          </div>
        </section>

        <div id="settings-section-byok">
          <ByokSettingsCard isDarkMode={isDarkMode} />
        </div>

        {SHOW_PENDING_SETTINGS && PENDING_SECTIONS.map(({ key, title, eyebrow, description, icon: Icon, placeholder }) => (
          <section
            key={key}
            className="ps-card min-w-0 p-4 sm:p-6"
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="text-[11px] font-medium uppercase tracking-[0.16em] text-[color:var(--ps-ink-muted)]">
                  {eyebrow}
                </p>
                <h2 className="mt-1 font-display text-lg font-semibold">
                  {title}
                </h2>
                <p className="mt-1 text-sm leading-6 text-[color:var(--ps-ink-secondary)]">
                  {description}
                </p>
              </div>
              <div className="grid size-10 shrink-0 place-items-center rounded-[var(--ps-radius-control)] bg-[var(--ps-accent-soft)] text-[color:var(--ps-accent)]">
                <Icon className="h-5 w-5" />
              </div>
            </div>
            <div className="mt-4 ps-card-subtle px-4 py-3 text-sm leading-6 text-[color:var(--ps-ink-secondary)]">
              {placeholder}
            </div>
          </section>
        ))}

        <p className="px-2 text-xs leading-5 text-[color:var(--ps-ink-muted)]">
          所有偏好仅保存在当前设备（localStorage），不上传云端、不跨设备同步；清除浏览器数据会重置为默认值。
        </p>
      </div>
    </motion.div>
  );
}
