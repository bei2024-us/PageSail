import assert from 'node:assert/strict';
import test from 'node:test';

import { readInsightSnapshot, writeInsightSnapshot } from './insightSnapshot';

const deviceUuid = '00000000-0000-4000-8000-000000000000';
const graph = {
  nodes: [{ id: 'topic', label: '检索', doc_ids: ['doc-1'] }],
  edges: [],
};

test.afterEach(() => {
  delete (globalThis as { window?: unknown }).window;
});

test('a full localStorage does not discard a successful cloud graph', () => {
  (globalThis as { window?: unknown }).window = {
    localStorage: {
      getItem: (key: string) => key === 'readverse_device_uuid' ? deviceUuid : null,
      setItem: () => { throw new Error('QuotaExceededError'); },
    },
  };

  const snapshot = writeInsightSnapshot(graph);
  assert.equal(snapshot.deviceUuid, deviceUuid);
  assert.deepEqual(snapshot.data, graph);
  assert.equal(readInsightSnapshot(), null);
});
