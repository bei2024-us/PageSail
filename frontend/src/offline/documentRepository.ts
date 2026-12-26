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

type DocumentCachePayload = {
  version: 1;
  updatedAt: string;
  documents: DocumentItem[];
  storageBackend?: 'localStorage' | 'indexedDB';
  deviceUuid?: string;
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

const measureStorageBytes = (value: string): number => new TextEncoder().encode(value).length;

const toPreviewDocument = (document: DocumentItem): DocumentItem => {
  const rawContentLength = document.raw_content_length ?? document.raw_content.length;
  const preview = (document.content_preview || document.raw_content).slice(0, DOCUMENT_CACHE_PREVIEW_CHARS);
  return {
    ...document,
    raw_content: preview,
    raw_content_length: rawContentLength,
    content_preview: preview,
    content_is_preview: rawContentLength > preview.length || document.content_is_preview === true,
  };
};

const buildCachePayload = (documents: DocumentItem[]): DocumentCachePayload => ({
  version: 1,
  updatedAt: new Date().toISOString(),
  documents,
  deviceUuid: currentDeviceUuid(),
});

const serializeCachePayload = (documents: DocumentItem[]): string =>
  JSON.stringify(buildCachePayload(documents));

const belongsToCurrentDevice = (payload: Partial<DocumentCachePayload>): boolean =>
  !payload.deviceUuid || payload.deviceUuid === currentDeviceUuid();

const prepareDocumentsForStorage = (documents: DocumentItem[]): DocumentItem[] => {
  const uniqueDocuments = Array.from(new Map(documents.map((document) => [document.id, document])).values())
    .slice(0, DOCUMENT_CACHE_MAX_ITEMS);
  let raw = serializeCachePayload(uniqueDocuments);
  if (measureStorageBytes(raw) <= DOCUMENT_CACHE_MAX_BYTES) {
    return uniqueDocuments;
  }

  let previewDocuments = uniqueDocuments.map(toPreviewDocument);
  raw = serializeCachePayload(previewDocuments);
  while (previewDocuments.length > 0 && measureStorageBytes(raw) > DOCUMENT_CACHE_MAX_BYTES) {
    previewDocuments = previewDocuments.slice(0, -1);
    raw = serializeCachePayload(previewDocuments);
  }
  return previewDocuments;
};

const prepareDocumentsForIndexedDb = (documents: DocumentItem[]): DocumentItem[] =>
  Array.from(new Map(documents.map((document) => [document.id, document])).values())
    .slice(0, DOCUMENT_CACHE_MAX_ITEMS);

const writeDocumentsToIndexedDb = (documents: DocumentItem[]): void => {
  if (!canUseIndexedDbJsonStore()) {
    return;
  }
  void putIndexedDbJsonRecord(DOCUMENT_CACHE_IDB_KEY, buildCachePayload(documents)).catch(() => {
    // IndexedDB persistence is best effort; localStorage preview cache remains available.
  });
};

const writePreviewDocumentsToLocalStorage = (documents: DocumentItem[]): boolean => {
  if (typeof window === 'undefined') {
    return false;
  }

  const previewDocuments = prepareDocumentsForStorage(documents.map(toPreviewDocument));
  try {
    window.localStorage.setItem(
      DOCUMENT_CACHE_KEY,
      JSON.stringify({
        ...buildCachePayload(previewDocuments),
        storageBackend: canUseIndexedDbJsonStore() ? 'indexedDB' : 'localStorage',
      } satisfies DocumentCachePayload),
    );
    return true;
  } catch {
    try {
      window.localStorage.setItem(
        DOCUMENT_CACHE_KEY,
        JSON.stringify({
          ...buildCachePayload(previewDocuments.map(toPreviewDocument).slice(0, 50)),
          storageBackend: canUseIndexedDbJsonStore() ? 'indexedDB' : 'localStorage',
        } satisfies DocumentCachePayload),
      );
      return true;
    } catch {
      window.localStorage.removeItem(DOCUMENT_CACHE_KEY);
      return false;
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

  const indexedDbDocuments = prepareDocumentsForIndexedDb(documents);
  if (canUseIndexedDbJsonStore()) {
    writePreviewDocumentsToLocalStorage(indexedDbDocuments);
    documentCacheMemory = indexedDbDocuments;
    documentCacheMemoryDeviceUuid = currentDeviceUuid();
    writeDocumentsToIndexedDb(indexedDbDocuments);
    return;
  }

  const preparedDocuments = prepareDocumentsForStorage(documents);
  try {
    window.localStorage.setItem(DOCUMENT_CACHE_KEY, serializeCachePayload(preparedDocuments));
    documentCacheMemory = preparedDocuments;
    documentCacheMemoryDeviceUuid = currentDeviceUuid();
  } catch {
    try {
      const fallbackDocuments = preparedDocuments.map(toPreviewDocument).slice(0, 50);
      window.localStorage.setItem(
        DOCUMENT_CACHE_KEY,
        serializeCachePayload(fallbackDocuments),
      );
      documentCacheMemory = fallbackDocuments;
      documentCacheMemoryDeviceUuid = currentDeviceUuid();
    } catch {
      window.localStorage.removeItem(DOCUMENT_CACHE_KEY);
      documentCacheMemory = null;
      documentCacheMemoryDeviceUuid = null;
    }
  }
};

export const hydrateCachedDocumentsFromIndexedDb = async (): Promise<DocumentItem[]> => {
  const startVersion = cacheWriteVersion;
  const payload = await getIndexedDbJsonRecord<Partial<DocumentCachePayload>>(DOCUMENT_CACHE_IDB_KEY);
  if (cacheWriteVersion !== startVersion) {
    return readCachedDocuments();
  }
  if (!payload || !belongsToCurrentDevice(payload)) {
    return [];
  }
  const documents = normalizeDocuments(payload?.documents);
  if (documents.length === 0) {
    return [];
  }
  documentCacheMemory = prepareDocumentsForIndexedDb(documents);
  documentCacheMemoryDeviceUuid = currentDeviceUuid();
  writePreviewDocumentsToLocalStorage(documentCacheMemory);
  return documentCacheMemory;
};

export const findCachedDocumentById = (documentId: string): DocumentItem | null => {
  const documents = readCachedDocuments();
  return documents.find((item) => item.id === documentId) || null;
};

export const removeCachedDocumentById = (documentId: string): DocumentItem[] => {
  cacheWriteVersion += 1;
  const documents = readCachedDocuments();
  const nextDocuments = documents.filter((item) => item.id !== documentId);
  writeCachedDocuments(nextDocuments);
  if (nextDocuments.length === 0) {
    void deleteIndexedDbJsonRecord(DOCUMENT_CACHE_IDB_KEY).catch(() => undefined);
  }
  return nextDocuments;
};

export const clearCachedDocuments = (): void => {
  cacheWriteVersion += 1;
  documentCacheMemory = null;
  documentCacheMemoryDeviceUuid = null;
  if (typeof window !== 'undefined') {
    window.localStorage.removeItem(DOCUMENT_CACHE_KEY);
  }
  void deleteIndexedDbJsonRecord(DOCUMENT_CACHE_IDB_KEY).catch(() => undefined);
};

export const __resetDocumentRepositoryForTests = (): void => {
  documentCacheMemory = null;
  documentCacheMemoryDeviceUuid = null;
  cacheWriteVersion = 0;
};
