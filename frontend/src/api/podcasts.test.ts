import assert from 'node:assert/strict';
import test from 'node:test';

import { planPodcastEpisode, synthesizePodcastEpisode, updatePodcastEpisodeScript } from './podcasts';

const origFetch = globalThis.fetch;
const origLocalStorage = (globalThis as { localStorage?: Storage }).localStorage;

const createMemoryStorage = (): Storage => {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.get(key) ?? null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    },
  };
};

const origWindow = (globalThis as { window?: unknown }).window;

test.beforeEach(() => {
  const storage = createMemoryStorage();
  storage.setItem('readverse_device_uuid', 'c3652aba-708e-5c0d-842e-4fa3f81aaea8');
  storage.setItem('readverse_device_secret', 'a'.repeat(32));
  Object.defineProperty(globalThis, 'localStorage', {
    value: storage,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'window', {
    value: {
      localStorage: storage,
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
    },
    configurable: true,
    writable: true,
  });
});

test.afterEach(() => {
  globalThis.fetch = origFetch;
  if (origLocalStorage === undefined) {
    delete (globalThis as { localStorage?: Storage }).localStorage;
  } else {
    Object.defineProperty(globalThis, 'localStorage', {
      value: origLocalStorage,
      configurable: true,
      writable: true,
    });
  }
  if (origWindow === undefined) {
    delete (globalThis as { window?: unknown }).window;
  } else {
    Object.defineProperty(globalThis, 'window', {
      value: origWindow,
      configurable: true,
      writable: true,
    });
  }
});

test('planPodcastEpisode posts to /api/v1/podcasts/episodes/plan with payload', async () => {
  let calledUrl = '';
  let calledMethod = '';
  let calledBody: Record<string, unknown> = {};

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calledUrl = String(input);
    calledMethod = init?.method || 'GET';
    calledBody = JSON.parse(String(init?.body || '{}'));
    return new Response(
      JSON.stringify({
        episode_id: 'ep-1',
        scope: 'single_doc',
        segments: [],
        outline: [],
        cache_stats: { total_segments: 0, reused_segments: 0, pending_synthesis_segments: 0, ready_segments: 0, failed_segments: 0 },
        capabilities: ['segment_cache'],
      }),
      { status: 201, headers: { 'Content-Type': 'application/json' } },
    );
  }) as typeof fetch;

  const ep = await planPodcastEpisode({
    scope: 'single_doc',
    source_doc_ids: ['doc-1'],
    mode: 'debate',
    focus_topic: '量化',
    target_length: 'short',
    use_llm: false,
  });

  assert.equal(calledUrl, '/api/v1/podcasts/episodes/plan');
  assert.equal(calledMethod, 'POST');
  assert.equal(calledBody.mode, 'debate');
  assert.equal(calledBody.focus_topic, '量化');
  assert.equal(ep.episode_id, 'ep-1');
});

test('updatePodcastEpisodeScript sends expected_revision with PUT', async () => {
  let method = '';
  let body: Record<string, unknown> = {};

  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    method = init?.method || '';
    body = JSON.parse(String(init?.body || '{}'));
    return new Response(JSON.stringify({ episode_id: 'ep-1', revision: 2, segments: [] }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;

  const updated = await updatePodcastEpisodeScript('ep-1', {
    expected_revision: 1,
    segments: [{ section_title: 'S1', speaker: '主持人A', text: '测试台词', evidence_refs: [] }],
  });

  assert.equal(method, 'PUT');
  assert.equal(body.expected_revision, 1);
  assert.equal(updated.revision, 2);
});

test('synthesizePodcastEpisode attaches X-Idempotency-Key and segment_ids', async () => {
  let observedHeaders: Headers | null = null;
  let body: Record<string, unknown> = {};

  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    observedHeaders = new Headers(init?.headers);
    body = JSON.parse(String(init?.body || '{}'));
    return new Response(JSON.stringify({ episode_id: 'ep-1', status: 'synthesizing', segments: [] }), {
      status: 202,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;

  await synthesizePodcastEpisode('ep-1', { segment_ids: ['seg-3'] });
  assert.ok(observedHeaders?.get('X-Idempotency-Key'));
  assert.deepEqual(body.segment_ids, ['seg-3']);
});
