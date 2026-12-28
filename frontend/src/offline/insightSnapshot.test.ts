import assert from 'node:assert/strict';
import test from 'node:test';

import {
  __installIndexedDbJsonMemoryStoreForTests,
  __resetIndexedDbJsonMemoryStoreForTests,
} from './indexedDbJsonStore';
import {
  convertLegacyTreeToOverview,
  readGraphSnapshotV2,
  readInsightSnapshot,
  writeGraphSnapshotV2,
  writeInsightSnapshot,
} from './insightSnapshot';

const deviceUuid = '00000000-0000-4000-8000-000000000000';
const graph = {
  nodes: [{ id: 'topic', label: '检索', doc_ids: ['doc-1'] }],
  edges: [],
};

test.afterEach(() => {
  delete (globalThis as { window?: unknown }).window;
  __resetIndexedDbJsonMemoryStoreForTests();
});

test('a full localStorage does not discard a successful cloud graph', () => {
  (globalThis as { window?: unknown }).window = {
    localStorage: {
      getItem: (key: string) => (key === 'readverse_device_uuid' ? deviceUuid : null),
      setItem: () => {
        throw new Error('QuotaExceededError');
      },
    },
  };

  const snapshot = writeInsightSnapshot(graph);
  assert.equal(snapshot.deviceUuid, deviceUuid);
  assert.deepEqual(snapshot.data, graph);
  assert.equal(readInsightSnapshot(), null);
});

test('GraphSnapshotV2 roundtrips through IndexedDB and falls back to V1 snapshot', async () => {
  __installIndexedDbJsonMemoryStoreForTests();
  const storage = new Map<string, string>([['readverse_device_uuid', deviceUuid]]);
  (globalThis as { window?: unknown }).window = {
    localStorage: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => {
        storage.set(key, value);
      },
    },
  };

  // Fallback to V1 when V2 is empty.
  writeInsightSnapshot({
    nodes: [
      { id: 'root', label: '阅读认知网络', doc_ids: [] },
      { id: 'k1', label: '混合检索', doc_ids: ['doc-1'] },
      { id: 'd-doc-1', label: '文档 1', doc_ids: ['doc-1'] },
    ],
    edges: [{ source: 'k1', target: 'd-doc-1', weight: 0.8 }],
  });
  const fallback = await readGraphSnapshotV2();
  assert.ok(fallback);
  assert.equal(fallback.schemaVersion, 2);
  assert.equal(fallback.overview.nodes.length, 2);
  assert.equal(fallback.overview.edges.length, 1);

  // V2 write overrides V1 fallback cleanly.
  const overview = convertLegacyTreeToOverview(graph, '2026-12-28T12:00:00Z');
  await writeGraphSnapshotV2(overview);
  const loaded = await readGraphSnapshotV2();
  assert.ok(loaded);
  assert.equal(loaded.overview.nodes[0].label, '检索');
  assert.equal(loaded.updatedAt, '2026-12-28T12:00:00Z');
});
