import type { TargetLang, TranslationItem } from '../api/translations';
import { getOrCreateDeviceUUID } from '../utils/device';

export type CachedTranslationEntry = {
  anchorId: string;
  targetLang: TargetLang;
  modelVersion: string;
  translatedText: string;
  updatedAt: string;
  originalExcerpt?: string;
};

type CachedDocTranslations = {
  updatedAt: number;
  langs: Partial<Record<TargetLang, Record<string, CachedTranslationEntry>>>;
};

type TranslationCacheStore = {
  version: number;
  docs: Record<string, CachedDocTranslations>;
  pendingDeletes?: Record<string, number>;
};

export type LocalTranslationSearchHit = {
  docId: string;
  anchorId: string;
  targetLang: TargetLang;
  modelVersion: string;
  translatedText: string;
  matchedExcerpt: string;
  updatedAt: string;
  originalExcerpt?: string;
};

type StorageLike = Pick<Storage, 'getItem' | 'setItem'>;

const STORAGE_PREFIX = 'pagesail.translations.v1:';
const MAX_CACHED_DOCS = 24;
const MAX_SERIALIZED_BYTES = 1_200_000;
const EMPTY_STORE = (): TranslationCacheStore => ({ version: 0, docs: {} });

const runtimeVersions = new Map<string, number>();

const resolveDeviceKey = (deviceUuid?: string): string =>
  (deviceUuid && deviceUuid.trim()) || getOrCreateDeviceUUID();

export const getTranslationCacheStorageKey = (deviceUuid?: string): string =>
  `${STORAGE_PREFIX}${resolveDeviceKey(deviceUuid)}`;

const getDefaultStorage = (): StorageLike | null => {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null;
  }
};

function readStore(storage: StorageLike | null, deviceKey: string): TranslationCacheStore {
  if (!storage) return EMPTY_STORE();
  try {
    const raw = storage.getItem(`${STORAGE_PREFIX}${deviceKey}`);
    if (!raw) return EMPTY_STORE();
    const parsed = JSON.parse(raw) as Partial<TranslationCacheStore> | null;
    if (!parsed || typeof parsed !== 'object' || !parsed.docs || typeof parsed.docs !== 'object') {
      return EMPTY_STORE();
    }
    return {
      version: typeof parsed.version === 'number' && Number.isFinite(parsed.version) ? parsed.version : 0,
      docs: parsed.docs as Record<string, CachedDocTranslations>,
      pendingDeletes:
        parsed.pendingDeletes && typeof parsed.pendingDeletes === 'object'
          ? (parsed.pendingDeletes as Record<string, number>)
          : undefined,
    };
  } catch {
    return EMPTY_STORE();
  }
}

function pruneStore(store: TranslationCacheStore): TranslationCacheStore {
  const orderedIds = Object.keys(store.docs).sort(
    (a, b) => (store.docs[b]?.updatedAt ?? 0) - (store.docs[a]?.updatedAt ?? 0),
  );
  while (orderedIds.length > MAX_CACHED_DOCS) {
    const evicted = orderedIds.pop();
    if (evicted) delete store.docs[evicted];
  }
  while (orderedIds.length > 0) {
    try {
      if (JSON.stringify(store).length <= MAX_SERIALIZED_BYTES) break;
    } catch {
      break;
    }
    const evicted = orderedIds.pop();
    if (evicted) delete store.docs[evicted];
  }
  return store;
}

function writeStore(storage: StorageLike | null, deviceKey: string, store: TranslationCacheStore): void {
  const nextVersion = Math.max(store.version, runtimeVersions.get(deviceKey) ?? 0) + 1;
  store.version = nextVersion;
  runtimeVersions.set(deviceKey, nextVersion);
  if (!storage) return;
  try {
    pruneStore(store);
    storage.setItem(`${STORAGE_PREFIX}${deviceKey}`, JSON.stringify(store));
  } catch {
    // Graceful degradation on quota exhaustion: drop oldest half and retry once.
    try {
      const orderedIds = Object.keys(store.docs).sort(
        (a, b) => (store.docs[b]?.updatedAt ?? 0) - (store.docs[a]?.updatedAt ?? 0),
      );
      const keep = Math.max(1, Math.floor(orderedIds.length / 2));
      for (const id of orderedIds.slice(keep)) {
        delete store.docs[id];
      }
      storage.setItem(`${STORAGE_PREFIX}${deviceKey}`, JSON.stringify(store));
    } catch {
      // Ignore storage write failures so reading UX continues uninterrupted.
    }
  }
}

export function getTranslationCacheVersion(
  deviceUuid?: string,
  storage: StorageLike | null = getDefaultStorage(),
): number {
  const deviceKey = resolveDeviceKey(deviceUuid);
  const stored = readStore(storage, deviceKey).version;
  const mem = runtimeVersions.get(deviceKey) ?? 0;
  return Math.max(stored, mem);
}

export function readDocumentTranslationCache(
  docId: string,
  targetLang: TargetLang,
  deviceUuid?: string,
  storage: StorageLike | null = getDefaultStorage(),
): Record<string, TranslationItem> {
  if (!docId) return {};
  const deviceKey = resolveDeviceKey(deviceUuid);
  const store = readStore(storage, deviceKey);
  const entries = store.docs[docId]?.langs?.[targetLang];
  if (!entries) return {};
  const result: Record<string, TranslationItem> = {};
  for (const [anchorId, entry] of Object.entries(entries)) {
    result[anchorId] = {
      anchor_id: entry.anchorId,
      target_lang: entry.targetLang,
      model_version: entry.modelVersion,
      translated_text: entry.translatedText,
      updated_at: entry.updatedAt,
      cached: true,
    };
  }
  return result;
}

export function mergeDocumentTranslations(
  docId: string,
  targetLang: TargetLang,
  items: TranslationItem[],
  options?: {
    originalByAnchor?: ReadonlyMap<string, string> | Record<string, string>;
    deviceUuid?: string;
    storage?: StorageLike | null;
  },
): void {
  if (!docId || items.length === 0) return;
  const deviceKey = resolveDeviceKey(options?.deviceUuid);
  const storage = options?.storage === undefined ? getDefaultStorage() : options.storage;
  const store = readStore(storage, deviceKey);
  const existingDoc = store.docs[docId] ?? { updatedAt: Date.now(), langs: {} };
  const langMap: Record<string, CachedTranslationEntry> = {
    ...(existingDoc.langs[targetLang] ?? {}),
  };

  let changed = false;
  const lookupOriginal = (anchorId: string): string | undefined => {
    const src = options?.originalByAnchor;
    if (!src) return undefined;
    const raw = src instanceof Map ? src.get(anchorId) : (src as Record<string, string>)[anchorId];
    return raw ? raw.slice(0, 600) : undefined;
  };

  for (const item of items) {
    if (item.skipped || !item.translated_text?.trim()) continue;
    const updatedAt = item.updated_at || new Date().toISOString();
    const prev = langMap[item.anchor_id];
    const originalExcerpt = lookupOriginal(item.anchor_id) ?? prev?.originalExcerpt;
    langMap[item.anchor_id] = {
      anchorId: item.anchor_id,
      targetLang,
      modelVersion: item.model_version || '',
      translatedText: item.translated_text,
      updatedAt,
      originalExcerpt,
    };
    changed = true;
  }

  if (!changed) return;
  let maxUpdatedAt = 0;
  for (const doc of Object.values(store.docs)) {
    if (typeof doc.updatedAt === 'number' && Number.isFinite(doc.updatedAt) && doc.updatedAt > maxUpdatedAt) {
      maxUpdatedAt = doc.updatedAt;
    }
  }
  existingDoc.langs[targetLang] = langMap;
  existingDoc.updatedAt = Math.max(Date.now(), maxUpdatedAt + 1);
  store.docs[docId] = existingDoc;
  writeStore(storage, deviceKey, store);
}

export function clearDocumentTranslationCache(
  docId: string,
  targetLang?: TargetLang,
  deviceUuid?: string,
  storage: StorageLike | null = getDefaultStorage(),
): void {
  if (!docId) return;
  const deviceKey = resolveDeviceKey(deviceUuid);
  const store = readStore(storage, deviceKey);
  const existing = store.docs[docId];
  if (!existing) return;
  if (targetLang) {
    if (!existing.langs[targetLang]) return;
    delete existing.langs[targetLang];
    if (Object.keys(existing.langs).length === 0) {
      delete store.docs[docId];
    }
  } else {
    delete store.docs[docId];
  }
  writeStore(storage, deviceKey, store);
}

const pendingDeleteKey = (docId: string, targetLang: TargetLang): string => `${docId}::${targetLang}`;

export function markDocumentTranslationPendingDelete(
  docId: string,
  targetLang: TargetLang,
  deviceUuid?: string,
  storage: StorageLike | null = getDefaultStorage(),
): number {
  if (!docId) return 0;
  const deviceKey = resolveDeviceKey(deviceUuid);
  const store = readStore(storage, deviceKey);
  const key = pendingDeleteKey(docId, targetLang);
  const previous = store.pendingDeletes?.[key];
  const markedAt = Math.max(Date.now(), (previous ?? 0) + 1);
  store.pendingDeletes = {
    ...(store.pendingDeletes ?? {}),
    [key]: markedAt,
  };
  writeStore(storage, deviceKey, store);
  return markedAt;
}

export function clearDocumentTranslationPendingDelete(
  docId: string,
  targetLang: TargetLang,
  deviceUuid?: string,
  storage: StorageLike | null = getDefaultStorage(),
  expectedMarkedAt?: number,
): void {
  if (!docId) return;
  const deviceKey = resolveDeviceKey(deviceUuid);
  const store = readStore(storage, deviceKey);
  const key = pendingDeleteKey(docId, targetLang);
  if (!store.pendingDeletes || !(key in store.pendingDeletes)) return;
  const storedMarkedAt = store.pendingDeletes[key];
  if (expectedMarkedAt !== undefined && storedMarkedAt > expectedMarkedAt) return;
  delete store.pendingDeletes[key];
  if (Object.keys(store.pendingDeletes).length === 0) {
    delete store.pendingDeletes;
  }
  writeStore(storage, deviceKey, store);
}

export function isDocumentTranslationPendingDelete(
  docId: string,
  targetLang: TargetLang,
  deviceUuid?: string,
  storage: StorageLike | null = getDefaultStorage(),
): boolean {
  if (!docId) return false;
  const deviceKey = resolveDeviceKey(deviceUuid);
  const store = readStore(storage, deviceKey);
  return Boolean(store.pendingDeletes?.[pendingDeleteKey(docId, targetLang)]);
}

export type PendingTranslationDelete = {
  docId: string;
  targetLang: TargetLang;
  markedAt: number;
};

const VALID_TARGET_LANGS = new Set<TargetLang>(['zh-CN', 'en', 'ja']);
const inFlightPendingDeleteFlushes = new Map<
  string,
  Promise<{ attempted: number; flushed: number; failed: number }>
>();

export function listPendingDocumentTranslationDeletes(
  deviceUuid?: string,
  storage: StorageLike | null = getDefaultStorage(),
): PendingTranslationDelete[] {
  const deviceKey = resolveDeviceKey(deviceUuid);
  const store = readStore(storage, deviceKey);
  const pending = store.pendingDeletes;
  if (!pending) return [];
  const items: PendingTranslationDelete[] = [];
  for (const [rawKey, markedAt] of Object.entries(pending)) {
    const sepIdx = rawKey.lastIndexOf('::');
    if (sepIdx <= 0) continue;
    const docId = rawKey.slice(0, sepIdx);
    const lang = rawKey.slice(sepIdx + 2) as TargetLang;
    if (!docId || !VALID_TARGET_LANGS.has(lang)) continue;
    items.push({
      docId,
      targetLang: lang,
      markedAt: typeof markedAt === 'number' && Number.isFinite(markedAt) ? markedAt : 0,
    });
  }
  return items.sort((a, b) => a.markedAt - b.markedAt);
}

export async function flushPendingDocumentTranslationDeletes(
  deleteFn: (docId: string, targetLang: TargetLang) => Promise<unknown>,
  options?: {
    deviceUuid?: string;
    storage?: StorageLike | null;
    isOnline?: boolean;
  },
): Promise<{ attempted: number; flushed: number; failed: number }> {
  const isOnline =
    options?.isOnline ?? (typeof navigator === 'undefined' ? true : navigator.onLine !== false);
  if (!isOnline) {
    return { attempted: 0, flushed: 0, failed: 0 };
  }
  const storage = options?.storage ?? getDefaultStorage();
  const deviceKey = resolveDeviceKey(options?.deviceUuid);
  const existing = inFlightPendingDeleteFlushes.get(deviceKey);
  if (existing && storage === getDefaultStorage()) {
    return existing;
  }
  const task = (async () => {
    const entries = listPendingDocumentTranslationDeletes(options?.deviceUuid, storage);
    let attempted = 0;
    let flushed = 0;
    let failed = 0;
    for (const entry of entries) {
      attempted += 1;
      try {
        await deleteFn(entry.docId, entry.targetLang);
        clearDocumentTranslationPendingDelete(
          entry.docId,
          entry.targetLang,
          options?.deviceUuid,
          storage,
          entry.markedAt,
        );
        flushed += 1;
      } catch {
        failed += 1;
      }
    }
    return { attempted, flushed, failed };
  })();

  if (storage === getDefaultStorage()) {
    inFlightPendingDeleteFlushes.set(deviceKey, task);
    void task.finally(() => {
      if (inFlightPendingDeleteFlushes.get(deviceKey) === task) {
        inFlightPendingDeleteFlushes.delete(deviceKey);
      }
    });
  }
  return task;
}

function buildExcerpt(text: string, query: string, maxLen = 220): string {
  if (text.length <= maxLen) return text;
  const lowerText = text.toLowerCase();
  const lowerQuery = query.toLowerCase();
  const idx = lowerText.indexOf(lowerQuery);
  if (idx < 0) return `${text.slice(0, maxLen - 1)}…`;
  const center = idx + Math.floor(query.length / 2);
  const start = Math.max(0, Math.min(center - Math.floor(maxLen / 2), text.length - maxLen));
  const end = start + maxLen;
  const leftClip = start > 0;
  const rightClip = end < text.length;
  return `${leftClip ? '…' : ''}${text.slice(start + (leftClip ? 1 : 0), end - (rightClip ? 1 : 0))}${rightClip ? '…' : ''}`;
}

export function searchLocalTranslationCache(params: {
  query: string;
  scopedDocIds?: string[];
  targetLang?: TargetLang;
  limit?: number;
  deviceUuid?: string;
  storage?: StorageLike | null;
}): LocalTranslationSearchHit[] {
  const query = params.query.trim();
  if (!query) return [];
  if (params.scopedDocIds !== undefined && params.scopedDocIds.length === 0) {
    return [];
  }
  const allowed = params.scopedDocIds !== undefined ? new Set(params.scopedDocIds) : null;
  const deviceKey = resolveDeviceKey(params.deviceUuid);
  const storage = params.storage === undefined ? getDefaultStorage() : params.storage;
  const store = readStore(storage, deviceKey);
  const lowerQuery = query.toLowerCase();
  const limit = Math.max(1, Math.min(50, params.limit ?? 20));

  const candidates: LocalTranslationSearchHit[] = [];
  for (const [docId, docCache] of Object.entries(store.docs)) {
    if (allowed && !allowed.has(docId)) continue;
    for (const [langKey, entries] of Object.entries(docCache.langs)) {
      const lang = langKey as TargetLang;
      if (params.targetLang && lang !== params.targetLang) continue;
      if (!entries) continue;
      for (const entry of Object.values(entries)) {
        if (!entry.translatedText.toLowerCase().includes(lowerQuery)) continue;
        candidates.push({
          docId,
          anchorId: entry.anchorId,
          targetLang: lang,
          modelVersion: entry.modelVersion,
          translatedText: entry.translatedText,
          matchedExcerpt: buildExcerpt(entry.translatedText, query),
          updatedAt: entry.updatedAt,
          originalExcerpt: entry.originalExcerpt,
        });
      }
    }
  }

  candidates.sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''));
  const seen = new Set<string>();
  const deduped: LocalTranslationSearchHit[] = [];
  for (const hit of candidates) {
    const key = `${hit.docId}::${hit.anchorId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push(hit);
    if (deduped.length >= limit) break;
  }
  return deduped;
}
