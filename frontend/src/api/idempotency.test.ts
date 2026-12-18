import assert from 'node:assert/strict';
import test from 'node:test';
import { clearTaskIdempotencyKey, idempotencyKeyForTask, withPersistentIdempotency } from './idempotency';

test('a lost response reuses the same import key; acknowledged retry gets a fresh key', async () => {
  const values = new Map<string, string>();
  const previous = globalThis.localStorage;
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => { values.set(key, value); },
      removeItem: (key: string) => { values.delete(key); },
    },
  });
  try {
    let firstKey = '';
    await assert.rejects(
      withPersistentIdempotency('text', 'same draft', async (key) => {
        firstKey = key;
        throw new Error('response lost');
      }),
    );
    const queueKey = idempotencyKeyForTask('task_123', 'text', 'same draft');
    assert.equal(queueKey, firstKey);
    const retriedKey = await withPersistentIdempotency('text', 'same draft', async (key) => key, queueKey);
    assert.equal(retriedKey, firstKey);
    assert.equal(idempotencyKeyForTask('task_123', 'text', 'same draft'), firstKey);
    clearTaskIdempotencyKey('task_123');
    const newKey = await withPersistentIdempotency('text', 'same draft', async (key) => key);
    assert.notEqual(newKey, firstKey);
  } finally {
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: previous });
  }
});
