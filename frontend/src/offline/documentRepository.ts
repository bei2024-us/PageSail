import type { DocumentItem } from '../types/document';
import { getOrCreateDeviceUUID } from '../utils/device';
import {
  canUseIndexedDbJsonStore,
  deleteIndexedDbJsonRecord,
  getIndexedDbJsonRecord,
  putIndexedDbJsonRecord,
} from './indexedDbJsonStore';

export const DOCUMENT_CACHE_KEY = 'readverse.offline.documents.v1';
const DOCUMENT_CACHE_IDB_KEY = `${DOCUMENT_CACHE_KEY}:full`;
const DOCUMENT_CACHE_MAX_ITEMS = 200;
const DOCUMENT_CACHE_MAX_BYTES = 1_500_000;
const DOCUMENT_CACHE_PREVIEW_CHARS = 1200;
const DOCUMENT_CACHE_TOMBSTONE_LIMIT = 200;

type DocumentCachePayload = {
  version: 1;
  updatedAt: string;
  documents: DocumentItem[];
  storageBackend?: 'localStorage' | 'indexedDB';
  deviceUuid?: string;
  cacheRevision?: number;
  deletedDocIds?: string[];
};

const readLocalMeta = (): { cacheRevision: number; deletedDocIds: string[] } => {
  if (typeof window === 'undefined') {
    return { cacheRevision: 0, deletedDocIds: [] };
  }
  try {
    const raw = window.localStorage.getItem(DOCUMENT_CACHE_KEY);
    if (!raw) return { cacheRevision: 0, deletedDocIds: [] };
    const parsed = JSON.parse(raw) as Partial<DocumentCachePayload>;
    if (!belongsToCurrentDevice(parsed)) return { cacheRevision: 0, deletedDocIds: [] };
    return {
      cacheRevision: typeof parsed.cacheRevision === 'number' && Number.isFinite(parsed.cacheRevision)
        ? parsed.cacheRevision
        : 0,
      deletedDocIds: Array.isArray(parsed.deletedDocIds)
        ? parsed.deletedDocIds.filter((id): id is string => typeof id === 'string')
        : [],
    };
  } catch {
    return { cacheRevision: 0, deletedDocIds: [] };
  }
};

let documentCacheMemory: DocumentItem[] | null = null;
let documentCacheMemoryDeviceUuid: string | null = null;
let cacheWriteVersion = 0;

const currentDeviceUuid = (): string => {
  try {
    return getOrCreateDeviceUUID();
  } catch {
    return 'volatile-device';
  }
};

const isDocumentItem = (value: unknown): value is DocumentItem => {
  if (!value || typeof value !== 'object') {
    return false;
  }

  const item = value as Partial<DocumentItem>;
  return (
    typeof item.id === 'string' &&
    typeof item.title === 'string' &&
    typeof item.raw_content === 'string'
  );
};

const normalizeDocuments = (value: unknown): DocumentItem[] => {
  if (!Array.isArray(value)) {
    return [];
  }

  return value.filter(isDocumentItem);
};

const encoder = new TextEncoder();
const measureStorageBytes = (value: string): number => encoder.encode(value).length;

type DocumentWriteState = {
  sequence: number;
  fingerprint: string;
  documents: { id: string; raw: string; preview?: string | null; metadata: string }[];
};

let writeSequence = 0;
let pendingWrite: DocumentWriteState | null = null;
let committedWrite: DocumentWriteState | null = null;

const resetWriteFingerprint = () => {
  pendingWrite = null;
  committedWrite = null;
};

const contentHash = (text: string): number => {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193);
  }
  return hash >>> 0;
};

const writeSnapshot = (documents: DocumentItem[], deviceUuid: string, indexedDb: boolean) => {
  // Capture values, not mutable document references. Serialize metadata just once.
  const entries = documents.map(({ raw_content, content_preview, ...metadata }) => ({
    id: metadata.id, raw: raw_content, preview: content_preview, metadata: JSON.stringify(metadata),
  }));
  const fingerprint = JSON.stringify([deviceUuid, indexedDb, entries.map(({ raw, preview, metadata }) => [
    contentHash(metadata), raw.length, contentHash(raw), preview?.length, preview == null ? preview : contentHash(preview),
  ])]);
  return { fingerprint, documents: entries };
};

const documentsEqual = (left: DocumentWriteState['documents'], right: DocumentWriteState['documents']) =>
  left.length === right.length && left.every((doc, i) =>
    doc.id === right[i].id && doc.raw === right[i].raw && doc.preview === right[i].preview &&
    doc.metadata === right[i].metadata,
  );

const toPreviewDocument = (document: DocumentItem): DocumentItem => {
  const rawContentLength = document.raw_content_length ?? document.raw_content.length;
  const preview = (document.content_preview || document.raw_content).slice(0, DOCUMENT_CACHE_PREVIEW_CHARS);
  // Structured blocks and image assets belong only in the full record.
  const metadata = Object.fromEntries(Object.entries(document).filter(([key, value]) =>
    key !== 'structured_blocks_meta' && (value === null || typeof value !== 'object'),
  ));
  return {
    ...metadata,
    id: document.id,
    device_uuid: document.device_uuid,
    title: document.title,
    created_at: document.created_at,
    raw_content: preview,
    raw_content_length: rawContentLength,
    content_preview: preview,
    content_is_preview: rawContentLength > preview.length || document.content_is_preview === true,
  };
};

const belongsToCurrentDevice = (payload: Partial<DocumentCachePayload>): boolean =>
  !payload.deviceUuid || payload.deviceUuid === currentDeviceUuid();

const uniqueDocuments = (documents: DocumentItem[]): DocumentItem[] =>
  Array.from(new Map(documents.map((document) => [document.id, document])).values())
    .slice(0, DOCUMENT_CACHE_MAX_ITEMS);

const prepareDocumentsForStorage = (payload: DocumentCachePayload, previewOnly: boolean) => {
  const { documents, ...header } = payload;
  if (!previewOnly) {
    const raw = JSON.stringify(payload);
    if (measureStorageBytes(raw) <= DOCUMENT_CACHE_MAX_BYTES) return { documents, raw };
  }

  // Count the exact UTF-8 envelope once, then reuse each encoded preview's JSON.
  const prefix = `${JSON.stringify(header).slice(0, -1)},"documents":[`;
  const suffix = ']}';
  let bytes = measureStorageBytes(prefix + suffix);
  const previews: DocumentItem[] = [];
  const parts: string[] = [];
  for (const document of documents) {
    const preview = toPreviewDocument(document);
    const part = JSON.stringify(preview);
    const nextBytes = bytes + measureStorageBytes(part) + (parts.length ? 1 : 0);
    if (nextBytes > DOCUMENT_CACHE_MAX_BYTES) continue;
    bytes = nextBytes;
    previews.push(preview);
    parts.push(part);
  }
  return { documents: previews, raw: prefix + parts.join(',') + suffix };
};

const writeLocalCache = (payload: DocumentCachePayload, previewOnly: boolean): DocumentItem[] | null => {
  try {
    const prepared = prepareDocumentsForStorage(payload, previewOnly);
    window.localStorage.setItem(DOCUMENT_CACHE_KEY, prepared.raw);
    return prepared.documents;
  } catch {
    resetWriteFingerprint();
    try {
      const fallback = prepareDocumentsForStorage({ ...payload, documents: payload.documents.slice(0, 50) }, true);
      window.localStorage.setItem(DOCUMENT_CACHE_KEY, fallback.raw);
      return fallback.documents;
    } catch {
      window.localStorage.removeItem(DOCUMENT_CACHE_KEY);
      return null;
    }
  }
};

export const readCachedDocuments = (): DocumentItem[] => {
  if (documentCacheMemory) {
    return documentCacheMemoryDeviceUuid === currentDeviceUuid() ? documentCacheMemory : [];
  }
  if (typeof window === 'undefined') {
    return [];
  }

  try {
    const raw = window.localStorage.getItem(DOCUMENT_CACHE_KEY);
    if (!raw) {
      return [];
    }

    const parsed = JSON.parse(raw) as Partial<DocumentCachePayload>;
    if (!belongsToCurrentDevice(parsed)) return [];
    return normalizeDocuments(parsed.documents);
  } catch {
    return [];
  }
};

export const writeCachedDocuments = (documents: DocumentItem[]): void => {
  cacheWriteVersion += 1;
  if (typeof window === 'undefined') {
    return;
  }

  const deviceUuid = currentDeviceUuid();
  const indexedDb = canUseIndexedDbJsonStore();
  const unique = uniqueDocuments(documents);
  const snapshot = writeSnapshot(unique, deviceUuid, indexedDb);
  // A pending B supersedes committed A, even when the next edit reverts to A.
  const previous = pendingWrite ?? committedWrite;
  if (previous?.sequence === writeSequence && previous.fingerprint === snapshot.fingerprint &&
      documentsEqual(previous.documents, snapshot.documents)) return;

  const write = { ...snapshot, sequence: ++writeSequence };
  const localMeta = readLocalMeta();
  const nextRevision = Math.max(localMeta.cacheRevision, cacheWriteVersion) + 1;
  cacheWriteVersion = nextRevision;
  const activeIds = new Set(unique.map((doc) => doc.id));
  const retainedTombstones = localMeta.deletedDocIds.filter((id) => !activeIds.has(id));
  const payload: DocumentCachePayload = {
    version: 1,
    updatedAt: new Date().toISOString(),
    deviceUuid,
    documents: unique,
    cacheRevision: nextRevision,
    deletedDocIds: retainedTombstones,
  };
  documentCacheMemoryDeviceUuid = deviceUuid;
  if (indexedDb) {
    documentCacheMemory = payload.documents;
    writeLocalCache({ ...payload, storageBackend: 'indexedDB' }, true);
    pendingWrite = write;
    void putIndexedDbJsonRecord(DOCUMENT_CACHE_IDB_KEY, payload).then(
      () => {
        if (pendingWrite?.sequence !== write.sequence) return;
        committedWrite = write;
        pendingWrite = null;
      },
      () => {
        if (pendingWrite?.sequence === write.sequence) pendingWrite = null;
      },
    );
  } else {
    pendingWrite = null;
    documentCacheMemory = writeLocalCache(payload, false);
    committedWrite = documentCacheMemory ? write : null;
    if (!documentCacheMemory) documentCacheMemoryDeviceUuid = null;
  }
};

export const hydrateCachedDocumentsFromIndexedDb = async (): Promise<DocumentItem[]> => {
  const startVersion = cacheWriteVersion;
  const localMeta = readLocalMeta();
  resetWriteFingerprint();
  const payload = await getIndexedDbJsonRecord<Partial<DocumentCachePayload>>(DOCUMENT_CACHE_IDB_KEY);
  if (cacheWriteVersion !== startVersion) {
    return readCachedDocuments();
  }
  if (!payload || !belongsToCurrentDevice(payload)) {
    return [];
  }
  const idbRevision = typeof payload.cacheRevision === 'number' && Number.isFinite(payload.cacheRevision)
    ? payload.cacheRevision
    : 0;
  if (localMeta.cacheRevision > 0 && idbRevision < localMeta.cacheRevision) {
    // Reject stale IndexedDB snapshot after a newer local mutation/deletion failed IDB persistence.
    return readCachedDocuments();
  }
  const tombstoneSet = new Set(localMeta.deletedDocIds);
  const documents = normalizeDocuments(payload?.documents).filter((doc) => !tombstoneSet.has(doc.id));
  if (documents.length === 0) {
    return [];
  }
  documentCacheMemory = uniqueDocuments(documents);
  documentCacheMemoryDeviceUuid = currentDeviceUuid();
  if (typeof window !== 'undefined') {
    writeLocalCache({
      version: 1,
      updatedAt: new Date().toISOString(),
      deviceUuid: documentCacheMemoryDeviceUuid,
      documents: documentCacheMemory,
      storageBackend: 'indexedDB',
      cacheRevision: Math.max(idbRevision, localMeta.cacheRevision),
      deletedDocIds: localMeta.deletedDocIds,
    }, true);
  }
  return documentCacheMemory;
};

export const findCachedDocumentById = (documentId: string): DocumentItem | null => {
  const documents = readCachedDocuments();
  return documents.find((item) => item.id === documentId) || null;
};

export const removeCachedDocumentById = (documentId: string): DocumentItem[] => {
  const localMeta = readLocalMeta();
  const nextTombstones = Array.from(new Set([documentId, ...localMeta.deletedDocIds]))
    .slice(0, DOCUMENT_CACHE_TOMBSTONE_LIMIT);
  const documents = readCachedDocuments();
  const nextDocuments = documents.filter((item) => item.id !== documentId);
  const nextRevision = Math.max(localMeta.cacheRevision, cacheWriteVersion) + 1;
  cacheWriteVersion = nextRevision;
  const deviceUuid = currentDeviceUuid();
  const payload: DocumentCachePayload = {
    version: 1,
    updatedAt: new Date().toISOString(),
    deviceUuid,
    documents: uniqueDocuments(nextDocuments),
    cacheRevision: nextRevision,
    deletedDocIds: nextTombstones,
  };
  documentCacheMemoryDeviceUuid = deviceUuid;
  if (typeof window !== 'undefined' && canUseIndexedDbJsonStore()) {
    documentCacheMemory = payload.documents;
    writeLocalCache({ ...payload, storageBackend: 'indexedDB' }, true);
    if (nextDocuments.length === 0) {
      void deleteIndexedDbJsonRecord(DOCUMENT_CACHE_IDB_KEY).catch(() => undefined);
    } else {
      void putIndexedDbJsonRecord(DOCUMENT_CACHE_IDB_KEY, payload).catch(() => undefined);
    }
  } else {
    writeCachedDocuments(nextDocuments);
  }
  return nextDocuments;
};

export const clearCachedDocuments = (): void => {
  cacheWriteVersion += 1;
  resetWriteFingerprint();
  documentCacheMemory = null;
  documentCacheMemoryDeviceUuid = null;
  if (typeof window !== 'undefined') {
    window.localStorage.removeItem(DOCUMENT_CACHE_KEY);
  }
  void deleteIndexedDbJsonRecord(DOCUMENT_CACHE_IDB_KEY).catch(() => undefined);
};

export const __resetDocumentRepositoryForTests = (): void => {
  resetWriteFingerprint();
  documentCacheMemory = null;
  documentCacheMemoryDeviceUuid = null;
  cacheWriteVersion = 0;
};
