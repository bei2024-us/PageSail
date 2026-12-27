export type BuiltinAestheticId = 'editorial' | 'swiss' | 'maritime';
export type AestheticId = BuiltinAestheticId | (string & {});

export type ArtworkSlotId =
  | 'heroBanner'
  | 'audioCover'
  | 'mindsyncCover'
  | 'emptyState'
  | 'exploreHeader';

export interface AestheticPresetDefinition {
  id: AestheticId;
  name: string;
  enName: string;
  desc: string;
  swatches: {
    lightBg: string;
    darkBg: string;
    accent: string;
    warm: string;
  };
  artworks: Record<ArtworkSlotId, string>;
  /** Optional CSS variable overrides for future themes (e.g. Floral) or user DIY templates. */
  customTokens?: {
    light?: Record<string, string>;
    dark?: Record<string, string>;
  };
}

export const AESTHETIC_STORAGE_KEY = 'pagesail_aesthetic_preference';
export const DEFAULT_AESTHETIC_ID: BuiltinAestheticId = 'editorial';

const buildArtworkSet = (folder: string): Record<ArtworkSlotId, string> => ({
  heroBanner: `artworks/${folder}/hero-banner.webp`,
  audioCover: `artworks/${folder}/audio-cover.webp`,
  mindsyncCover: `artworks/${folder}/mindsync-cover.webp`,
  emptyState: `artworks/${folder}/empty-state.webp`,
  exploreHeader: `artworks/${folder}/explore-header.webp`,
});

export const AESTHETIC_PRESETS: AestheticPresetDefinition[] = [
  {
    id: 'editorial',
    name: '温润纸感编辑风',
    enName: 'Editorial Paper & Ink',
    desc: '暖米书页底色 · 深海墨青主色 · 赭石微点缀',
    swatches: {
      lightBg: '#FAF7F2',
      darkBg: '#131416',
      accent: '#1B4D5C',
      warm: '#B4693E',
    },
    artworks: buildArtworkSet('editorial'),
  },
  {
    id: 'swiss',
    name: '极简瑞士工具风',
    enName: 'Swiss Precision',
    desc: '冷白精密层级 · 钴蓝强调色 · 清晰网格秩序',
    swatches: {
      lightBg: '#F7F8FA',
      darkBg: '#0E1013',
      accent: '#1D4ED8',
      warm: '#0F766E',
    },
    artworks: buildArtworkSet('swiss'),
  },
  {
    id: 'maritime',
    name: '海图博物东方风',
    enName: 'Maritime Cartography',
    desc: '羊皮纸米底 · 经纬靛蓝 · 朱砂印章式点缀',
    swatches: {
      lightBg: '#F4EFE4',
      darkBg: '#10171D',
      accent: '#1E3A5F',
      warm: '#B84336',
    },
    artworks: buildArtworkSet('maritime'),
  },
];

export const ARTWORK_SLOTS: { slot: ArtworkSlotId; label: string; aspect: string }[] = [
  { slot: 'heroBanner', label: '首页领读横幅', aspect: '16:9' },
  { slot: 'audioCover', label: '伴读播客封面', aspect: '1:1' },
  { slot: 'mindsyncCover', label: '思想织锦封面', aspect: '1:1' },
  { slot: 'emptyState', label: '空状态插画', aspect: '3:2' },
  { slot: 'exploreHeader', label: '探索氛围头图', aspect: '16:9' },
];

export function resolveAestheticPreset(
  aesthetic: string | null | undefined,
  registry: AestheticPresetDefinition[] = AESTHETIC_PRESETS,
): AestheticPresetDefinition {
  const matched = aesthetic ? registry.find((preset) => preset.id === aesthetic) : undefined;
  return matched ?? registry[0] ?? AESTHETIC_PRESETS[0];
}

export function loadAestheticPreference(
  storage?: Pick<Storage, 'getItem'> | null,
): AestheticId {
  const target = storage ?? (typeof window !== 'undefined' ? safeLocalStorage() : null);
  if (!target) return DEFAULT_AESTHETIC_ID;
  try {
    const raw = target.getItem(AESTHETIC_STORAGE_KEY);
    return resolveAestheticPreset(raw).id;
  } catch {
    return DEFAULT_AESTHETIC_ID;
  }
}

export function saveAestheticPreference(
  aesthetic: AestheticId,
  storage?: Pick<Storage, 'setItem'> | null,
): AestheticId {
  const resolved = resolveAestheticPreset(aesthetic).id;
  const target = storage ?? (typeof window !== 'undefined' ? safeLocalStorage() : null);
  if (!target) return resolved;
  try {
    target.setItem(AESTHETIC_STORAGE_KEY, resolved);
  } catch {
    // Storage may be disabled in WebView.
  }
  return resolved;
}

export function getArtworkPath(
  aesthetic: AestheticId,
  slot: ArtworkSlotId,
  baseUrl?: string,
): string {
  const preset = resolveAestheticPreset(aesthetic);
  const relative = preset.artworks[slot] ?? AESTHETIC_PRESETS[0].artworks[slot];
  const base = baseUrl ?? (typeof import.meta !== 'undefined' && import.meta.env?.BASE_URL ? import.meta.env.BASE_URL : '/');
  const normalizedBase = base.endsWith('/') ? base : `${base}/`;
  return `${normalizedBase}${relative.replace(/^\/+/, '')}`;
}

export function applyAestheticToDocument(
  aesthetic: AestheticId,
  theme: 'light' | 'dark',
): void {
  if (typeof document === 'undefined' || !document.documentElement) return;
  const preset = resolveAestheticPreset(aesthetic);
  const root = document.documentElement;
  root.classList?.toggle('dark', theme === 'dark');
  if (root.dataset) {
    root.dataset.aesthetic = preset.id;
    root.dataset.theme = theme;

    // Clear previously injected custom tokens before applying new ones.
    const prevKeys = root.dataset.psCustomTokenKeys;
    if (prevKeys && root.style) {
      for (const key of prevKeys.split(',')) {
        if (key) root.style.removeProperty(key);
      }
      delete root.dataset.psCustomTokenKeys;
    }

    const overrides = theme === 'dark' ? preset.customTokens?.dark : preset.customTokens?.light;
    if (overrides && root.style) {
      const keys = Object.keys(overrides);
      for (const key of keys) {
        root.style.setProperty(key, overrides[key]);
      }
      if (keys.length > 0) {
        root.dataset.psCustomTokenKeys = keys.join(',');
      }
    }
  }
}

function safeLocalStorage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}
