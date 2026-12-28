import assert from 'node:assert/strict';
import test from 'node:test';

import { apiFetch } from './client';

class MemoryStorage {
  private readonly values = new Map<string, string>();

  getItem(key: string): string | null {
    return this.values.get(key) ?? null;
  }

  setItem(key: string, value: string): void {
    this.values.set(key, value);
  }
}

const installWindowShim = () => {
  const storage = new MemoryStorage();
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      localStorage: storage,
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
    },
  });
  return storage;
};

test('apiFetch passes external AbortSignal to fetch and preserves AbortError', async () => {
  installWindowShim();
  let observedSignal: AbortSignal | null = null;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = ((_url, init) => {
    observedSignal = init?.signal instanceof AbortSignal ? init.signal : null;
    return new Promise<Response>((_resolve, reject) => {
      const rejectAbort = () => reject(new DOMException('Aborted', 'AbortError'));
      if (observedSignal?.aborted) {
        rejectAbort();
        return;
      }
      observedSignal?.addEventListener('abort', rejectAbort, { once: true });
    });
  }) as typeof fetch;

  try {
    const controller = new AbortController();
    const request = apiFetch('/api/test', { signal: controller.signal });
    controller.abort();

    await assert.rejects(
      request,
      (error) => error instanceof DOMException && error.name === 'AbortError',
    );
    assert.equal(observedSignal?.aborted, true);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('apiFetch sends device UUID and device secret headers', async () => {
  const storage = installWindowShim();
  storage.setItem('readverse_device_uuid', 'c3652aba-708e-5c0d-842e-4fa3f81aaea8');
  storage.setItem('readverse_device_secret', 'a'.repeat(32));
  let observedHeaders: Headers | null = null;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = ((_url, init) => {
    observedHeaders = init?.headers instanceof Headers ? init.headers : new Headers(init?.headers);
    return Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 }));
  }) as typeof fetch;

  try {
    await apiFetch<{ ok: boolean }>('/api/test');
  } finally {
    globalThis.fetch = originalFetch;
  }

  assert.equal(observedHeaders?.get('X-Device-UUID'), 'c3652aba-708e-5c0d-842e-4fa3f81aaea8');
  assert.equal(observedHeaders?.get('X-Device-Secret'), 'a'.repeat(32));
});

test('apiFetch honors custom timeoutMs without forwarding it to fetch init', async () => {
  installWindowShim();
  let observedInit: RequestInit | undefined;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = ((_url, init) => {
    observedInit = init;
    return new Promise<Response>((_resolve, reject) => {
      const rejectAbort = () => reject(new DOMException('Aborted', 'AbortError'));
      if (init?.signal?.aborted) {
        rejectAbort();
        return;
      }
      init?.signal?.addEventListener('abort', rejectAbort, { once: true });
    });
  }) as typeof fetch;

  try {
    await assert.rejects(
      apiFetch('/api/slow', { timeoutMs: 25 }),
      /API request timed out/,
    );
  } finally {
    globalThis.fetch = originalFetch;
  }

  assert.equal('timeoutMs' in (observedInit ?? {}), false);
});

test('apiFetch times out when headers arrive immediately but JSON body stalls', async () => {
  installWindowShim();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (() =>
    Promise.resolve({
      ok: true,
      status: 200,
      statusText: 'OK',
      headers: new Headers({ 'content-type': 'application/json' }),
      json: () => new Promise(() => {}),
      text: () => new Promise(() => {}),
    } as unknown as Response)) as typeof fetch;

  try {
    await assert.rejects(apiFetch('/api/stalled-body', { timeoutMs: 25 }), /API request timed out/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('apiFetch aborts cleanly during delayed response body consumption', async () => {
  installWindowShim();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (() =>
    Promise.resolve({
      ok: true,
      status: 200,
      statusText: 'OK',
      headers: new Headers({ 'content-type': 'application/json' }),
      json: () => new Promise((resolve) => globalThis.setTimeout(() => resolve({ ok: true }), 200)),
      text: () => Promise.resolve(''),
    } as unknown as Response)) as typeof fetch;

  try {
    const controller = new AbortController();
    const request = apiFetch('/api/delayed-body', { signal: controller.signal, timeoutMs: 500 });
    globalThis.setTimeout(() => controller.abort(), 15);
    await assert.rejects(
      request,
      (error) => error instanceof DOMException && error.name === 'AbortError',
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('apiFetch preserves structured backend error message and trace_id', async () => {
  installWindowShim();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (() =>
    Promise.resolve(
      new Response(
        JSON.stringify({ detail: { code: 'bad_req', message: '参数无效', trace_id: 'tr-123' } }),
        { status: 400, statusText: 'Bad Request', headers: { 'content-type': 'application/json' } },
      ),
    )) as typeof fetch;

  try {
    await assert.rejects(apiFetch('/api/fail'), /参数无效（trace tr-123）/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('apiFetch parses top-level error envelope and returns undefined for 204', async () => {
  installWindowShim();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (() =>
    Promise.resolve(
      new Response(
        JSON.stringify({ code: 'internal_error', message: '服务暂时出错', trace_id: 'tr-500' }),
        { status: 500, statusText: 'Internal Server Error', headers: { 'content-type': 'application/json' } },
      ),
    )) as typeof fetch;

  try {
    await assert.rejects(apiFetch('/api/boom'), /服务暂时出错（trace tr-500）/);
    globalThis.fetch = (() =>
      Promise.resolve(new Response(null, { status: 204, statusText: 'No Content' }))) as typeof fetch;
    assert.equal(await apiFetch('/api/empty'), undefined);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
