import assert from 'node:assert/strict';
import test from 'node:test';

import { useAppStore } from './useAppStore';

const createStorage = () => {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); },
  };
};

test('fetchDocuments tracks deferred cold-start failure and clears it after success', async () => {
  const storage = createStorage();
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      localStorage: storage,
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
    },
  });
  const originalFetch = globalThis.fetch;
  let shouldFail = true;
  globalThis.fetch = (async () => {
    if (shouldFail) {
      return new Response('offline', { status: 503 });
    }
    return new Response(JSON.stringify([]), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }) as typeof fetch;

  try {
    useAppStore.setState({
      documents: [],
      documentsError: null,
      initialFetchDeferred: false,
      isUsingOfflineDocuments: false,
    });
    await useAppStore.getState().fetchDocuments();
    assert.equal(useAppStore.getState().initialFetchDeferred, true);
    assert.match(useAppStore.getState().documentsError ?? '', /API request failed/);

    shouldFail = false;
    await useAppStore.getState().fetchDocuments();
    assert.equal(useAppStore.getState().initialFetchDeferred, false);
    assert.equal(useAppStore.getState().documentsError, null);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
