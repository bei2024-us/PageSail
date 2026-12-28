import assert from 'node:assert/strict';
import test from 'node:test';

import {
  enhanceKnowledgeGraph,
  fetchKnowledgeEgoGraph,
  fetchKnowledgeGraphOverview,
  fetchKnowledgeNodeEvidence,
  syncKnowledgeGraph,
} from './knowledgeGraph';

const installBrowserShims = () => {
  const storage = new Map<string, string>();
  const localStorage = {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => {
      storage.set(key, value);
    },
    removeItem: (key: string) => {
      storage.delete(key);
    },
    clear: () => storage.clear(),
  };
  Object.defineProperty(globalThis, 'localStorage', { value: localStorage, configurable: true });
  Object.defineProperty(globalThis, 'window', {
    value: {
      localStorage,
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
      location: { origin: 'http://localhost:5173', hostname: 'localhost' },
    },
    configurable: true,
  });
};

test('knowledgeGraph API client builds expected endpoints and query strings', async () => {
  installBrowserShims();
  const originalFetch = globalThis.fetch;
  const calls: Array<{ url: string; method: string }> = [];

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), method: init?.method || 'GET' });
    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;

  try {
    await fetchKnowledgeGraphOverview({ maxNodes: 30, relationTypes: ['contrasts', 'refutes'] });
    await syncKnowledgeGraph({ force: true });
    await fetchKnowledgeEgoGraph('node-1', { maxNeighbors: 12, relationTypes: ['synonym'] });
    await fetchKnowledgeNodeEvidence('node-1', 'edge-9');
    await enhanceKnowledgeGraph({ max_claims: 4 });

    assert.equal(calls.length, 5);
    assert.ok(calls[0].url.includes('/api/v1/knowledge-graph/overview?max_nodes=30&relation_types=contrasts%2Crefutes'));
    assert.equal(calls[0].method, 'GET');
    assert.ok(calls[1].url.endsWith('/api/v1/knowledge-graph/sync'));
    assert.equal(calls[1].method, 'POST');
    assert.ok(calls[2].url.includes('/api/v1/knowledge-graph/nodes/node-1/ego?max_neighbors=12&relation_types=synonym'));
    assert.ok(calls[3].url.includes('/api/v1/knowledge-graph/nodes/node-1/evidence?edge_id=edge-9'));
    assert.ok(calls[4].url.endsWith('/api/v1/knowledge-graph/enhance'));
    assert.equal(calls[4].method, 'POST');
  } finally {
    globalThis.fetch = originalFetch;
  }
});
