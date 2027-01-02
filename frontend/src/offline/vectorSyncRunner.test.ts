import assert from 'node:assert/strict';
import test from 'node:test';

import type { VectorSyncDeltaRequest, VectorSyncDeltaResponse } from '../types/rag';
import {
  __clearVectorStoreMemoryForTests,
  __resetVectorStoreForTests,
  applyVectorSyncDelta,
  ensureLocalVectorStorePersisted,
  ensureLocalVectorStoreHydrated,
  readLocalVectorStore,
} from './vectorStore';
import {
  __installIndexedDbJsonMemoryStoreForTests,
  __resetIndexedDbJsonMemoryStoreForTests,
} from './indexedDbJsonStore';
import { saveVectorSyncFromDelta } from './vectorSync';
import { syncAllVectorDeltaPages } from './vectorSyncRunner';

const createLocalStorage = () => {
  const values = new Map<string, string>([
    ['readverse_device_uuid', '00000000-0000-4000-8000-000000000001'],
  ]);
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
    clear: () => values.clear(),
  };
};

const response = (
  version: string,
  chunks: VectorSyncDeltaResponse['chunks'],
  overrides?: Partial<VectorSyncDeltaResponse>,
): VectorSyncDeltaResponse => ({
  synced: true,
  device_uuid: 'device-sync-runner',
  server_version: version,
  total_vectors: chunks.length,
  collection_name: 'chunks',
  is_full_sync: true,
  returned_count: chunks.length,
  has_more: false,
  next_cursor: null,
  chunks,
  ...overrides,
});

test.beforeEach(async () => {
  (globalThis as { window?: unknown }).window = {
    localStorage: createLocalStorage(),
    dispatchEvent: () => true,
  };
  __installIndexedDbJsonMemoryStoreForTests();
  __resetVectorStoreForTests();
  await Promise.resolve();
});

test.afterEach(() => {
  __resetVectorStoreForTests();
  __resetIndexedDbJsonMemoryStoreForTests();
});

test('restarts from page one when the server version changes during cursor resume', async () => {
  const old = response('old-version', [
    { chunk_id: 'old-1', doc_id: 'old-doc', content: 'old', chunk_index: 0 },
  ]);
  applyVectorSyncDelta(old);
  await ensureLocalVectorStorePersisted();
  saveVectorSyncFromDelta(old, {
    syncedChunkCount: 1,
    retainedChunkCount: 1,
    isComplete: false,
    lastCursor: '1',
  });
  __clearVectorStoreMemoryForTests();

  const calls: VectorSyncDeltaRequest[] = [];
  const fresh = response('new-version', [
    { chunk_id: 'new-1', doc_id: 'new-doc', content: 'new one', chunk_index: 0 },
    { chunk_id: 'new-2', doc_id: 'new-doc', content: 'new two', chunk_index: 1 },
  ]);
  const result = await syncAllVectorDeltaPages({
    pullPage: async (payload) => {
      calls.push(payload);
      return payload.cursor
        ? response('new-version', [fresh.chunks[1]], { is_full_sync: true })
        : fresh;
    },
  });

  assert.equal(calls.length, 2);
  assert.equal(calls[0]?.cursor, '1');
  assert.equal(calls[1]?.cursor, undefined);
  assert.deepEqual(result.snapshot.chunks.map((chunk) => chunk.chunkId), ['new-1', 'new-2']);
});

test('an empty targeted delta removes stale chunks for the replaced document', async () => {
  const initial = response('version-1', [
    { chunk_id: 'stale-1', doc_id: 'doc-stale', content: 'stale', chunk_index: 0 },
  ]);
  applyVectorSyncDelta(initial);
  await ensureLocalVectorStorePersisted();

  const result = await syncAllVectorDeltaPages({
    docIds: ['doc-stale'],
    excludedDocIds: [],
    pullPage: async () =>
      response('version-2', [], {
        is_full_sync: false,
        total_vectors: 0,
      }),
  });

  assert.equal(result.snapshot.chunks.some((chunk) => chunk.docId === 'doc-stale'), false);
});

test('targeted multi-page sync keeps chunks from every page of the document', async () => {
  const initial = response('v1', [{ chunk_id: 'old', doc_id: 'doc-a', content: 'old', chunk_index: 0 }]);
  applyVectorSyncDelta(initial);
  await ensureLocalVectorStorePersisted();
  const result = await syncAllVectorDeltaPages({
    docIds: ['doc-a'],
    excludedDocIds: [],
    pullPage: async ({ cursor }) => cursor
      ? response('v2', [{ chunk_id: 'b', doc_id: 'doc-a', content: 'second', chunk_index: 1 }], { is_full_sync: false })
      : response('v2', [{ chunk_id: 'a', doc_id: 'doc-a', content: 'first', chunk_index: 0 }], { is_full_sync: false, has_more: true, next_cursor: '1' }),
  });
  assert.deepEqual(result.snapshot.chunks.map((chunk) => chunk.chunkId), ['a', 'b']);
});

test('a changed version during pagination restarts against the new version', async () => {
  let calls = 0;
  const result = await syncAllVectorDeltaPages({
    pullPage: async ({ cursor }) => {
      calls += 1;
      if (calls === 1) return response('v1', [{ chunk_id: 'old', doc_id: 'doc-a', content: 'old', chunk_index: 0 }], { has_more: true, next_cursor: '1' });
      if (cursor) return response('v2', [{ chunk_id: 'new-2', doc_id: 'doc-a', content: 'new two', chunk_index: 1 }]);
      return response('v2', [{ chunk_id: 'new-1', doc_id: 'doc-a', content: 'new one', chunk_index: 0 }], { has_more: true, next_cursor: '1' });
    },
  });
  assert.ok(calls >= 4);
  assert.deepEqual(result.snapshot.chunks.map((chunk) => chunk.chunkId), ['new-1', 'new-2']);
});

test('does not resume from a cursor when the persisted snapshot is missing', async () => {
  const incomplete = response('version-missing', [], { total_vectors: 2 });
  saveVectorSyncFromDelta(incomplete, {
    syncedChunkCount: 1,
    retainedChunkCount: 1,
    isComplete: false,
    lastCursor: '1',
  });

  const calls: VectorSyncDeltaRequest[] = [];
  await syncAllVectorDeltaPages({
    pullPage: async (payload) => {
      calls.push(payload);
      return response('version-missing', [
        { chunk_id: 'rebuilt-1', doc_id: 'doc-1', content: 'one', chunk_index: 0 },
        { chunk_id: 'rebuilt-2', doc_id: 'doc-1', content: 'two', chunk_index: 1 },
      ]);
    },
  });

  assert.equal(calls[0]?.cursor, undefined);
});

test('global full sync keeps the complete snapshot through failure and publishes both pages together', async () => {
  const chunk = (id: string) => ({ chunk_id: id, doc_id: id, content: id, chunk_index: 0 });
  await syncAllVectorDeltaPages({ pullPage: async () => response('old', [chunk('old')]) });
  let fail = true;
  const pullPage = async ({ cursor, last_version }: VectorSyncDeltaRequest) => {
    if (!cursor) {
      assert.equal(last_version, 'old');
      return response('new', [chunk('a')], { has_more: true, next_cursor: '1', total_vectors: 2 });
    }
    assert.equal(readLocalVectorStore()?.version, 'old');
    if (fail) throw new Error('offline');
    return response('new', [chunk('b')], { total_vectors: 2 });
  };
  await assert.rejects(syncAllVectorDeltaPages({ pullPage }), /offline/);
  __clearVectorStoreMemoryForTests();
  await ensureLocalVectorStoreHydrated();
  assert.deepEqual(readLocalVectorStore()?.chunks.map((item) => item.chunkId), ['old']);
  fail = false;
  const result = await syncAllVectorDeltaPages({ pullPage });
  assert.equal(result.syncedCount, 2);
  __clearVectorStoreMemoryForTests();
  await ensureLocalVectorStoreHydrated();
  assert.deepEqual(readLocalVectorStore()?.chunks.map((item) => item.chunkId), ['a', 'b']);
});

test('global staging stops after three restarts without replacing the previous snapshot', async () => {
  await syncAllVectorDeltaPages({ pullPage: async () => response('stable', []) });
  let starts = 0;
  await assert.rejects(syncAllVectorDeltaPages({
    pullPage: async ({ cursor }) => cursor
      ? response('changed', [])
      : response(`version-${++starts}`, [], { has_more: true, next_cursor: '1' }),
  }), /云端内容有更新/);
  assert.equal(starts, 4);
  assert.equal(readLocalVectorStore()?.version, 'stable');
});
