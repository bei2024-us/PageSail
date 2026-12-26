import assert from 'node:assert/strict';
import test from 'node:test';
import {
  clearPendingVectorSyncForDocs,
  pendingVectorSyncDocIds,
  queuePendingVectorSync,
  recordVectorSyncAttempt,
  recordVectorSyncTransportError,
} from './pendingVectorSync';

test('legacy attempts migrate, transport retries back off and exhaust at six', (t) => {
  let raw = JSON.stringify({ old: 4, done: 6 });
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: () => raw, setItem: (_: string, value: string) => { raw = value; },
  } });
  t.after(() => {
    clearPendingVectorSyncForDocs(['old', 'done', 'fresh']);
    if (original) Object.defineProperty(globalThis, 'localStorage', original);
    else Reflect.deleteProperty(globalThis, 'localStorage');
  });
  assert.deepEqual(pendingVectorSyncDocIds(0), ['old']);
  queuePendingVectorSync(['fresh']);
  recordVectorSyncTransportError(['old', 'fresh'], 0);
  assert.deepEqual(pendingVectorSyncDocIds(14999), []);
  assert.deepEqual(pendingVectorSyncDocIds(15000), ['fresh']);
  recordVectorSyncTransportError(['fresh'], 15000);
  assert.deepEqual(pendingVectorSyncDocIds(44999), []);
  assert.deepEqual(pendingVectorSyncDocIds(45000), ['fresh']);
  assert.deepEqual(pendingVectorSyncDocIds(240000), ['old', 'fresh']);
  assert.deepEqual(recordVectorSyncTransportError(['old'], 240000), ['old']);
  assert.deepEqual(pendingVectorSyncDocIds(Infinity), ['fresh']);
  assert.equal(JSON.parse(raw).old.attempts, 6);
});

test('pending batches are capped at 100 and drain after completion', () => {
  const ids = Array.from({ length: 101 }, (_, index) => `doc-${index}`);
  queuePendingVectorSync(ids);
  assert.deepEqual(pendingVectorSyncDocIds(), ids.slice(0, 100));
  clearPendingVectorSyncForDocs(pendingVectorSyncDocIds());
  assert.deepEqual(pendingVectorSyncDocIds(), ['doc-100']);
  clearPendingVectorSyncForDocs(ids);
});

test('index sync stays pending until chunks arrive and stops after bounded attempts', () => {
  clearPendingVectorSyncForDocs(['doc-pending', 'doc-ready']);
  queuePendingVectorSync(['doc-pending', 'doc-ready']);
  recordVectorSyncAttempt(['doc-pending', 'doc-ready'], ['doc-ready']);
  assert.deepEqual(pendingVectorSyncDocIds(), ['doc-pending']);
  for (let i = 0; i < 5; i += 1) {
    recordVectorSyncAttempt(['doc-pending'], []);
  }
  assert.equal(pendingVectorSyncDocIds().includes('doc-pending'), false);
  clearPendingVectorSyncForDocs(['doc-pending']);
});
