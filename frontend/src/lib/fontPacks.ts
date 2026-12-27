export type FontPackSource = 'builtin' | 'remote' | 'local';

export type FontPackDefinition = {
  id: string;
  name: string;
  englishName: string;
  familyName: string;
  fallbackStack: string;
  description: string;
  license: string;
  source: FontPackSource;
  url?: string;
  approxBytes?: number;
  applyToDisplay?: boolean;
  importedAt?: string;
};

export type FontPackStatus = FontPackDefinition & {
  installed: boolean;
  cachedBytes: number | null;
};

export const FONT_CACHE_NAME = 'pagesail-font-packs-v1';
export const ACTIVE_FONT_STORAGE_KEY = 'pagesail.font-pack.active.v1';
export const LATIN_FONT_STORAGE_KEY = 'pagesail.font-latin.active.v1';
export const LOCAL_FONTS_STORAGE_KEY = 'pagesail.font-pack.local.v1';
export const MAX_LOCAL_FONT_BYTES = 25 * 1024 * 1024;

export type LatinFontId = 'times' | 'georgia' | 'inter';

export type LatinFontOption = {
  id: LatinFontId;
  label: string;
  sample: string;
  cssStack: string;
};

export const LATIN_FONT_OPTIONS: readonly LatinFontOption[] = [
  {
    id: 'times',
    label: 'Times New Roman / Tinos',
    sample: 'Trace2Skill',
    cssStack: '"Times New Roman", "Tinos", Georgia',
  },
  {
    id: 'georgia',
    label: 'Georgia',
    sample: 'Trace2Skill',
    cssStack: 'Georgia, "Tinos", serif',
  },
  {
    id: 'inter',
    label: 'Inter（现代无衬线）',
    sample: 'Trace2Skill',
    cssStack: '"Inter", ui-sans-serif, system-ui',
  },
];

const DEFAULT_LATIN_STACK = LATIN_FONT_OPTIONS[0].cssStack;
const DEFAULT_SERIF_FALLBACK = '"Noto Serif SC", "Songti SC", "STSong", Georgia, serif';
const DEFAULT_SANS_FALLBACK = '"Inter", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", ui-sans-serif, system-ui, sans-serif';

const mirrorBase =
  typeof import.meta !== 'undefined' && import.meta.env?.VITE_FONT_MIRROR_BASE_URL
    ? String(import.meta.env.VITE_FONT_MIRROR_BASE_URL).replace(/\/+$/, '')
    : '';

const resolveFontUrl = (filename: string, defaultUrl: string) =>
  mirrorBase ? `${mirrorBase}/${filename}` : defaultUrl;

export const BUILTIN_AND_CATALOG_FONT_PACKS: readonly FontPackDefinition[] = [
  {
    id: 'builtin-default',
    name: '思源宋体 + Inter（默认）',
    englishName: 'Noto Serif SC · Built-in',
    familyName: 'Noto Serif SC',
    fallbackStack: DEFAULT_SERIF_FALLBACK,
    description: '已完整内置全字库，断网与联网体验完全一致，适合长文精读。',
    license: 'SIL OFL 1.1',
    source: 'builtin',
    applyToDisplay: false,
  },
  {
    id: 'lxgw-wenkai',
    name: '霞鹜文楷 Lite',
    englishName: 'LXGW WenKai Lite',
    familyName: 'PageSail LXGW WenKai',
    fallbackStack: DEFAULT_SERIF_FALLBACK,
    description: '温润舒朗的开源手写楷书风，中文长篇笔记与文学阅读口碑极佳。',
    license: 'SIL OFL 1.1',
    source: 'remote',
    url: resolveFontUrl(
      'LXGWWenKaiLite-Regular.ttf',
      'https://cdn.jsdelivr.net/gh/lxgw/LxgwWenKai-Lite@v1.501/fonts/TTF/LXGWWenKaiLite-Regular.ttf',
    ),
    approxBytes: 11_676_424,
    applyToDisplay: true,
  },
  {
    id: 'noto-sans-sc',
    name: '思源黑体（精简）',
    englishName: 'Noto Sans SC',
    familyName: 'PageSail Noto Sans SC',
    fallbackStack: DEFAULT_SANS_FALLBACK,
    description: '干净现代的无衬线中文阅读体验，与瑞士精密风格高度契合。',
    license: 'SIL OFL 1.1',
    source: 'remote',
    url: resolveFontUrl(
      'noto-sans-sc-chinese-simplified-400-normal.woff2',
      'https://cdn.jsdelivr.net/npm/@fontsource/noto-sans-sc@5.2.8/files/noto-sans-sc-chinese-simplified-400-normal.woff2',
    ),
    approxBytes: 1_141_536,
    applyToDisplay: false,
  },
  {
    id: 'zcool-xiaowei',
    name: '站酷小薇体',
    englishName: 'ZCOOL XiaoWei',
    familyName: 'PageSail ZCOOL XiaoWei',
    fallbackStack: DEFAULT_SERIF_FALLBACK,
    description: '清秀雅致的复古书刊风格，适合散文、随笔与历史类资料。',
    license: 'SIL OFL 1.1',
    source: 'remote',
    url: resolveFontUrl(
      'zcool-xiaowei-chinese-simplified-400-normal.woff2',
      'https://cdn.jsdelivr.net/npm/@fontsource/zcool-xiaowei@5.2.8/files/zcool-xiaowei-chinese-simplified-400-normal.woff2',
    ),
    approxBytes: 2_194_136,
    applyToDisplay: true,
  },
];

const registeredFontIds = new Set<string>();

function getStorage(storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null) {
  if (storage !== undefined) return storage;
  return typeof window !== 'undefined' ? window.localStorage : null;
}

function cacheKeyForPack(id: string): string {
  return `https://pagesail.local/fonts/${encodeURIComponent(id)}`;
}

export function loadLocalFontPacks(
  storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null,
): FontPackDefinition[] {
  const s = getStorage(storage);
  if (!s) return [];
  try {
    const raw = s.getItem(LOCAL_FONTS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is FontPackDefinition =>
        !!item &&
        typeof item.id === 'string' &&
        typeof item.name === 'string' &&
        typeof item.familyName === 'string' &&
        item.source === 'local',
    );
  } catch {
    return [];
  }
}

export function saveLocalFontPacks(
  packs: FontPackDefinition[],
  storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null,
): void {
  const s = getStorage(storage);
  if (!s) return;
  try {
    s.setItem(LOCAL_FONTS_STORAGE_KEY, JSON.stringify(packs));
  } catch {
    // ignore quota error
  }
}

export function getAllFontPackDefinitions(
  storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null,
): FontPackDefinition[] {
  return [...BUILTIN_AND_CATALOG_FONT_PACKS, ...loadLocalFontPacks(storage)];
}

export function loadActiveFontPackId(
  storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null,
): string {
  const s = getStorage(storage);
  if (!s) return 'builtin-default';
  try {
    const val = s.getItem(ACTIVE_FONT_STORAGE_KEY)?.trim();
    if (val && getAllFontPackDefinitions(s).some((p) => p.id === val)) {
      return val;
    }
  } catch {
    // ignore
  }
  return 'builtin-default';
}

export function saveActiveFontPackId(
  id: string,
  storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null,
): void {
  const s = getStorage(storage);
  if (!s) return;
  try {
    s.setItem(ACTIVE_FONT_STORAGE_KEY, id);
  } catch {
    // ignore
  }
}

export function loadActiveLatinFontId(
  storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null,
): LatinFontId {
  const s = getStorage(storage);
  if (!s) return 'times';
  try {
    const val = s.getItem(LATIN_FONT_STORAGE_KEY)?.trim();
    if (val === 'times' || val === 'georgia' || val === 'inter') {
      return val;
    }
  } catch {
    // ignore
  }
  return 'times';
}

export function saveActiveLatinFontId(
  id: LatinFontId,
  storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null,
): void {
  const s = getStorage(storage);
  if (!s) return;
  try {
    s.setItem(LATIN_FONT_STORAGE_KEY, id);
  } catch {
    // ignore
  }
}

export function resolveLatinFontStack(id: LatinFontId): string {
  return LATIN_FONT_OPTIONS.find((opt) => opt.id === id)?.cssStack ?? DEFAULT_LATIN_STACK;
}

export function applyLatinFontToDocument(
  id: LatinFontId,
  root: HTMLElement | null = typeof document !== 'undefined' ? document.documentElement : null,
): void {
  if (!root || !root.style || typeof root.style.setProperty !== 'function') return;
  if (id === 'times') {
    root.style.removeProperty('--ps-font-latin-override');
  } else {
    root.style.setProperty('--ps-font-latin-override', resolveLatinFontStack(id));
  }
  if (root.dataset) {
    root.dataset.latinFont = id;
  }
}

export function buildFontCssValue(
  pack: FontPackDefinition,
  latinFontId: LatinFontId = loadActiveLatinFontId(),
): string {
  const latin = resolveLatinFontStack(latinFontId);
  if (pack.source === 'builtin') {
    return `${latin}, ${pack.fallbackStack}`;
  }
  return `${latin}, "${pack.familyName}", ${pack.fallbackStack}`;
}

export function applyFontPackToDocument(
  pack: FontPackDefinition | null | undefined,
  root: HTMLElement | null = typeof document !== 'undefined' ? document.documentElement : null,
  latinFontId: LatinFontId = loadActiveLatinFontId(),
): void {
  if (!root || !root.style || typeof root.style.setProperty !== 'function') return;
  applyLatinFontToDocument(latinFontId, root);
  if (!pack || pack.id === 'builtin-default' || pack.source === 'builtin') {
    root.style.removeProperty('--ps-font-reading');
    root.style.removeProperty('--ps-font-display-override');
    if (root.dataset) {
      delete root.dataset.fontPack;
    }
    return;
  }
  const value = buildFontCssValue(pack, latinFontId);
  root.style.setProperty('--ps-font-reading', value);
  if (pack.applyToDisplay) {
    root.style.setProperty('--ps-font-display-override', value);
  } else {
    root.style.removeProperty('--ps-font-display-override');
  }
  if (root.dataset) {
    root.dataset.fontPack = pack.id;
  }
}

async function registerFontBuffer(pack: FontPackDefinition, buffer: ArrayBuffer): Promise<void> {
  if (typeof window === 'undefined' || typeof FontFace === 'undefined' || !document.fonts) return;
  if (registeredFontIds.has(pack.id)) return;
  const face = new FontFace(pack.familyName, buffer, { display: 'swap' });
  await face.load();
  document.fonts.add(face);
  registeredFontIds.add(pack.id);
}

export function formatFontBytes(bytes: number | null | undefined): string {
  if (!bytes || bytes <= 0) return '—';
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export async function listFontPackStatuses(): Promise<FontPackStatus[]> {
  const all = getAllFontPackDefinitions();
  const hasCaches = typeof window !== 'undefined' && 'caches' in window;
  let cache: Cache | null = null;
  if (hasCaches) {
    try {
      cache = await window.caches.open(FONT_CACHE_NAME);
    } catch {
      cache = null;
    }
  }
  return Promise.all(
    all.map(async (pack): Promise<FontPackStatus> => {
      if (pack.source === 'builtin') {
        return { ...pack, installed: true, cachedBytes: null };
      }
      if (!cache) {
        return { ...pack, installed: false, cachedBytes: null };
      }
      try {
        const res = await cache.match(cacheKeyForPack(pack.id));
        if (!res) return { ...pack, installed: false, cachedBytes: null };
        const cl = Number(res.headers.get('content-length') || 0);
        const bytes = cl > 0 ? cl : (await res.clone().arrayBuffer()).byteLength;
        return { ...pack, installed: true, cachedBytes: bytes };
      } catch {
        return { ...pack, installed: false, cachedBytes: null };
      }
    }),
  );
}

export async function ensureFontPackLoaded(packId: string): Promise<FontPackDefinition | null> {
  const pack = getAllFontPackDefinitions().find((p) => p.id === packId);
  if (!pack) return null;
  if (pack.source === 'builtin') {
    applyFontPackToDocument(pack);
    return pack;
  }
  if (typeof window === 'undefined' || !('caches' in window)) return null;
  const cache = await window.caches.open(FONT_CACHE_NAME);
  const res = await cache.match(cacheKeyForPack(pack.id));
  if (!res) return null;
  const buffer = await res.arrayBuffer();
  await registerFontBuffer(pack, buffer);
  applyFontPackToDocument(pack);
  return pack;
}

export async function downloadFontPack(
  packId: string,
  onProgress?: (percent: number) => void,
): Promise<FontPackStatus> {
  const pack = getAllFontPackDefinitions().find((p) => p.id === packId);
  if (!pack || pack.source !== 'remote' || !pack.url) {
    throw new Error('该字体不支持在线下载');
  }
  if (typeof window === 'undefined' || !('caches' in window)) {
    throw new Error('当前环境不支持本地字体缓存');
  }
  const response = await fetch(pack.url, { mode: 'cors' });
  if (!response.ok) {
    throw new Error(`字体下载失败（HTTP ${response.status}）`);
  }
  const total = Number(response.headers.get('content-length') || pack.approxBytes || 0);
  let buffer: ArrayBuffer;
  if (response.body && total > 0 && onProgress) {
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let received = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        chunks.push(value);
        received += value.byteLength;
        onProgress(Math.min(99, Math.round((received / total) * 100)));
      }
    }
    const merged = new Uint8Array(received);
    let offset = 0;
    for (const c of chunks) {
      merged.set(c, offset);
      offset += c.byteLength;
    }
    buffer = merged.buffer;
  } else {
    buffer = await response.arrayBuffer();
  }
  const cache = await window.caches.open(FONT_CACHE_NAME);
  const contentType = pack.url.toLowerCase().endsWith('.ttf') ? 'font/ttf' : 'font/woff2';
  await cache.put(
    cacheKeyForPack(pack.id),
    new Response(buffer.slice(0), {
      headers: {
        'Content-Type': contentType,
        'Content-Length': String(buffer.byteLength),
      },
    }),
  );
  onProgress?.(100);
  await registerFontBuffer(pack, buffer);
  return { ...pack, installed: true, cachedBytes: buffer.byteLength };
}

export async function importLocalFontFile(file: File): Promise<FontPackStatus> {
  if (!file) throw new Error('请选择字体文件');
  const ext = file.name.toLowerCase().split('.').pop() || '';
  if (!['woff2', 'ttf', 'otf'].includes(ext)) {
    throw new Error('仅支持 .woff2 / .ttf / .otf 字体文件');
  }
  if (file.size === 0 || file.size > MAX_LOCAL_FONT_BYTES) {
    throw new Error('字体文件大小须在 0–25 MB 之间');
  }
  if (typeof window === 'undefined' || !('caches' in window)) {
    throw new Error('当前环境不支持本地字体缓存');
  }
  const buffer = await file.arrayBuffer();
  const baseName = file.name.replace(/\.(woff2|ttf|otf)$/i, '').trim() || '自定义字体';
  const id = `local-${Date.now().toString(36)}`;
  const pack: FontPackDefinition = {
    id,
    name: baseName,
    englishName: `Local · .${ext.toUpperCase()}`,
    familyName: `PageSail Local ${id}`,
    fallbackStack: DEFAULT_SERIF_FALLBACK,
    description: '用户从本机导入，仅存储在当前设备浏览器/WebView 缓存中，零外发。',
    license: '本机导入',
    source: 'local',
    approxBytes: buffer.byteLength,
    applyToDisplay: true,
    importedAt: new Date().toISOString(),
  };
  await registerFontBuffer(pack, buffer.slice(0));
  const cache = await window.caches.open(FONT_CACHE_NAME);
  await cache.put(
    cacheKeyForPack(pack.id),
    new Response(buffer, {
      headers: {
        'Content-Type': file.type || (ext === 'woff2' ? 'font/woff2' : ext === 'otf' ? 'font/otf' : 'font/ttf'),
        'Content-Length': String(buffer.byteLength),
      },
    }),
  );
  saveLocalFontPacks([...loadLocalFontPacks(), pack]);
  saveActiveFontPackId(pack.id);
  applyFontPackToDocument(pack);
  return { ...pack, installed: true, cachedBytes: buffer.byteLength };
}

export async function removeFontPack(packId: string): Promise<void> {
  const pack = getAllFontPackDefinitions().find((p) => p.id === packId);
  if (!pack || pack.source === 'builtin') return;
  if (typeof window !== 'undefined' && 'caches' in window) {
    try {
      const cache = await window.caches.open(FONT_CACHE_NAME);
      await cache.delete(cacheKeyForPack(packId));
    } catch {
      // ignore
    }
  }
  if (pack.source === 'local') {
    saveLocalFontPacks(loadLocalFontPacks().filter((p) => p.id !== packId));
  }
  if (loadActiveFontPackId() === packId) {
    saveActiveFontPackId('builtin-default');
    applyFontPackToDocument(BUILTIN_AND_CATALOG_FONT_PACKS[0]);
  }
}

export async function selectFontPack(packId: string): Promise<FontPackDefinition | null> {
  const loaded = await ensureFontPackLoaded(packId);
  if (!loaded) return null;
  saveActiveFontPackId(loaded.id);
  return loaded;
}

export function selectLatinFont(
  id: LatinFontId,
  storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null,
): void {
  saveActiveLatinFontId(id, storage);
  const activeId = loadActiveFontPackId(storage);
  const pack = getAllFontPackDefinitions(storage).find((p) => p.id === activeId) ?? BUILTIN_AND_CATALOG_FONT_PACKS[0];
  applyFontPackToDocument(pack, undefined, id);
}

export async function hydrateActiveFontPackOnStartup(): Promise<void> {
  const latinId = loadActiveLatinFontId();
  applyLatinFontToDocument(latinId);
  const activeId = loadActiveFontPackId();
  if (activeId === 'builtin-default') return;
  const loaded = await ensureFontPackLoaded(activeId).catch(() => null);
  if (!loaded) {
    applyFontPackToDocument(BUILTIN_AND_CATALOG_FONT_PACKS[0], undefined, latinId);
  }
}
