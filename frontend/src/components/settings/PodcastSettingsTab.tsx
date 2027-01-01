import { useEffect, useRef, useState } from 'react';
import { Gauge, Headphones, Play, RotateCcw, Square } from 'lucide-react';
import { PodcastPicker, VoiceLabel, speedOptions } from '../PodcastPicker';
import {
  DEFAULT_TTS_PREFERENCES,
  podcastVoices,
  TTS_SPEECH_RATE_OPTIONS,
  type TtsPreferences,
} from '../../lib/ttsPreferences';
import type { PodcastPreset, PodcastPresetId, PodcastPresetStore } from '../../lib/podcastPresets';
import { useAppStore } from '../../store/useAppStore';
import { cn } from '../../lib/utils';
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
} from '../../types/podcastStudio';
import { SettingsSectionCard } from './SettingsSectionCard';

export interface PodcastSettingsTabProps {
  ttsPreferences: TtsPreferences;
  updateTtsPreferences: (patch: Partial<TtsPreferences>) => void;
  podcastPresetStore: PodcastPresetStore;
  updatePodcastPreset: (id: PodcastPresetId, patch: Partial<Omit<PodcastPreset, 'id'>>) => void;
  setDefaultPodcastPreset: (id: PodcastPresetId) => void;
  resetPodcastPresets: () => void;
}

export function PodcastSettingsTab({
  ttsPreferences,
  updateTtsPreferences,
  podcastPresetStore,
  updatePodcastPreset,
  setDefaultPodcastPreset,
  resetPodcastPresets,
}: PodcastSettingsTabProps) {
  const [activePresetId, setActivePresetId] = useState<PodcastPresetId>(
    podcastPresetStore.defaultPresetId,
  );
  const activePreset =
    podcastPresetStore.presets.find((preset) => preset.id === activePresetId) ??
    podcastPresetStore.presets[0];

  const preview = useRef<HTMLAudioElement | null>(null);
  const [playingPreview, setPlayingPreview] = useState('');
  const [previewError, setPreviewError] = useState('');

  useEffect(() => {
    return () => {
      preview.current?.pause();
      preview.current = null;
    };
  }, []);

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
    const audio = new Audio(
      import.meta.env.BASE_URL + 'voice-previews/' + encodeURIComponent(voice) + '.mp3',
    );
    audio.defaultPlaybackRate = ttsPreferences.playbackRate;
    audio.playbackRate = ttsPreferences.playbackRate;
    audio.preservesPitch = true;
    preview.current = audio;
    setPlayingPreview(host);
    audio.onended = () => {
      if (preview.current === audio) stopPreview();
    };
    try {
      await audio.play();
    } catch {
      if (preview.current === audio) {
        stopPreview();
        setPreviewError('此版本尚未包含该音色的试听。');
      }
    }
  }

  const segmentClass = (active: boolean) =>
    cn(
      'min-h-11 flex-1 px-2 text-xs font-medium tabular-nums focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ps-accent)]',
      active ? 'ps-btn-primary' : 'ps-btn-ghost',
    );

  const optionCardClass = (active: boolean) =>
    cn(
      'min-h-11 rounded-[var(--ps-radius-panel)] border px-3 py-2.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ps-accent)]',
      active
        ? 'border-[var(--ps-accent)] bg-[var(--ps-accent-soft)] text-[color:var(--ps-accent)]'
        : 'border-[var(--ps-border)] bg-[var(--ps-surface)] text-[color:var(--ps-ink)] hover:border-[var(--ps-border-strong)] hover:bg-[var(--ps-surface-tint)]',
    );

  const handlePresetTabKeyDown = (
    event: React.KeyboardEvent<HTMLButtonElement>,
    index: number,
  ) => {
    const total = podcastPresetStore.presets.length;
    let nextIndex = -1;
    if (event.key === 'ArrowRight') nextIndex = (index + 1) % total;
    else if (event.key === 'ArrowLeft') nextIndex = (index - 1 + total) % total;
    else if (event.key === 'Home') nextIndex = 0;
    else if (event.key === 'End') nextIndex = total - 1;
    if (nextIndex < 0) return;
    event.preventDefault();
    stopPreview();
    const nextPreset = podcastPresetStore.presets[nextIndex];
    setActivePresetId(nextPreset.id);
    window.requestAnimationFrame(() => {
      document.getElementById(`podcast-preset-tab-${nextPreset.id}`)?.focus();
    });
  };

  return (
    <div className="space-y-6">
      <SettingsSectionCard
        eyebrow="Playback"
        title="收听偏好"
        description="控制播客播放与下方主持人音色试听的默认倍速。"
        saveMode="instant"
        icon={<Gauge className="h-5 w-5" />}
      >
        <div className="space-y-2">
          <span id="podcast-speed-label" className="text-sm font-medium text-[color:var(--ps-ink-secondary)]">
            播放与试听倍速
          </span>
          <div
            role="group"
            aria-labelledby="podcast-speed-label"
            className="flex flex-wrap gap-1 rounded-[var(--ps-radius-control)] bg-[var(--ps-bg-subtle)] p-1"
          >
            {speedOptions.map(({ value, label }) => {
              const active = ttsPreferences.playbackRate === Number(value);
              return (
                <button
                  key={value}
                  type="button"
                  aria-pressed={active}
                  className={cn(segmentClass(active), 'min-w-[56px]')}
                  onClick={() => updateTtsPreferences({ playbackRate: Number(value) })}
                >
                  {label}
                </button>
              );
            })}
          </div>
        </div>
      </SettingsSectionCard>

      <SettingsSectionCard
        id="settings-section-podcast"
        className="scroll-mt-[calc(4.25rem+env(safe-area-inset-top))] lg:scroll-mt-6"
        eyebrow="Podcast Presets"
        title="播客生成预设（3 套方案）"
        description="生成伴读播客和思想织锦时会默认选用当前默认方案，也可在弹窗内 1 秒切换。"
        saveMode="instant"
        icon={<Headphones className="h-5 w-5" />}
      >
        <div className="space-y-5">
          <div role="tablist" aria-label="播客预设槽位" className="grid grid-cols-3 gap-2">
            {podcastPresetStore.presets.map((preset, index) => {
              const selected = preset.id === activePreset.id;
              const isDefault = preset.id === podcastPresetStore.defaultPresetId;
              const modeLabel =
                PODCAST_MODE_OPTIONS.find((item) => item.value === preset.mode)?.label ?? '';
              return (
                <button
                  key={preset.id}
                  id={`podcast-preset-tab-${preset.id}`}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  aria-controls="podcast-preset-tabpanel"
                  tabIndex={selected ? 0 : -1}
                  onClick={() => {
                    stopPreview();
                    setActivePresetId(preset.id);
                  }}
                  onKeyDown={(event) => handlePresetTabKeyDown(event, index)}
                  className={cn(
                    'flex min-h-14 flex-col items-center justify-center rounded-[var(--ps-radius-panel)] border px-2 py-2 text-center transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ps-accent)]',
                    selected
                      ? 'border-[var(--ps-accent)] bg-[var(--ps-accent-soft)] text-[color:var(--ps-accent)]'
                      : 'border-[var(--ps-border)] bg-[var(--ps-surface)] text-[color:var(--ps-ink)] hover:border-[var(--ps-border-strong)] hover:bg-[var(--ps-surface-tint)]',
                  )}
                >
                  <span className="flex w-full items-center justify-center gap-1">
                    <span className="truncate text-xs font-semibold sm:text-sm">
                      {preset.name}
                    </span>
                    {isDefault && (
                      <span className="shrink-0 rounded bg-[var(--ps-accent)] px-1 py-0.5 text-[9px] font-medium leading-none text-[color:var(--ps-accent-ink)]">
                        默认
                      </span>
                    )}
                  </span>
                  <span
                    className={cn(
                      'mt-0.5 w-full truncate text-[11px]',
                      selected
                        ? 'text-[color:var(--ps-accent)]'
                        : 'text-[color:var(--ps-ink-muted)]',
                    )}
                  >
                    {preset.hostMode === 'solo' ? '单人' : '双人'}
                    {modeLabel ? ` · ${modeLabel}` : ''}
                  </span>
                </button>
              );
            })}
          </div>

          <div
            id="podcast-preset-tabpanel"
            role="tabpanel"
            aria-labelledby={`podcast-preset-tab-${activePreset.id}`}
            className="space-y-5 border-t border-[var(--ps-border)] pt-5"
          >
            <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
              <label className="min-w-0 flex-1 text-xs font-medium text-[color:var(--ps-ink-secondary)]">
                方案名称
                <input
                  type="text"
                  maxLength={24}
                  value={activePreset.name}
                  onChange={(event) =>
                    updatePodcastPreset(activePreset.id, { name: event.target.value })
                  }
                  className="ps-select mt-1.5 min-h-11 w-full px-3 text-sm font-normal text-[color:var(--ps-ink)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ps-accent)]"
                />
              </label>
              <button
                type="button"
                disabled={activePreset.id === podcastPresetStore.defaultPresetId}
                onClick={() => setDefaultPodcastPreset(activePreset.id)}
                className={cn(
                  'min-h-11 shrink-0 px-4 text-xs font-medium',
                  activePreset.id === podcastPresetStore.defaultPresetId
                    ? 'ps-btn-primary opacity-80'
                    : 'ps-btn-secondary',
                )}
              >
                {activePreset.id === podcastPresetStore.defaultPresetId
                  ? '当前默认方案'
                  : '设为默认方案'}
              </button>
            </div>

            <div className="space-y-2">
              <span
                id="podcast-host-mode-label"
                className="text-sm font-medium text-[color:var(--ps-ink-secondary)]"
              >
                主持形式
              </span>
              <div
                role="group"
                aria-labelledby="podcast-host-mode-label"
                className="grid grid-cols-1 gap-2 sm:grid-cols-2"
              >
                {PODCAST_HOST_MODE_OPTIONS.map((option) => {
                  const active = activePreset.hostMode === option.value;
                  return (
                    <button
                      key={option.value}
                      type="button"
                      aria-pressed={active}
                      onClick={() => {
                        stopPreview();
                        updatePodcastPreset(activePreset.id, {
                          hostMode: option.value as PodcastHostMode,
                        });
                      }}
                      className={optionCardClass(active)}
                    >
                      <div className="text-sm font-semibold">{option.label}</div>
                      <div className="mt-0.5 text-[11px] text-[color:var(--ps-ink-muted)]">
                        {option.hint}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="space-y-2">
              <div
                className={cn(
                  'grid grid-cols-1 gap-3',
                  activePreset.hostMode === 'dual' && 'md:grid-cols-2',
                )}
              >
                {(activePreset.hostMode === 'solo'
                  ? (['hostA'] as const)
                  : (['hostA', 'hostB'] as const)
                ).map((host) => {
                  const label =
                    activePreset.hostMode === 'solo'
                      ? '主持人音色'
                      : '主持人 ' + (host === 'hostA' ? 'A' : 'B');
                  const listening = playingPreview === host;
                  const voiceId = activePreset[host];
                  const selected = podcastVoices.find((v) => v.id === voiceId) ?? podcastVoices[0];
                  return (
                    <div
                      key={host}
                      className="space-y-2 rounded-[var(--ps-radius-panel)] border border-[var(--ps-border)] bg-[var(--ps-bg-subtle)]/40 p-3"
                    >
                      <div className="text-xs font-medium text-[color:var(--ps-ink-secondary)]">
                        {label}
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <div className="min-w-0 flex-1 basis-[140px]">
                          <VoiceLabel name={selected.name + ' ' + selected.id} gender={selected.gender} />
                        </div>
                        <button
                          type="button"
                          aria-label={(listening ? '停止试听' : '试听') + label}
                          aria-pressed={listening}
                          className={cn(
                            'min-h-11 min-w-11 shrink-0',
                            listening ? 'ps-btn-primary' : 'ps-btn-secondary',
                          )}
                          onClick={() => void playPreview(host, voiceId)}
                        >
                          {listening ? (
                            <Square size={14} fill="currentColor" />
                          ) : (
                            <Play size={12} fill="currentColor" className="ml-px" />
                          )}
                        </button>
                        <PodcastPicker
                          label={'选择' + label}
                          value={voiceId}
                          options={podcastVoices.map((v) => ({
                            value: v.id,
                            label: v.name + ' ' + v.id,
                            gender: v.gender,
                          }))}
                          onChange={(value) => {
                            stopPreview();
                            updatePodcastPreset(activePreset.id, {
                              [host]: value as PodcastHostVoice,
                            });
                            updateTtsPreferences({ [host]: value });
                          }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
              {previewError && (
                <p role="status" className="text-xs text-[color:var(--ps-danger)]">
                  {previewError}
                </p>
              )}
            </div>

            <div className="space-y-2">
              <span
                id="podcast-content-mode-label"
                className="text-sm font-medium text-[color:var(--ps-ink-secondary)]"
              >
                内容模式
              </span>
              <div
                role="group"
                aria-labelledby="podcast-content-mode-label"
                className="grid grid-cols-2 gap-2 sm:grid-cols-3"
              >
                {PODCAST_MODE_OPTIONS.map((option) => {
                  const active = activePreset.mode === option.value;
                  return (
                    <button
                      key={option.value}
                      type="button"
                      aria-pressed={active}
                      onClick={() =>
                        updatePodcastPreset(activePreset.id, { mode: option.value as PodcastMode })
                      }
                      className={optionCardClass(active)}
                    >
                      <div className="text-xs font-semibold sm:text-sm">{option.label}</div>
                      <div className="mt-0.5 text-[11px] text-[color:var(--ps-ink-muted)]">
                        {option.hint}
                      </div>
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
                    updatePodcastPreset(activePreset.id, {
                      targetLength: event.target.value as PodcastLength,
                    })
                  }
                  className="ps-select mt-1.5 min-h-11 w-full px-3 text-sm font-normal text-[color:var(--ps-ink)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ps-accent)]"
                >
                  {PODCAST_LENGTH_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </label>

              <label className="block text-xs font-medium text-[color:var(--ps-ink-secondary)]">
                信息密度
                <select
                  value={activePreset.density}
                  onChange={(event) =>
                    updatePodcastPreset(activePreset.id, {
                      density: event.target.value as PodcastDensity,
                    })
                  }
                  className="ps-select mt-1.5 min-h-11 w-full px-3 text-sm font-normal text-[color:var(--ps-ink)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ps-accent)]"
                >
                  {PODCAST_DENSITY_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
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
                  className="ps-select mt-1.5 min-h-11 w-full px-3 text-sm font-normal text-[color:var(--ps-ink)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ps-accent)]"
                >
                  {TTS_SPEECH_RATE_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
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
                className="ps-select mt-1.5 min-h-11 w-full px-3 text-sm font-normal text-[color:var(--ps-ink)] placeholder:text-[color:var(--ps-ink-muted)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ps-accent)]"
              />
            </label>

            <div className="pt-1">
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
          </div>
        </div>
      </SettingsSectionCard>
    </div>
  );
}
