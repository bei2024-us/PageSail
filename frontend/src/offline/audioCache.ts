import { v4 as uuidv4 } from 'uuid';
import { buildApiUrl } from '../api/client';
import { getOrCreateDeviceSecret, getOrCreateDeviceUUID } from '../utils/device';

const AUDIO_CACHE_META_KEY = 'readverse.offline.audio-cache.v1';
const AUDIO_CACHE_DB_NAME = 'readverse.offline.audio-cache.blobs.v1';
const AUDIO_CACHE_STORE_NAME = 'audio-blobs';

export type AudioCacheKind = 'document' | 'mind_sync';

export type AudioCacheRecord = {
  kind: AudioCacheKind;
  ownerId: string;
  blobKey: string;
  remoteUrl: string;
  title: string;
  mimeType: string;
  byteSize: number;
  cachedAt: string;
  podcastId?: string | null;
  theme?: string | null;
  scriptText?: string | null;
  transcript?: unknown;
  durationSec?: number | null;
  sourceDocIds?: string[] | null;
};

type CachedBlobRecord = {
  blob: Blob;
  mimeType: string;
};

type ResolveAudioSourceResult = {
  playbackUrl: string;
  source: 'local' | 'remote';
  record: AudioCacheRecord | null;
};

const memoryBlobStore = new Map<string, CachedBlobRecord>();
const objectUrlStore = new Map<string, string>();

const getStorage = (): Storage | null => {
  if (typeof window === 'undefined') {
    return null;
  }
  return window.localStorage;
};

const canUseIndexedDb = (): boolean => typeof indexedDB !== 'undefined';

const scopedDeviceUuid = (): string => {
  try {
    return getOrCreateDeviceUUID();
  } catch {
    return 'volatile-device';
  }
};

const scopedAudioMetaKey = (): string => `${AUDIO_CACHE_META_KEY}:${scopedDeviceUuid()}`;

const createBlobKey = (kind: AudioCacheKind, ownerId: string) =>
  `${scopedDeviceUuid()}:audio_${kind}_${ownerId}`;

const isBrowserOffline = (): boolean =>
  typeof navigator !== 'undefined' && navigator.onLine === false;

const buildAudioProxyUrl = (remoteUrl: string): string => {
  const params = new URLSearchParams({ url: remoteUrl });
  return buildApiUrl(`/api/v1/documents/audio-proxy?${params.toString()}`);
};

const isAudioCacheRecord = (value: unknown): value is AudioCacheRecord => {
  if (!value || typeof value !== 'object') {
    return false;
  }

  const candidate = value as Partial<AudioCacheRecord>;
  return (
    (candidate.kind === 'document' || candidate.kind === 'mind_sync') &&
    typeof candidate.ownerId === 'string' &&
    typeof candidate.blobKey === 'string' &&
    typeof candidate.remoteUrl === 'string' &&
    typeof candidate.title === 'string' &&
    typeof candidate.mimeType === 'string' &&
    typeof candidate.byteSize === 'number' &&
    typeof candidate.cachedAt === 'string' &&
    (candidate.sourceDocIds === undefined ||
      candidate.sourceDocIds === null ||
      (Array.isArray(candidate.sourceDocIds) &&
        candidate.sourceDocIds.every((item) => typeof item === 'string')))
  );
};

const readAudioCacheIndex = (): AudioCacheRecord[] => {
  const storage = getStorage();
  if (!storage) {
    return [];
  }

  const raw = storage.getItem(scopedAudioMetaKey());
  if (!raw) {
    return [];
  }

  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) {
      return [];
    }
    return parsed.filter(isAudioCacheRecord);
  } catch {
    return [];
  }
};

const writeAudioCacheIndex = (records: AudioCacheRecord[]): void => {
  const storage = getStorage();
  if (!storage) {
    return;
  }
  storage.setItem(scopedAudioMetaKey(), JSON.stringify(records));
};

const openAudioCacheDb = async (): Promise<IDBDatabase> =>
  new Promise((resolve, reject) => {
    const request = indexedDB.open(AUDIO_CACHE_DB_NAME, 1);

    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(AUDIO_CACHE_STORE_NAME)) {
        db.createObjectStore(AUDIO_CACHE_STORE_NAME);
      }
    };

    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('open audio cache indexedDB failed'));
  });

const putAudioBlobRecord = async (blobKey: string, record: CachedBlobRecord): Promise<void> => {
  if (!canUseIndexedDb()) {
    memoryBlobStore.set(blobKey, record);
    return;
  }

  const db = await openAudioCacheDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction(AUDIO_CACHE_STORE_NAME, 'readwrite');
      const store = transaction.objectStore(AUDIO_CACHE_STORE_NAME);
      store.put(record, blobKey);
      transaction.oncomplete = () => resolve();
      transaction.onerror = () =>
        reject(transaction.error ?? new Error('write audio cache blob failed'));
      transaction.onabort = () =>
        reject(transaction.error ?? new Error('write audio cache blob aborted'));
    });
  } finally {
    db.close();
  }
};

const deleteAudioBlobRecord = async (blobKey: string): Promise<void> => {
  if (!canUseIndexedDb()) {
    memoryBlobStore.delete(blobKey);
    return;
  }

  const db = await openAudioCacheDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction(AUDIO_CACHE_STORE_NAME, 'readwrite');
      const store = transaction.objectStore(AUDIO_CACHE_STORE_NAME);
      store.delete(blobKey);
      transaction.oncomplete = () => resolve();
      transaction.onerror = () =>
        reject(transaction.error ?? new Error('delete audio cache blob failed'));
      transaction.onabort = () =>
        reject(transaction.error ?? new Error('delete audio cache blob aborted'));
    });
  } finally {
    db.close();
  }
};

const listAudioBlobKeys = async (): Promise<string[]> => {
  if (!canUseIndexedDb()) return [...memoryBlobStore.keys()];
  const db = await openAudioCacheDb();
  try {
    return await new Promise<string[]>((resolve, reject) => {
      const request = db.transaction(AUDIO_CACHE_STORE_NAME, 'readonly')
        .objectStore(AUDIO_CACHE_STORE_NAME).getAllKeys();
      request.onsuccess = () => resolve(request.result.map(String));
      request.onerror = () => reject(request.error ?? new Error('list audio cache blobs failed'));
    });
  } finally {
    db.close();
  }
};

export const __listAudioBlobKeysForTests = listAudioBlobKeys;

const getAudioBlobRecord = async (blobKey: string): Promise<CachedBlobRecord | null> => {
  if (!canUseIndexedDb()) {
    return memoryBlobStore.get(blobKey) ?? null;
  }

  const db = await openAudioCacheDb();
  try {
    return await new Promise<CachedBlobRecord | null>((resolve, reject) => {
      const transaction = db.transaction(AUDIO_CACHE_STORE_NAME, 'readonly');
      const store = transaction.objectStore(AUDIO_CACHE_STORE_NAME);
      const request = store.get(blobKey);
      request.onsuccess = () => resolve((request.result as CachedBlobRecord | undefined) ?? null);
      request.onerror = () => reject(request.error ?? new Error('read audio cache blob failed'));
      transaction.onabort = () => reject(transaction.error ?? new Error('read audio cache blob aborted'));
    });
  } finally {
    db.close();
  }
};

const createObjectUrlForBlob = (blobKey: string, blob: Blob): string => {
  const existing = objectUrlStore.get(blobKey);
  if (existing) {
    URL.revokeObjectURL(existing);
  }
  const objectUrl = URL.createObjectURL(blob);
  objectUrlStore.set(blobKey, objectUrl);
  return objectUrl;
};

export const getCachedAudioRecord = async (
  kind: AudioCacheKind,
  ownerId: string,
): Promise<AudioCacheRecord | null> => {
  const index = readAudioCacheIndex();
  return index.find((item) => item.kind === kind && item.ownerId === ownerId) ?? null;
};

export const listCachedAudioRecords = async (
  kind?: AudioCacheKind,
): Promise<AudioCacheRecord[]> => {
  const index = readAudioCacheIndex();
  const records = kind ? index.filter((item) => item.kind === kind) : index;
  return [...records].sort((a, b) => Date.parse(b.cachedAt) - Date.parse(a.cachedAt));
};

export const isAudioCached = async (
  kind: AudioCacheKind,
  ownerId: string,
): Promise<boolean> => {
  const record = await getCachedAudioRecord(kind, ownerId);
  return Boolean(record && await getAudioBlobRecord(record.blobKey));
};

export const cacheAudioFile = async (params: {
  kind: AudioCacheKind;
  ownerId: string;
  remoteUrl: string;
  title: string;
  podcastId?: string | null;
  theme?: string | null;
  scriptText?: string | null;
  transcript?: unknown;
  durationSec?: number | null;
  sourceDocIds?: string[] | null;
  signal?: AbortSignal;
  timeoutMs?: number;
}): Promise<AudioCacheRecord> => {
  const controller = new AbortController();
  const handleExternalAbort = () => controller.abort();
  if (params.signal?.aborted) {
    handleExternalAbort();
    throw new DOMException('The operation was aborted.', 'AbortError');
  } else {
    params.signal?.addEventListener('abort', handleExternalAbort, { once: true });
  }
  const timeoutId = setTimeout(() => controller.abort(), params.timeoutMs ?? 45_000);
  try {
    const response = await fetch(buildAudioProxyUrl(params.remoteUrl), {
      headers: {
        'X-Device-UUID': getOrCreateDeviceUUID(),
        'X-Device-Secret': getOrCreateDeviceSecret(),
      },
      signal: controller.signal,
    });
    if (!response.ok) {
      throw new Error(`Audio download failed: ${response.status}`);
    }

    const blob = await response.blob();
  const mimeType = blob.type || response.headers.get('content-type') || 'audio/mpeg';
  const blobKey = createBlobKey(params.kind, params.ownerId);
  await putAudioBlobRecord(blobKey, { blob, mimeType });

  const record: AudioCacheRecord = {
    kind: params.kind,
    ownerId: params.ownerId,
    blobKey,
    remoteUrl: params.remoteUrl,
    title: params.title,
    mimeType,
    byteSize: blob.size,
    cachedAt: new Date().toISOString(),
    podcastId: params.podcastId ?? null,
    theme: params.theme ?? null,
    scriptText: params.scriptText ?? null,
    transcript: params.transcript,
    durationSec: params.durationSec ?? null,
    sourceDocIds: params.sourceDocIds ?? null,
  };

  const index = readAudioCacheIndex();
  const candidates = [record, ...index.filter((item) => !(item.kind === record.kind && item.ownerId === record.ownerId))];
  const nextIndex = candidates.slice(0, 100);
  writeAudioCacheIndex(nextIndex);
  for (const evicted of candidates.slice(100)) {
    await deleteAudioBlobRecord(evicted.blobKey);
    const objectUrl = objectUrlStore.get(evicted.blobKey);
    if (objectUrl) URL.revokeObjectURL(objectUrl);
    objectUrlStore.delete(evicted.blobKey);
  }
    return record;
  } finally {
    clearTimeout(timeoutId);
    params.signal?.removeEventListener('abort', handleExternalAbort);
  }
};

export async function saveLocalPodcast(blob: Blob, metadata: Pick<AudioCacheRecord,
  'ownerId' | 'title' | 'theme' | 'transcript' | 'scriptText' | 'durationSec' | 'sourceDocIds'>, kind: AudioCacheKind = 'document') {
  const blobKey = createBlobKey(kind, metadata.ownerId) + '_' + uuidv4();
  await putAudioBlobRecord(blobKey, { blob, mimeType: blob.type });
  const record: AudioCacheRecord = { ...metadata, kind, blobKey, remoteUrl: '',
    mimeType: blob.type, cachedAt: new Date().toISOString(), byteSize: blob.size };
  const index = readAudioCacheIndex();
  const next = [record, ...index.filter(item => item.kind !== kind || item.ownerId !== record.ownerId)].slice(0, 100);
  try {
    writeAudioCacheIndex(next);
  } catch (error) {
    await deleteAudioBlobRecord(blobKey);
    throw error;
  }
  for (const old of index.filter(item => !next.includes(item))) {
    await deleteAudioBlobRecord(old.blobKey);
    const url = objectUrlStore.get(old.blobKey);
    if (url) URL.revokeObjectURL(url);
    objectUrlStore.delete(old.blobKey);
  }
}

export const resolvePreferredAudioSource = async (
  kind: AudioCacheKind,
  ownerId: string,
  remoteUrl: string | null | undefined,
  accepts: (record: AudioCacheRecord) => boolean = () => true,
): Promise<ResolveAudioSourceResult> => {
  const cached = await getCachedAudioRecord(kind, ownerId);
  if (cached && accepts(cached)) {
    const blobRecord = await getAudioBlobRecord(cached.blobKey);
    if (blobRecord?.blob) {
      return {
        playbackUrl: createObjectUrlForBlob(cached.blobKey, blobRecord.blob),
        source: 'local',
        record: cached,
      };
    }
    if (isBrowserOffline()) {
      throw new Error('No cached audio blob available while offline');
    }
  }

  if (remoteUrl) {
    return {
      playbackUrl: remoteUrl,
      source: 'remote',
      record: cached,
    };
  }

  throw new Error('No cached audio or remote audio available');
};

export async function resolveArchiveAudio(params: Parameters<typeof cacheAudioFile>[0]) {
  const matches = (r: AudioCacheRecord) => !params.podcastId || r.podcastId === params.podcastId;
  const source = await resolvePreferredAudioSource(params.kind, params.ownerId, params.remoteUrl, matches);
  if (source.source === 'local') return source;
  try {
    await cacheAudioFile(params);
    return await resolvePreferredAudioSource(params.kind, params.ownerId, null, matches);
  } catch (error) {
    console.warn("[AudioCache] Unable to save podcast for offline playback", error);
    return source;
  }
}

export const removeCachedAudio = async (
  kind: AudioCacheKind,
  ownerId: string,
): Promise<void> => {
  const index = readAudioCacheIndex();
  const record = index.find((item) => item.kind === kind && item.ownerId === ownerId) ?? null;
  if (!record) {
    return;
  }

  await deleteAudioBlobRecord(record.blobKey);
  const objectUrl = objectUrlStore.get(record.blobKey);
  if (objectUrl) {
    URL.revokeObjectURL(objectUrl);
    objectUrlStore.delete(record.blobKey);
  }

  writeAudioCacheIndex(
    index.filter((item) => !(item.kind === kind && item.ownerId === ownerId)),
  );
};

export const clearAllCachedAudio = async (): Promise<void> => {
  const prefix = `${scopedDeviceUuid()}:`;
  const deviceBlobKeys = (await listAudioBlobKeys()).filter((key) => key.startsWith(prefix));
  await Promise.all(deviceBlobKeys.map(deleteAudioBlobRecord));

  for (const [key, objectUrl] of objectUrlStore.entries()) {
    if (key.startsWith(prefix)) {
      URL.revokeObjectURL(objectUrl);
      objectUrlStore.delete(key);
    }
  }

  writeAudioCacheIndex([]);
};

export const updateCachedAudioMetadata = async (params: {
  kind: AudioCacheKind;
  ownerId: string;
  sourceDocIds?: string[] | null;
}): Promise<void> => {
  const index = readAudioCacheIndex();
  const current = index.find((item) => item.kind === params.kind && item.ownerId === params.ownerId);
  if (!current) {
    return;
  }

  const normalizedSourceDocIds = params.sourceDocIds?.filter(Boolean) ?? null;
  const nextRecord: AudioCacheRecord = {
    ...current,
    sourceDocIds: normalizedSourceDocIds,
  };

  writeAudioCacheIndex(
    [nextRecord, ...index.filter((item) => !(item.kind === params.kind && item.ownerId === params.ownerId))].slice(0, 100),
  );
};
