import assert from 'node:assert/strict';
import test from 'node:test';

import {
  __listAudioBlobKeysForTests,
  cacheAudioFile,
  clearAllCachedAudio,
  getCachedAudioRecord,
  isAudioCached,
  removeCachedAudio,
  resolvePreferredAudioSource,
} from './audioCache';

class MemoryStorage {
  private readonly values = new Map<string, string>();

  getItem(key: string): string | null {
    return this.values.get(key) ?? null;
  }

  setItem(key: string, value: string): void {
    this.values.set(key, value);
  }

  removeItem(key: string): void {
    this.values.delete(key);
  }
}

const installStorage = (): MemoryStorage => {
  const storage = new MemoryStorage();
  storage.setItem('readverse_device_uuid', 'c3652aba-708e-5c0d-842e-4fa3f81aaea8');
  storage.setItem('readverse_device_secret', 'a'.repeat(32));
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: { localStorage: storage },
  });
  return storage;
};

const setNavigatorOnlineForTest = (online: boolean): PropertyDescriptor | undefined => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { onLine: online },
  });
  return original;
};

const restoreNavigatorForTest = (original: PropertyDescriptor | undefined): void => {
  if (original) {
    Object.defineProperty(globalThis, 'navigator', original);
    return;
  }
  delete (globalThis as { navigator?: Navigator }).navigator;
};

test('cacheAudioFile sends device UUID and secret to audio proxy', async () => {
  installStorage();
  let observedHeaders: Headers | null = null;
  let observedUrl = '';
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    observedUrl = String(input);
    observedHeaders = new Headers(init?.headers);
    return new Response(new Blob(['audio-bytes'], { type: 'audio/wav' }), {
      status: 200,
      headers: { 'content-type': 'audio/wav' },
    });
  };

  try {
    const record = await cacheAudioFile({
      kind: 'document',
      ownerId: 'doc-1',
      remoteUrl: 'https://readverse.example.com/podcasts/doc-1.wav',
      title: '测试播客',
      podcastId: 'podcast-1',
    });

    assert.equal(observedUrl, '/api/v1/documents/audio-proxy?url=https%3A%2F%2Freadverse.example.com%2Fpodcasts%2Fdoc-1.wav');
    assert.equal(observedHeaders?.get('X-Device-UUID'), 'c3652aba-708e-5c0d-842e-4fa3f81aaea8');
    assert.equal(observedHeaders?.get('X-Device-Secret'), 'a'.repeat(32));
    assert.equal(record.byteSize, 11);
    assert.equal((await getCachedAudioRecord('document', 'doc-1'))?.podcastId, 'podcast-1');
  } finally {
    globalThis.fetch = originalFetch;
    await removeCachedAudio('document', 'doc-1');
  }
});

test('evicting the oldest of 101 audio files removes its blob and clear removes all blobs', async () => {
  installStorage();
  await clearAllCachedAudio();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(new Blob(['audio'], { type: 'audio/wav' }), { status: 200 });
  try {
    for (let index = 0; index < 101; index += 1) {
      await cacheAudioFile({
        kind: 'document',
        ownerId: `doc-${index}`,
        remoteUrl: `https://example.com/${index}.wav`,
        title: `audio-${index}`,
      });
    }
    assert.equal(await getCachedAudioRecord('document', 'doc-0'), null);
    assert.equal((await __listAudioBlobKeysForTests()).length, 100);
    await clearAllCachedAudio();
    assert.equal((await __listAudioBlobKeysForTests()).length, 0);
  } finally {
    globalThis.fetch = originalFetch;
    await clearAllCachedAudio();
  }
});

test('resolvePreferredAudioSource uses cached blob first and still tries remote when navigator reports offline', async () => {
  installStorage();
  const originalNavigator = setNavigatorOnlineForTest(true);
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () =>
    new Response(new Blob(['audio-bytes'], { type: 'audio/wav' }), {
      status: 200,
      headers: { 'content-type': 'audio/wav' },
    });

  try {
    await cacheAudioFile({
      kind: 'document',
      ownerId: 'doc-offline',
      remoteUrl: 'https://readverse.example.com/podcasts/doc-offline.wav',
      title: '离线播客',
    });

    restoreNavigatorForTest(originalNavigator);
    const offlineNavigator = setNavigatorOnlineForTest(false);
    const localSource = await resolvePreferredAudioSource(
      'document',
      'doc-offline',
      'https://readverse.example.com/podcasts/doc-offline.wav',
    );
    assert.equal(localSource.source, 'local');
    assert.match(localSource.playbackUrl, /^blob:/);

    await removeCachedAudio('document', 'doc-offline');
    const remoteSource = await resolvePreferredAudioSource(
      'document',
      'doc-offline',
      'https://readverse.example.com/podcasts/doc-offline.wav',
    );
    assert.equal(remoteSource.source, 'remote');
    assert.equal(remoteSource.playbackUrl, 'https://readverse.example.com/podcasts/doc-offline.wav');
    restoreNavigatorForTest(offlineNavigator);
  } finally {
    globalThis.fetch = originalFetch;
    await removeCachedAudio('document', 'doc-offline');
    restoreNavigatorForTest(originalNavigator);
  }
});

test('cacheAudioFile aborts a stalled download after timeout', async () => {
  installStorage();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = ((_url, init) => new Promise<Response>((_resolve, reject) => {
    init?.signal?.addEventListener('abort', () => reject(new DOMException('timeout', 'AbortError')));
  })) as typeof fetch;
  try {
    await assert.rejects(
      cacheAudioFile({
        kind: 'document',
        ownerId: 'audio-timeout',
        remoteUrl: 'https://example.com/timeout.wav',
        title: 'timeout',
        timeoutMs: 15,
      }),
      (error: unknown) => error instanceof Error && error.name === 'AbortError',
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('cacheAudioFile follows an external cancellation signal', async () => {
  installStorage();
  const originalFetch = globalThis.fetch;
  const controller = new AbortController();
  globalThis.fetch = ((_url, init) => new Promise<Response>((_resolve, reject) => {
    init?.signal?.addEventListener('abort', () => reject(new DOMException('cancelled', 'AbortError')));
  })) as typeof fetch;
  try {
    const pending = cacheAudioFile({
      kind: 'document',
      ownerId: 'audio-abort',
      remoteUrl: 'https://example.com/abort.wav',
      title: 'abort',
      signal: controller.signal,
      timeoutMs: 1_000,
    });
    controller.abort();
    await assert.rejects(pending, (error: unknown) => error instanceof Error && error.name === 'AbortError');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

import { getOrCreateDeviceUUID } from '../utils/device';

test('audio metadata without its blob does not count as cached', async () => {
  const storage = installStorage();
  const deviceUuid = getOrCreateDeviceUUID();
  storage.setItem(`readverse.offline.audio-cache.v1:${deviceUuid}`, JSON.stringify([{
    kind: 'document', ownerId: 'orphan', blobKey: `${deviceUuid}:missing`, remoteUrl: '/audio', title: 'audio',
    mimeType: 'audio/mp3', byteSize: 100, cachedAt: new Date().toISOString(),
  }]));
  assert.ok(await getCachedAudioRecord('document', 'orphan'));
  assert.equal(await isAudioCached('document', 'orphan'), false);
  // Switching device UUID isolates cached audio metadata.
  storage.setItem('readverse_device_uuid', '22222222-2222-4222-8222-222222222222');
  assert.equal(await getCachedAudioRecord('document', 'orphan'), null);
});
