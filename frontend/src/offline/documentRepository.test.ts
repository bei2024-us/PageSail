import assert from 'node:assert/strict';
import test from 'node:test';

import {
  __resetDocumentRepositoryForTests,
  clearCachedDocuments,
  DOCUMENT_CACHE_KEY,
  removeCachedDocumentById,
  hydrateCachedDocumentsFromIndexedDb,
  readCachedDocuments,
  writeCachedDocuments,
} from './documentRepository';
import {
  __installIndexedDbJsonMemoryStoreForTests,
  __resetIndexedDbJsonMemoryStoreForTests,
  getIndexedDbJsonRecord,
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

test('identical writes are skipped but same-length edits and clear force persistence', (t) => {
  const storage = installWindowShim();
  storage.setItem('readverse_device_uuid', '11111111-1111-4111-8111-111111111111');
  const writes = t.mock.method(storage, 'setItem');
  const doc = createDocument('doc', 'x'.repeat(3000));
  writeCachedDocuments([doc]);
  writeCachedDocuments([{ ...doc }]);
  assert.equal(writes.mock.callCount(), 1);
  const edited = { ...doc, raw_content: `y${doc.raw_content.slice(1)}` };
  writeCachedDocuments([edited]);
  assert.equal(writes.mock.callCount(), 2);
  assert.equal(readCachedDocuments()[0].raw_content, edited.raw_content);
  clearCachedDocuments();
  assert.equal(storage.getItem(DOCUMENT_CACHE_KEY), null);
  writeCachedDocuments([edited]);
  assert.equal(writes.mock.callCount(), 3);
  assert.ok(storage.getItem(DOCUMENT_CACHE_KEY));
});

test('FNV-1a collisions still persist edits even when the caller reuses the document', () => {
  const storage = installWindowShim();
  const doc = createDocument('collision', '008i8ly3');
  writeCachedDocuments([doc]);
  doc.raw_content = '0-rzasge';
  writeCachedDocuments([doc]);
  assert.equal(JSON.parse(storage.getItem(DOCUMENT_CACHE_KEY)!).documents[0].raw_content, '0-rzasge');
});

test('IndexedDB aborts close handles, allow retry, and never clear a newer pending write', async (t) => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB');
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'indexedDB', original);
    else Reflect.deleteProperty(globalThis, 'indexedDB');
  });
  type Transaction = { onabort?: () => void; oncomplete?: () => void; objectStore: () => unknown };
  const transactions: Transaction[] = [];
  const close = t.mock.fn();
  const put = t.mock.fn();
  const db = {
    close,
    transaction() {
      const transaction = { objectStore: () => ({ put, get: () => ({ result: 'uncommitted' }) }) };
      transactions.push(transaction);
      return transaction;
    },
  };
  Object.defineProperty(globalThis, 'indexedDB', { configurable: true, value: {
    open() {
      const request = { result: db, onsuccess: () => {} };
      queueMicrotask(() => request.onsuccess());
      return request;
    },
  } });
  const tick = () => new Promise<void>((resolve) => setImmediate(resolve));
  const first = createDocument('retry', 'A');
  const second = createDocument('retry', 'B');
  writeCachedDocuments([first]);
  await tick();
  transactions[0].onabort!();
  await tick();
  assert.equal(close.mock.callCount(), 1);
  writeCachedDocuments([first]);
  await tick();
  assert.equal(put.mock.callCount(), 2);
  transactions[1].oncomplete!();
  await tick();
  writeCachedDocuments([first]); // Committed duplicate.
  writeCachedDocuments([second]);
  writeCachedDocuments([first]); // Revert while B is pending.
  await tick();
  assert.equal(put.mock.callCount(), 4);
  assert.equal(readCachedDocuments()[0].raw_content, 'A');
  transactions[2].onabort!();
  await tick();
  writeCachedDocuments([first]);
  await tick();
  assert.equal(put.mock.callCount(), 4);
  transactions[3].oncomplete!();
  const read = getIndexedDbJsonRecord('aborted');
  await tick();
  transactions[4].onabort!();
  await assert.rejects(read, /abort offline indexedDB record read/);
  assert.equal(close.mock.callCount(), 5);
});

test('previews omit heavy metadata and skip an oversized entry without using the remaining budget', () => {
  const storage = installWindowShim();
  const store = __installIndexedDbJsonMemoryStoreForTests();
  const huge = 'x'.repeat(1_600_000);
  const heavy = {
    ...createDocument('heavy', 'body'),
    structured_blocks_meta: [{ text_excerpt: huge }],
    image_assets: [{ image_url: huge }],
  };
  const oversized = { ...createDocument('oversized', 'large'), title: huge };
  writeCachedDocuments([heavy, oversized, createDocument('small', 'small content')]);
  const previews: DocumentItem[] = JSON.parse(storage.getItem(DOCUMENT_CACHE_KEY)!).documents;
  assert.deepEqual(previews.map((doc) => doc.id), ['heavy', 'small']);
  assert.equal(previews[0].structured_blocks_meta, undefined);
  assert.equal(previews[0].image_assets, undefined);
  const full = store.get(`${DOCUMENT_CACHE_KEY}:full`) as { documents: DocumentItem[] };
  assert.equal(full.documents[0].structured_blocks_meta?.[0].text_excerpt, huge);
  assert.equal(full.documents.length, 3);
});

test('deduplication respects device, backend, and removal and skips duplicate IndexedDB puts', () => {
  const storage = installWindowShim();
  const docs = [createDocument('first', 'a'), createDocument('second', 'b')];
  writeCachedDocuments(docs);
  const device = '22222222-2222-4222-8222-222222222222';
  storage.setItem('readverse_device_uuid', device);
  writeCachedDocuments(docs);
  assert.equal(JSON.parse(storage.getItem(DOCUMENT_CACHE_KEY)!).deviceUuid, device);
  const db = __installIndexedDbJsonMemoryStoreForTests();
  writeCachedDocuments(docs);
  const key = `${DOCUMENT_CACHE_KEY}:full`;
  const record = db.get(key);
  assert.ok(record);
  writeCachedDocuments(docs);
  assert.equal(db.get(key), record);
  removeCachedDocumentById('first');
  assert.deepEqual(readCachedDocuments(), [docs[1]]);
  removeCachedDocumentById('second');
  assert.equal(db.has(key), false);
  assert.deepEqual(readCachedDocuments(), []);
});

test('220 oversized previews keep the longest prefix within the UTF-8 payload budget', () => {
  const storage = installWindowShim();
  __installIndexedDbJsonMemoryStoreForTests();
  const docs = Array.from({ length: 220 }, (_, index) => ({
    ...createDocument(String(index), '中'.repeat(1200)),
    content_preview: '中'.repeat(1200),
    content_is_preview: true,
    raw_content_length: 5000,
    title: '文'.repeat(250),
  }));
  assert.doesNotThrow(() => writeCachedDocuments(docs));
  const raw = storage.getItem(DOCUMENT_CACHE_KEY);
  assert.ok(raw);
  assert.ok(Buffer.byteLength(raw) <= 1_500_000);
  const payload = JSON.parse(raw) as { documents: DocumentItem[] };
  const count = payload.documents.length;
  assert.ok(count > 50 && count < 200);
  assert.deepEqual(payload.documents, docs.slice(0, count));
  payload.documents.push(docs[count]);
  assert.ok(Buffer.byteLength(JSON.stringify(payload)) > 1_500_000);
  assert.equal(readCachedDocuments().length, 200);
});
