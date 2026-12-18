import assert from 'node:assert/strict';
import test from 'node:test';

import {
  DEFAULT_TTS_PREFERENCES,
  TTS_PREFERENCES_STORAGE_KEY,
  loadTtsPreferences,
  normalizeTtsPreferences,
  saveTtsPreferences,
} from './ttsPreferences';

type StorageLike = {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
};

const installMemoryStorage = (): Map<string, string> => {
  const store = new Map<string, string>();
  const storage: StorageLike = {
    getItem: (key) => (store.has(key) ? store.get(key)! : null),
    setItem: (key, value) => {
      store.set(key, value);
    },
  };
  (globalThis as { window?: unknown }).window = { localStorage: storage };
  return store;
};

const uninstallMemoryStorage = () => {
  delete (globalThis as { window?: unknown }).window;
};

test('normalizeTtsPreferences 对非法输入回退默认值', () => {
  assert.deepEqual(normalizeTtsPreferences(null), DEFAULT_TTS_PREFERENCES);
  assert.deepEqual(normalizeTtsPreferences('junk'), DEFAULT_TTS_PREFERENCES);
  assert.deepEqual(
    normalizeTtsPreferences({
      speechRate: 'very-slow',
      voice: 'unknown',
    }),
    DEFAULT_TTS_PREFERENCES,
  );
});

test('save/load 在 localStorage 中往返保留 TTS 偏好', () => {
  const store = installMemoryStorage();
  try {
    saveTtsPreferences({
      hostA: 'Cherry',
      hostB: 'Neil',
      playbackRate: 1.25,
      speechRate: 'slow',
      voice: 'Ethan',
    });
    assert.ok(store.has(TTS_PREFERENCES_STORAGE_KEY));
    assert.deepEqual(loadTtsPreferences(), {
      hostA: 'Cherry',
      hostB: 'Neil',
      playbackRate: 1.25,
      speechRate: 'slow',
      voice: 'Ethan',
    });
  } finally {
    uninstallMemoryStorage();
  }
});

test('load 对损坏 JSON 回退默认值', () => {
  const store = installMemoryStorage();
  try {
    store.set(TTS_PREFERENCES_STORAGE_KEY, '{broken json');
    assert.deepEqual(loadTtsPreferences(), DEFAULT_TTS_PREFERENCES);
  } finally {
    uninstallMemoryStorage();
  }
});

test('无 window 环境下 load 返回默认值且 save 不抛错', () => {
  assert.deepEqual(loadTtsPreferences(), DEFAULT_TTS_PREFERENCES);
  assert.doesNotThrow(() => saveTtsPreferences(DEFAULT_TTS_PREFERENCES));
});
