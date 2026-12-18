import assert from 'node:assert/strict';
import test from 'node:test';
import {
  clearPendingVectorSyncForDocs,
  pendingVectorSyncDocIds,
  queuePendingVectorSync,
  recordVectorSyncAttempt,
} from './pendingVectorSync';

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
