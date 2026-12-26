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

const transcript = [
  { id: 'first', speaker: 'A', text: '第一句。', startTime: 0, endTime: 1 },
  { id: 'second', speaker: 'B', text: '第二句。', startTime: 1, endTime: 2 },
];

test('syncTime skips sub-50ms updates unless the active transcript changes', (t) => {
  const { setAudioData, syncTime, clearAudio } = useAppStore.getState();
  setAudioData('audio', transcript);
  syncTime(0.96);
  const before = useAppStore.getState();
  const listener = t.mock.fn();
  const unsubscribe = useAppStore.subscribe(listener);
  t.after(() => { unsubscribe(); clearAudio(); });
  syncTime(0.99);
  assert.equal(useAppStore.getState(), before);
  assert.equal(listener.mock.callCount(), 0);
  syncTime(1);
  assert.equal(useAppStore.getState().activeTranscriptId, 'second');
  assert.equal(listener.mock.callCount(), 1);
});

test('advancing audio preserves the theme and documents selection', (t) => {
  const { syncTime, clearAudio, documents } = useAppStore.getState();
  const listener = t.mock.fn();
  const unsubscribe = useAppStore.subscribe((next, previous) => {
    if (next.theme !== previous.theme || next.documents !== previous.documents) listener();
  });
  t.after(() => { unsubscribe(); clearAudio(); useAppStore.setState({ documents }); });
  syncTime(0.25);
  assert.equal(useAppStore.getState().currentTime, 0.25);
  assert.equal(listener.mock.callCount(), 0);
  useAppStore.setState({ documents: [...documents] });
  assert.equal(listener.mock.callCount(), 1);
});

test('audio slice aligns playback and clears the pending wormhole with the track', () => {
  const { setAudioData, setDuration, togglePlay, setPendingWormholeTarget, clearAudio } = useAppStore.getState();
  setAudioData('audio', transcript, { audioKind: 'document', documentId: 'doc' });
  setDuration(20);
  assert.equal(useAppStore.getState().transcript[1].endTime, 20);
  assert.equal(useAppStore.getState().activeTranscriptId, 'first');
  togglePlay();
  assert.equal(useAppStore.getState().isPlaying, true);
  setPendingWormholeTarget({ docId: 'doc', paragraphIndex: 2, triggeredAt: 1 });
  clearAudio();
  const state = useAppStore.getState();
  assert.equal(state.pendingWormholeTarget, null);
  assert.equal(state.audioUrl, null);
  assert.equal(state.currentAudioDocumentId, null);
  assert.equal(state.isPlaying, false);
  assert.equal(state.duration, 0);
  assert.equal(state.activeTranscriptId, null);
  assert.deepEqual(state.transcript, []);
});
