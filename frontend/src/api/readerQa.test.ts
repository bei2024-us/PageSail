import assert from 'node:assert/strict';
import test from 'node:test';

import { askReaderQaLocalFirst, askReaderQaStream, formatReaderQaErrorMessage } from './readerQa';
import { saveByokConfig } from '../lib/byokPreferences';
import type { ReaderQaRequest } from '../types/readerQa';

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
  storage.setItem('readverse_device_uuid', 'c3652aba-708e-5c0d-842e-4fa3f81aaea8');
  storage.setItem('readverse_device_secret', 'b'.repeat(32));
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      localStorage: storage,
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
    },
  });
};

const createPayload = (): ReaderQaRequest => ({
  question: '为什么 Insight 要盖住 QA 浮层？',
  current_doc_id: 'f6cb91fe-a1a5-4173-a8e8-7a0256841980',
  current_paragraph_id: 'rvp-06jt455',
  current_paragraph_text: 'AI Insight 打开时应避免与 Reader QA 浮层互相遮挡。',
  neighbor_paragraphs: [],
  rag_hits: [],
  answer_length: 'standard',
  evidence_density: 'standard',
  action_mode: 'freeform',
});

test('askReaderQaStream sends device UUID and device secret headers', async () => {
  installWindowShim();
  let observedHeaders: Headers | null = null;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = ((_url, init) => {
    observedHeaders = init?.headers instanceof Headers ? init.headers : new Headers(init?.headers);
    return Promise.resolve(
      new Response(
        [
          'event: meta',
          'data: {"sources":[],"used_rag":false,"degraded_note":null}',
          '',
          'event: done',
          'data: {"answer":"ok"}',
          '',
        ].join('\n'),
        { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
      ),
    );
  }) as typeof fetch;

  try {
    const result = await askReaderQaStream(createPayload());
    assert.equal(result.answer, 'ok');
  } finally {
    globalThis.fetch = originalFetch;
  }

  assert.equal(observedHeaders?.get('X-Device-UUID'), 'c3652aba-708e-5c0d-842e-4fa3f81aaea8');
  assert.equal(observedHeaders?.get('X-Device-Secret'), 'b'.repeat(32));
});

test('a stream ending before done is rejected instead of saving a partial answer', async () => {
  installWindowShim();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () => new Response(
    'event: meta\ndata: {"sources":[],"used_rag":false}\n\nevent: delta\ndata: {"content":"半截答案"}\n\n',
    { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
  )) as typeof fetch;
  try {
    await assert.rejects(askReaderQaStream(createPayload()), /回答未完成/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('offline question answering reports the online requirement without calling a native model', async () => {
  installWindowShim();
  const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { onLine: false } });
  try {
    await assert.rejects(askReaderQaLocalFirst(createPayload()), /需要联网/);
  } finally {
    if (originalNavigator) Object.defineProperty(globalThis, 'navigator', originalNavigator);
    else Reflect.deleteProperty(globalThis, 'navigator');
  }
});

test('Android WebView fetch failure explains the online requirement even when navigator reports online', async () => {
  installWindowShim();
  const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const originalFetch = globalThis.fetch;
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { onLine: true } });
  globalThis.fetch = (async () => { throw new TypeError('Failed to fetch'); }) as typeof fetch;
  try {
    await assert.rejects(askReaderQaLocalFirst(createPayload()), /问答需要联网，请检查网络后再试/);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalNavigator) Object.defineProperty(globalThis, 'navigator', originalNavigator);
    else Reflect.deleteProperty(globalThis, 'navigator');
  }
});

test('CRLF done event completes the answer before the HTTP connection closes', async () => {
  installWindowShim();
  const originalFetch = globalThis.fetch;
  let cancelled = false;
  globalThis.fetch = async () => new Response(new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('event: delta\r\ndata: {"content":"ok"}\r\n\r\nevent: done\r\ndata: {}\r\n\r\n'));
    },
    cancel() { cancelled = true; },
  }));
  try {
    const result = await askReaderQaStream(createPayload());
    assert.equal(result.answer, 'ok');
    assert.equal(cancelled, true);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('askReaderQaStream forwards BYOK headers and parses meta fields', async () => {
  installWindowShim();
  saveByokConfig({
    enabled: true,
    protocol: 'anthropic_messages',
    baseUrl: 'https://api.anthropic.com',
    apiKey: 'sk-ant-test-key-123456',
    model: 'claude-3-5-sonnet-latest',
  }, window.localStorage, 'c3652aba-708e-5c0d-842e-4fa3f81aaea8');
  let observedHeaders: Headers | null = null;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = ((_url, init) => {
    observedHeaders = init?.headers instanceof Headers ? init.headers : new Headers(init?.headers);
    return Promise.resolve(
      new Response(
        [
          'event: meta',
          'data: {"sources":[],"used_rag":false,"degraded_note":null,"byok_used":true,"llm_protocol":"anthropic_messages","free_quota_remaining":null}',
          '',
          'event: done',
          'data: {"answer":"ok"}',
          '',
        ].join('\n'),
        { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
      ),
    );
  }) as typeof fetch;

  try {
    const result = await askReaderQaStream(createPayload());
    assert.equal(result.byok_used, true);
    assert.equal(result.llm_protocol, 'anthropic_messages');
    assert.equal(result.free_quota_remaining, null);
  } finally {
    globalThis.fetch = originalFetch;
  }

  assert.equal(observedHeaders?.get('X-LLM-Protocol'), 'anthropic_messages');
  assert.equal(observedHeaders?.get('X-LLM-Base-Url'), 'https://api.anthropic.com');
  assert.equal(observedHeaders?.get('X-LLM-Model'), 'claude-3-5-sonnet-latest');
  assert.equal(observedHeaders?.get('X-LLM-Api-Key'), 'sk-ant-test-key-123456');
});

test('formatReaderQaErrorMessage formats byok_required (403) and free_quota_exceeded (429)', () => {
  assert.equal(
    formatReaderQaErrorMessage(403, { detail: { code: 'byok_required', message: '请先配置 BYOK' } }),
    '请先配置 BYOK',
  );
    assert.ok(formatReaderQaErrorMessage(403, { detail: { code: 'byok_required' } })?.includes('自定义模型'));
  assert.equal(
    formatReaderQaErrorMessage(429, { detail: { code: 'free_quota_exceeded', message: '额度已用完' } }),
    '额度已用完',
  );
  assert.ok(formatReaderQaErrorMessage(429, { detail: { code: 'free_quota_exceeded' } })?.includes('自定义模型'));
  assert.equal(formatReaderQaErrorMessage(429, { detail: {} }), '请求过于频繁，请稍后再试');
  assert.equal(formatReaderQaErrorMessage(403, { detail: { code: 'other' } }), null);
  assert.equal(formatReaderQaErrorMessage(500, { detail: { code: 'internal_error' } }), null);
});

test('SSE keepalive ping comments keep stream alive and parse meta/delta/done cleanly', async () => {
  installWindowShim();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () => {
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode(': ping\n\n'));
        controller.enqueue(encoder.encode('event: meta\ndata: {"sources":[],"used_rag":false}\n\n'));
        controller.enqueue(encoder.encode(': ping\n\n'));
        controller.enqueue(encoder.encode('event: delta\ndata: {"content":"回答"}\n\n'));
        controller.enqueue(encoder.encode('event: done\ndata: {"answer":"回答"}\n\n'));
        controller.close();
      },
    });
    return new Response(stream, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
  }) as typeof fetch;
  try {
    const deltas: string[] = [];
    const result = await askReaderQaStream(
      createPayload(),
      { onDelta: (c) => deltas.push(c) },
      { connectTimeoutMs: 500, idleTimeoutMs: 500 },
    );
    assert.equal(result.answer, '回答');
    assert.deepEqual(deltas, ['回答']);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('connect timeout and idle timeout report timeout errors instead of offline', async () => {
  installWindowShim();
  const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const originalFetch = globalThis.fetch;
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { onLine: true } });

  // Connect timeout
  globalThis.fetch = ((_url, init) => new Promise<Response>((_resolve, reject) => {
    init?.signal?.addEventListener('abort', () => {
      reject(new DOMException('The operation was aborted.', 'AbortError'));
    });
  })) as typeof fetch;
  try {
    await assert.rejects(
      askReaderQaStream(createPayload(), {}, { connectTimeoutMs: 25, idleTimeoutMs: 500 }),
      (err: unknown) => err instanceof Error && err.name === 'ReaderQaTimeoutError' && /连接超时/.test(err.message) && !/需要联网/.test(err.message),
    );
  } finally {
    globalThis.fetch = originalFetch;
  }

  // Idle timeout after response headers arrived
  globalThis.fetch = (async (_url, init) => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('event: meta\ndata: {"sources":[],"used_rag":false}\n\n'));
        init?.signal?.addEventListener('abort', () => {
          controller.error(new DOMException('The operation was aborted.', 'AbortError'));
        });
      },
    });
    return new Response(stream, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
  }) as typeof fetch;
  try {
    await assert.rejects(
      askReaderQaStream(createPayload(), {}, { connectTimeoutMs: 500, idleTimeoutMs: 25 }),
      (err: unknown) => err instanceof Error && err.name === 'ReaderQaTimeoutError' && /响应超时/.test(err.message) && !/需要联网/.test(err.message),
    );
  } finally {
    globalThis.fetch = originalFetch;
    if (originalNavigator) Object.defineProperty(globalThis, 'navigator', originalNavigator);
    else Reflect.deleteProperty(globalThis, 'navigator');
  }
});

test('non-network runtime TypeError is not misclassified as offline in askReaderQaLocalFirst', async () => {
  installWindowShim();
  const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const originalFetch = globalThis.fetch;
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { onLine: true } });
  globalThis.fetch = (async () => {
    throw new TypeError("Cannot read properties of undefined (reading 'foo')");
  }) as typeof fetch;
  try {
    await assert.rejects(
      askReaderQaLocalFirst(createPayload()),
      (err: unknown) => err instanceof TypeError && err.message.includes("reading 'foo'"),
    );
  } finally {
    globalThis.fetch = originalFetch;
    if (originalNavigator) Object.defineProperty(globalThis, 'navigator', originalNavigator);
    else Reflect.deleteProperty(globalThis, 'navigator');
  }
});

test('external abort preserves AbortError and is not classified as timeout or offline', async () => {
  installWindowShim();
  const originalFetch = globalThis.fetch;
  const controller = new AbortController();
  globalThis.fetch = (async (_url, init) => {
    init?.signal?.addEventListener('abort', () => undefined);
    await new Promise((resolve) => setTimeout(resolve, 5));
    return new Response(new ReadableStream<Uint8Array>({
      start(streamController) {
        controller.signal.addEventListener('abort', () => {
          streamController.error(new DOMException('The operation was aborted.', 'AbortError'));
        });
      },
    }), { status: 200 });
  }) as typeof fetch;

  try {
    const pending = askReaderQaLocalFirst(
      createPayload(),
      {},
      { connectTimeoutMs: 500, idleTimeoutMs: 500, totalTimeoutMs: 5_000, signal: controller.signal },
    );
    setTimeout(() => controller.abort(), 20);
    await assert.rejects(
      pending,
      (error: unknown) => error instanceof Error && error.name === 'AbortError' &&
        !/联网|超时/.test(error.message),
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('continuous keepalives cannot extend the total Reader QA deadline', async () => {
  installWindowShim();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (_url, init) => new Response(new ReadableStream<Uint8Array>({
    start(controller) {
      const timer = setInterval(() => controller.enqueue(new TextEncoder().encode(': ping\n\n')), 5);
      init?.signal?.addEventListener('abort', () => {
        clearInterval(timer);
        controller.error(new DOMException('The operation was aborted.', 'AbortError'));
      });
    },
  }), { status: 200 })) as typeof fetch;

  try {
    await assert.rejects(
      askReaderQaStream(
        createPayload(),
        {},
        { connectTimeoutMs: 100, idleTimeoutMs: 100, totalTimeoutMs: 35 },
      ),
      (error: unknown) => error instanceof Error &&
        error.name === 'ReaderQaTimeoutError' && /等待超时/.test(error.message),
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('403/429 error JSON body is bounded by the idle timeout', async () => {
  installWindowShim();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () => {
    const response = new Response(null, { status: 429, statusText: 'Too Many Requests' });
    response.json = (() => new Promise<unknown>(() => undefined)) as typeof response.json;
    return response;
  }) as typeof fetch;

  try {
    await assert.rejects(
      askReaderQaStream(createPayload(), {}, { idleTimeoutMs: 25, totalTimeoutMs: 1_000 }),
      (error: unknown) => error instanceof Error &&
        error.name === 'ReaderQaTimeoutError' && /响应超时/.test(error.message),
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('trailing delta after done in the same SSE chunk is ignored', async () => {
  installWindowShim();
  const originalFetch = globalThis.fetch;
  const payload =
    'event: delta\ndata: {"content":"ok"}\n\n' +
    'event: done\ndata: {"answer":"ok"}\n\n' +
    'event: delta\ndata: {"content":"extra"}\n\n';
  globalThis.fetch = (async () => new Response(payload, { status: 200 })) as typeof fetch;
  try {
    const deltas: string[] = [];
    const result = await askReaderQaStream(createPayload(), { onDelta: (d) => deltas.push(d) });
    assert.equal(result.answer, 'ok');
    assert.deepEqual(deltas, ['ok']);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
