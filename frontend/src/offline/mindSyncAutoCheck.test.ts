import assert from 'node:assert/strict';
import test from 'node:test';

import {
  MIND_SYNC_AUTO_CHECK_INTERVAL_MS,
  finishMindSyncAutoCheck,
  reserveMindSyncAutoCheck,
  shouldRunMindSyncAutoCheck,
} from './mindSyncAutoCheck';

const createLocalStorageMock = () => {
  const store = new Map<string, string>();
  return {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, value);
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
    clear: () => {
      store.clear();
    },
  };
};

test.beforeEach(() => {
  const localStorage = createLocalStorageMock();
  localStorage.setItem('readverse_device_uuid', '00000000-0000-4000-8000-000000000000');
  (globalThis as { window?: unknown }).window = { localStorage };
});

test.afterEach(() => {
  finishMindSyncAutoCheck(false);
  delete (globalThis as { window?: unknown }).window;
});

test('first entry allows mind sync auto check', () => {
  assert.equal(shouldRunMindSyncAutoCheck(1_000), true);
  assert.equal(reserveMindSyncAutoCheck(1_000), true);
});

test('repeat entry within six hours is throttled', () => {
  assert.equal(reserveMindSyncAutoCheck(1_000), true);
  finishMindSyncAutoCheck(true, 1_000);

  assert.equal(reserveMindSyncAutoCheck(1_000 + MIND_SYNC_AUTO_CHECK_INTERVAL_MS - 1), false);
});

test('entry after six hours allows another check', () => {
  assert.equal(reserveMindSyncAutoCheck(1_000), true);
  finishMindSyncAutoCheck(true, 1_000);

  assert.equal(reserveMindSyncAutoCheck(1_000 + MIND_SYNC_AUTO_CHECK_INTERVAL_MS), true);
});

test('failed auto check releases the lease and permits an immediate retry', () => {
  assert.equal(reserveMindSyncAutoCheck(1_000), true);
  finishMindSyncAutoCheck(false, 1_000);
  assert.equal(reserveMindSyncAutoCheck(1_001), true);
});

test('localStorage errors do not block the page', () => {
  (globalThis as { window?: unknown }).window = {
    localStorage: {
      getItem: () => {
        throw new Error('storage unavailable');
      },
      setItem: () => {
        throw new Error('storage unavailable');
      },
      removeItem: () => undefined,
      clear: () => undefined,
    },
  };

  assert.doesNotThrow(() => reserveMindSyncAutoCheck(1_000));
});
