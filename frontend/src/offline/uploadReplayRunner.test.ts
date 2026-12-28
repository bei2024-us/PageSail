import assert from 'node:assert/strict';
import test from 'node:test';
import { setOutboundPolicyState } from '../lib/outboundPolicy';
import {
  __resetUploadReplayRunnerForTests,
  canAttemptAutoNetwork,
  clearAutoNetworkBackoff,
  emitReplaySummary,
  enterAutoNetworkBackoff,
  explainDocumentsError,
  explainLinkImportError,
  explainUploadError,
  formatReadyTaskMessage,
  inAutoNetworkBackoff,
  runUploadQueueReplay,
  subscribeReplaySummary,
} from './uploadReplayRunner';

test.beforeEach(() => {
  __resetUploadReplayRunnerForTests();
  setOutboundPolicyState({ activeView: 'home', openMode: 'library', readingMode: 'sky' });
});

test('backoff blocks automatic network attempts until cleared', () => {
  assert.equal(inAutoNetworkBackoff(), false);
  enterAutoNetworkBackoff(10_000);
  assert.equal(inAutoNetworkBackoff(), true);
  assert.equal(canAttemptAutoNetwork(), false);
  clearAutoNetworkBackoff();
  assert.equal(inAutoNetworkBackoff(), false);
});

test('runUploadQueueReplay exits early when passive cloud is blocked', async () => {
  setOutboundPolicyState({ activeView: 'reader', openMode: 'library', readingMode: 'immersive' });
  let fetched = 0;
  const result = await runUploadQueueReplay({
    force: false,
    fetchDocuments: async () => {
      fetched += 1;
    },
    refreshPendingUploadCount: () => {},
  });
  assert.equal(result, null);
  assert.equal(fetched, 0);
});

test('emitReplaySummary notifies subscribed listeners', () => {
  const seen: number[] = [];
  const unsubscribe = subscribeReplaySummary((summary) => seen.push(summary.successCount));
  emitReplaySummary({
    updatedAt: '2026-12-28T00:00:00.000Z',
    successCount: 2,
    failedCount: 1,
    processingCount: 0,
    items: [],
  });
  unsubscribe();
  emitReplaySummary({
    updatedAt: '2026-12-28T00:01:00.000Z',
    successCount: 5,
    failedCount: 0,
    processingCount: 0,
    items: [],
  });
  assert.deepEqual(seen, [2]);
});

test('error classifiers and ready task messages preserve expected wording', () => {
  assert.match(explainUploadError('HTTP 413 payload too large'), /体积过大/);
  assert.match(explainLinkImportError('HTTP 400 bad url'), /网址格式不支持/);
  assert.match(explainDocumentsError('503 service unavailable'), /服务器暂时异常/);
  assert.match(
    formatReadyTaskMessage({
      task_id: 't1',
      device_uuid: 'dev-1',
      doc_id: 'd1',
      source_file_name: 'demo.pdf',
      provider: 'local',
      status: 'ready',
      rag_status: 'ready',
      vector_chunk_count: 7,
      created_at: '',
      updated_at: '',
    }),
    /7 个片段/,
  );
});
