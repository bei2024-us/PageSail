import { loadTtsPreferences, podcastVoices, TTS_SPEECH_RATE_OPTIONS } from './ttsPreferences';
import {
  PODCAST_DENSITY_OPTIONS,
  PODCAST_LENGTH_OPTIONS,
  PODCAST_MODE_OPTIONS,
  type PodcastDensity,
  type PodcastGeneratePayload,
  type PodcastHostMode,
  type PodcastHostVoice,
  type PodcastLength,
  type PodcastMode,
  type PodcastScope,
  type PodcastSpeechRate,
} from '../types/podcastStudio';

export type PodcastPresetId = 'preset-1' | 'preset-2' | 'preset-3';

export interface PodcastPreset {
  id: PodcastPresetId;
  name: string;
  hostMode: PodcastHostMode;
  mode: PodcastMode;
  targetLength: PodcastLength;
  density: PodcastDensity;
  hostA: PodcastHostVoice;
  hostB: PodcastHostVoice;
  speechRate: PodcastSpeechRate;
  defaultFocusTopic: string;
}

export interface PodcastPresetStore {
  defaultPresetId: PodcastPresetId;
  presets: [PodcastPreset, PodcastPreset, PodcastPreset];
}

export const PODCAST_PRESETS_STORAGE_KEY = 'readverse.preferences.podcastPresets.v1';

const PRESET_IDS: readonly PodcastPresetId[] = ['preset-1', 'preset-2', 'preset-3'];
const HOST_MODES: readonly PodcastHostMode[] = ['solo', 'dual'];
const MODE_VALUES = new Set<string>(PODCAST_MODE_OPTIONS.map((opt) => opt.value));
const LENGTH_VALUES = new Set<string>(PODCAST_LENGTH_OPTIONS.map((opt) => opt.value));
const DENSITY_VALUES = new Set<string>(PODCAST_DENSITY_OPTIONS.map((opt) => opt.value));
const RATE_VALUES = new Set<string>(TTS_SPEECH_RATE_OPTIONS.map((opt) => opt.value));
const VOICE_VALUES = new Set<string>(podcastVoices.map((v) => v.id));

const isValidVoice = (value: unknown): value is PodcastHostVoice =>
  typeof value === 'string' && VOICE_VALUES.has(value);

export const createDefaultPodcastPresetStore = (
  seed?: { hostA?: string; hostB?: string; speechRate?: PodcastSpeechRate },
): PodcastPresetStore => {
  const seedHostA: PodcastHostVoice = isValidVoice(seed?.hostA) ? seed.hostA : 'Cherry';
  const seedHostB: PodcastHostVoice = isValidVoice(seed?.hostB) ? seed.hostB : 'Neil';
  const seedRate: PodcastSpeechRate =
    seed?.speechRate && RATE_VALUES.has(seed.speechRate) ? seed.speechRate : 'normal';
  return {
    defaultPresetId: 'preset-1',
    presets: [
      {
        id: 'preset-1',
        name: '单人领读',
        hostMode: 'solo',
        mode: 'overview',
        targetLength: 'medium',
        density: 'balanced',
        hostA: seedHostA,
        hostB: seedHostB,
        speechRate: seedRate,
        defaultFocusTopic: '',
      },
      {
        id: 'preset-2',
        name: '双人精讲',
        hostMode: 'dual',
        mode: 'deep_dive',
        targetLength: 'medium',
        density: 'dense',
        hostA: seedHostA,
        hostB: seedHostB,
        speechRate: seedRate,
        defaultFocusTopic: '',
      },
      {
        id: 'preset-3',
        name: '观点辩论',
        hostMode: 'dual',
        mode: 'debate',
        targetLength: 'long',
        density: 'balanced',
        hostA: 'Elias',
        hostB: 'Ethan',
        speechRate: seedRate,
        defaultFocusTopic: '',
      },
    ],
  };
};

export const DEFAULT_PODCAST_PRESET_STORE: PodcastPresetStore = createDefaultPodcastPresetStore();

const normalizePreset = (candidate: unknown, fallback: PodcastPreset): PodcastPreset => {
  if (!candidate || typeof candidate !== 'object') {
    return { ...fallback };
  }
  const raw = candidate as Partial<PodcastPreset>;
  const name = typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim().slice(0, 24) : fallback.name;
  const hostMode: PodcastHostMode =
    typeof raw.hostMode === 'string' && HOST_MODES.includes(raw.hostMode as PodcastHostMode)
      ? (raw.hostMode as PodcastHostMode)
      : fallback.hostMode;
  const mode: PodcastMode =
    typeof raw.mode === 'string' && MODE_VALUES.has(raw.mode) ? (raw.mode as PodcastMode) : fallback.mode;
  const targetLength: PodcastLength =
    typeof raw.targetLength === 'string' && LENGTH_VALUES.has(raw.targetLength)
      ? (raw.targetLength as PodcastLength)
      : fallback.targetLength;
  const density: PodcastDensity =
    typeof raw.density === 'string' && DENSITY_VALUES.has(raw.density)
      ? (raw.density as PodcastDensity)
      : fallback.density;
  const speechRate: PodcastSpeechRate =
    typeof raw.speechRate === 'string' && RATE_VALUES.has(raw.speechRate)
      ? (raw.speechRate as PodcastSpeechRate)
      : fallback.speechRate;
  const hostA: PodcastHostVoice = isValidVoice(raw.hostA) ? raw.hostA : fallback.hostA;
  const hostB: PodcastHostVoice = isValidVoice(raw.hostB) ? raw.hostB : fallback.hostB;
  const defaultFocusTopic =
    typeof raw.defaultFocusTopic === 'string' ? raw.defaultFocusTopic.trim().slice(0, 120) : '';

  return {
    id: fallback.id,
    name,
    hostMode,
    mode,
    targetLength,
    density,
    hostA,
    hostB,
    speechRate,
    defaultFocusTopic,
  };
};

export const normalizePodcastPresetStore = (
  value: unknown,
  fallback: PodcastPresetStore = DEFAULT_PODCAST_PRESET_STORE,
): PodcastPresetStore => {
  if (!value || typeof value !== 'object') {
    return {
      defaultPresetId: fallback.defaultPresetId,
      presets: [
        { ...fallback.presets[0] },
        { ...fallback.presets[1] },
        { ...fallback.presets[2] },
      ],
    };
  }
  const raw = value as Partial<PodcastPresetStore>;
  const incomingList = Array.isArray(raw.presets) ? raw.presets : [];
  const byId = new Map<string, unknown>();
  for (const item of incomingList) {
    if (item && typeof item === 'object' && 'id' in item) {
      byId.set(String((item as { id?: unknown }).id), item);
    }
  }
  const defaultPresetId: PodcastPresetId = PRESET_IDS.includes(raw.defaultPresetId as PodcastPresetId)
    ? (raw.defaultPresetId as PodcastPresetId)
    : fallback.defaultPresetId;

  return {
    defaultPresetId,
    presets: [
      normalizePreset(byId.get('preset-1'), fallback.presets[0]),
      normalizePreset(byId.get('preset-2'), fallback.presets[1]),
      normalizePreset(byId.get('preset-3'), fallback.presets[2]),
    ],
  };
};

export const loadPodcastPresetStore = (): PodcastPresetStore => {
  const legacyTts = loadTtsPreferences();
  const seededFallback = createDefaultPodcastPresetStore({
    hostA: legacyTts.hostA,
    hostB: legacyTts.hostB,
    speechRate: legacyTts.speechRate,
  });
  if (typeof window === 'undefined' || !window.localStorage) {
    return seededFallback;
  }
  try {
    const raw = window.localStorage.getItem(PODCAST_PRESETS_STORAGE_KEY);
    if (!raw) {
      return seededFallback;
    }
    return normalizePodcastPresetStore(JSON.parse(raw), seededFallback);
  } catch {
    return seededFallback;
  }
};

export const savePodcastPresetStore = (store: PodcastPresetStore): void => {
  if (typeof window === 'undefined' || !window.localStorage) {
    return;
  }
  try {
    window.localStorage.setItem(
      PODCAST_PRESETS_STORAGE_KEY,
      JSON.stringify(normalizePodcastPresetStore(store)),
    );
  } catch {
    // 隐私模式或存储空间满时静默退化为内存生效。
  }
};

export const getDefaultPodcastPreset = (store: PodcastPresetStore): PodcastPreset =>
  store.presets.find((preset) => preset.id === store.defaultPresetId) ?? store.presets[0];

export const getPodcastPresetById = (
  store: PodcastPresetStore,
  presetId: PodcastPresetId,
): PodcastPreset =>
  store.presets.find((preset) => preset.id === presetId) ?? getDefaultPodcastPreset(store);

export const updatePresetInStore = (
  store: PodcastPresetStore,
  presetId: PodcastPresetId,
  partial: Partial<Omit<PodcastPreset, 'id'>>,
): PodcastPresetStore => {
  const nextPresets = store.presets.map((preset) =>
    preset.id === presetId ? normalizePreset({ ...preset, ...partial }, preset) : { ...preset },
  ) as [PodcastPreset, PodcastPreset, PodcastPreset];
  return {
    defaultPresetId: store.defaultPresetId,
    presets: nextPresets,
  };
};

export const voiceDisplayName = (voiceId: string): string => {
  const found = podcastVoices.find((voice) => voice.id === voiceId);
  return found ? `${found.name}（${found.id}）` : voiceId;
};

export const formatPodcastPresetSummary = (preset: PodcastPreset): string => {
  const hostLabel =
    preset.hostMode === 'solo'
      ? `单主持人 · ${voiceDisplayName(preset.hostA)}`
      : `双人对谈 · ${voiceDisplayName(preset.hostA)} & ${voiceDisplayName(preset.hostB)}`;
  const modeLabel = PODCAST_MODE_OPTIONS.find((opt) => opt.value === preset.mode)?.label ?? preset.mode;
  const lengthLabel = PODCAST_LENGTH_OPTIONS.find((opt) => opt.value === preset.targetLength)?.label ?? preset.targetLength;
  const densityLabel = PODCAST_DENSITY_OPTIONS.find((opt) => opt.value === preset.density)?.label ?? preset.density;
  const rateLabel = TTS_SPEECH_RATE_OPTIONS.find((opt) => opt.value === preset.speechRate)?.label ?? preset.speechRate;
  return `${hostLabel} · ${modeLabel} · ${lengthLabel} · ${densityLabel} · ${rateLabel}语速`;
};

export const buildGeneratePayloadFromPreset = (
  preset: PodcastPreset,
  overrides: {
    scope: PodcastScope;
    sourceDocIds: string[];
    focusTopic?: string;
    mode?: PodcastMode;
    forceRegenerate?: boolean;
  },
): PodcastGeneratePayload => ({
  scope: overrides.scope,
  source_doc_ids: overrides.sourceDocIds,
  host_mode: preset.hostMode,
  mode: overrides.mode ?? preset.mode,
  focus_topic: (overrides.focusTopic ?? preset.defaultFocusTopic).trim(),
  target_length: preset.targetLength,
  density: preset.density,
  host_a: preset.hostA,
  host_b: preset.hostMode === 'solo' ? preset.hostA : preset.hostB,
  speech_rate: preset.speechRate,
  preset_id: preset.id,
  preset_name: preset.name,
  force_regenerate: overrides.forceRegenerate ?? false,
});
