import assert from 'node:assert/strict';
import test from 'node:test';

import {
  __resetDocumentRepositoryForTests,
  DOCUMENT_CACHE_KEY,
  hydrateCachedDocumentsFromIndexedDb,
  readCachedDocuments,
  writeCachedDocuments,
} from './documentRepository';
import {
  __installIndexedDbJsonMemoryStoreForTests,
  __resetIndexedDbJsonMemoryStoreForTests,
} from './indexedDbJsonStore';
import type { DocumentItem } from '../types/document';

const createLocalStorageMock = (maxValueBytes = Number.POSITIVE_INFINITY) => {
  const store = new Map<string, string>();
  return {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      if (new TextEncoder().encode(value).length > maxValueBytes) {
        throw new Error('QuotaExceededError');
      }
      store.set(key, value);
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
    clear: () => {
      store.clear();
    },
  };
};

const installWindowShim = (maxValueBytes?: number) => {
  const localStorage = createLocalStorageMock(maxValueBytes);
  (globalThis as { window?: unknown }).window = { localStorage };
  return localStorage;
};

const createDocument = (id: string, rawContent: string): DocumentItem => ({
  id,
  device_uuid: 'device-doc-cache',
  title: `文档 ${id}`,
  raw_content: rawContent,
  created_at: null,
});

test.beforeEach(() => {
  installWindowShim();
  __resetDocumentRepositoryForTests();
  __resetIndexedDbJsonMemoryStoreForTests();
});

test.afterEach(() => {
  __resetDocumentRepositoryForTests();
  __resetIndexedDbJsonMemoryStoreForTests();
});

test('writeCachedDocuments degrades oversized full content into preview cache', () => {
  installWindowShim(200_000);
  const hugeContent = '长文正文'.repeat(80_000);

  assert.doesNotThrow(() => writeCachedDocuments([createDocument('doc-huge', hugeContent)]));

  const cached = readCachedDocuments();
  assert.equal(cached.length, 1);
  assert.equal(cached[0]?.id, 'doc-huge');
  assert.equal(cached[0]?.content_is_preview, true);
  assert.equal(cached[0]?.raw_content.length, 1200);
  assert.equal(cached[0]?.raw_content_length, hugeContent.length);
});

test('writeCachedDocuments keeps full content in indexedDB and only previews in localStorage', async () => {
  const localStorage = installWindowShim(20_000);
  __installIndexedDbJsonMemoryStoreForTests();
  const hugeContent = 'IndexedDB 正文缓存'.repeat(20_000);

  writeCachedDocuments([createDocument('doc-idb', hugeContent)]);

  const currentSession = readCachedDocuments();
  assert.equal(currentSession[0]?.raw_content.length, hugeContent.length);

  const rawPreview = localStorage.getItem(DOCUMENT_CACHE_KEY);
  assert.ok(rawPreview);
  const parsedPreview = JSON.parse(rawPreview) as { documents: DocumentItem[]; storageBackend?: string };
  assert.equal(parsedPreview.storageBackend, 'indexedDB');
  assert.equal(parsedPreview.documents[0]?.content_is_preview, true);
  assert.equal(parsedPreview.documents[0]?.raw_content.length, 1200);

  __resetDocumentRepositoryForTests();
  assert.equal(readCachedDocuments()[0]?.raw_content.length, 1200);

  const hydrated = await hydrateCachedDocumentsFromIndexedDb();
  assert.equal(hydrated[0]?.raw_content.length, hugeContent.length);
  assert.equal(readCachedDocuments()[0]?.raw_content.length, hugeContent.length);
});

test('writeCachedDocuments persists indexedDB content when localStorage preview quota is tiny', async () => {
  const localStorage = installWindowShim(10);
  __installIndexedDbJsonMemoryStoreForTests();
  const hugeContent = '极小配额下仍保留全文'.repeat(1000);

  writeCachedDocuments([createDocument('doc-idb-no-preview', hugeContent)]);

  assert.equal(localStorage.getItem(DOCUMENT_CACHE_KEY), null);
  assert.equal(readCachedDocuments()[0]?.raw_content.length, hugeContent.length);

  __resetDocumentRepositoryForTests();
  assert.deepEqual(readCachedDocuments(), []);

  const hydrated = await hydrateCachedDocumentsFromIndexedDb();
  assert.equal(hydrated[0]?.raw_content.length, hugeContent.length);
});

test('writeCachedDocuments removes corrupt cache instead of throwing when quota is too small', () => {
  installWindowShim(10);

  assert.doesNotThrow(() => writeCachedDocuments([createDocument('doc-tiny-quota', '正文')]));
  assert.deepEqual(readCachedDocuments(), []);
});

test('late IndexedDB hydration cannot overwrite a newer in-memory write', async () => {
  const localStorage = installWindowShim();
  localStorage.setItem('readverse_device_uuid', 'device-doc-cache');
  const store = __installIndexedDbJsonMemoryStoreForTests();
  const oldDocument = createDocument('old', 'old content');
  const newDocument = createDocument('new', 'new content');
  store.set(`${DOCUMENT_CACHE_KEY}:full`, {
    version: 1,
    updatedAt: new Date().toISOString(),
    documents: [oldDocument],
    deviceUuid: 'device-doc-cache',
  });

  const hydration = hydrateCachedDocumentsFromIndexedDb();
  writeCachedDocuments([newDocument]);
  const result = await hydration;
  assert.deepEqual(result.map((item) => item.id), ['new']);
  assert.deepEqual(readCachedDocuments().map((item) => item.id), ['new']);
});

test('document cache payloads from another device are isolated', () => {
  const localStorage = installWindowShim();
  localStorage.setItem(DOCUMENT_CACHE_KEY, JSON.stringify({
    version: 1,
    updatedAt: new Date().toISOString(),
    deviceUuid: 'other-device',
    documents: [createDocument('other', 'other content')],
  }));
  assert.deepEqual(readCachedDocuments(), []);
});
