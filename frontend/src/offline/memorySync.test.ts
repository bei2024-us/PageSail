import assert from 'node:assert/strict';
import test from 'node:test';

import type { LearningMemoryCreatePayload, LearningMemoryItem } from '../api/memories';
import type { ReaderAnnotation } from './readerAnnotations';
import {
  __resetTerminologyStoreForTests,
  deleteConfirmedTerm,
  listConfirmedTerms,
  listTerminologyTombstones,
  revokeConfirmedTerm,
  setConfirmedTermSyncMeta,
  upsertConfirmedTerm,
} from './terminologyStore';
import {
  isSyncableAnnotation,
  mapAnnotationToMemoryPayload,
  mapTermToMemoryPayload,
  pullConfirmedTermsFromServer,
  syncConfirmedTermToServer,
  syncPendingMemoriesToServer,
} from './memorySync';

const DEVICE_UUID = '11111111-1111-4111-8111-111111111111';
const DOC_UUID = '22222222-2222-4222-8222-222222222222';
const TEMP_DOC_ID = 'temp-view-doc-123';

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
  (globalThis as { window?: unknown }).window = { localStorage: createLocalStorageMock() };
  __resetTerminologyStoreForTests(DEVICE_UUID);
});

test.afterEach(() => {
  __resetTerminologyStoreForTests(DEVICE_UUID);
});

test('isSyncableAnnotation 放行独立摘录与已归档文档，拦截临时未保存文档', () => {
  const archived = new Set([DOC_UUID]);

  const standalone: ReaderAnnotation = {
    id: 'a-standalone',
    docId: '',
    paragraphId: null,
    paragraphIndex: 0,
    paragraphPreview: '',
    kind: 'qa_excerpt',
    sourceUnarchived: true,
    sourceProvenance: { fileName: 'temp.pdf', pageIndex: 2 },
    selectedText: '',
    note: '只留这条结论',
    question: '关键结论',
    createdAt: '2026-12-24T00:00:00Z',
  };
  const archivedAnn: ReaderAnnotation = {
    ...standalone,
    id: 'a-archived',
    docId: DOC_UUID,
    sourceUnarchived: false,
  };
  const tempViewAnn: ReaderAnnotation = {
    ...standalone,
    id: 'a-temp',
    docId: TEMP_DOC_ID,
    sourceUnarchived: false,
  };

  assert.equal(isSyncableAnnotation(standalone, archived), true);
  assert.equal(isSyncableAnnotation(archivedAnn, archived), true);
  assert.equal(isSyncableAnnotation(tempViewAnn, archived), false);
});

test('mapTermToMemoryPayload 使用 client_local_id 并在撤销时强制关闭 allow_rag_index', () => {
  const entry = upsertConfirmedTerm(
    { left: 'PEFT', right: '参数高效微调', domain: 'ML', sourceDocId: DOC_UUID, sourceAnchor: 'rvp-1' },
    DEVICE_UUID,
  );
  assert.ok(entry);

  const confirmedPayload = mapTermToMemoryPayload(entry, {
    allowRagIndex: true,
    archivedDocIds: new Set([DOC_UUID]),
  });
  assert.equal(confirmedPayload.client_local_id, `term:${entry.id}`);
  assert.equal(confirmedPayload.allow_rag_index, true);
  assert.equal(confirmedPayload.source_doc_id, DOC_UUID);
  assert.equal(confirmedPayload.source_unarchived, false);

  const revoked = revokeConfirmedTerm(entry.id, DEVICE_UUID);
  assert.ok(revoked);
  const revokedPayload = mapTermToMemoryPayload(revoked, {
    allowRagIndex: true,
    archivedDocIds: new Set([DOC_UUID]),
  });
  assert.equal(revokedPayload.status, 'revoked');
  assert.equal(revokedPayload.allow_rag_index, false);
});

test('mapAnnotationToMemoryPayload 保留独立摘录 provenance 且默认不自动开 RAG', () => {
  const standalone: ReaderAnnotation = {
    id: 'ann-99',
    docId: '',
    paragraphId: null,
    paragraphIndex: 0,
    paragraphPreview: '',
    kind: 'qa_excerpt',
    sourceUnarchived: true,
    sourceProvenance: { fileName: 'paper.pdf', pageIndex: 3, section: 'Method' },
    selectedText: '原文摘录',
    note: '笔记内容',
    question: '问题',
    createdAt: '2026-12-24T00:00:00Z',
  };
  const payload = mapAnnotationToMemoryPayload(standalone);
  assert.equal(payload.client_local_id, 'ann:ann-99');
  assert.equal(payload.source_doc_id, null);
  assert.equal(payload.source_unarchived, true);
  assert.equal(payload.allow_rag_index, false);
  assert.deepEqual(payload.source_provenance, { fileName: 'paper.pdf', pageIndex: 3, section: 'Method' });
});

test('syncPendingMemoriesToServer 优雅容错且跳过未归档临时文档', async () => {
  const entry = upsertConfirmedTerm({ left: 'LoRA', right: '低秩适配' }, DEVICE_UUID)!;
  const sent: LearningMemoryCreatePayload[] = [];
  const tempAnn: ReaderAnnotation = {
    id: 'ann-temp',
    docId: TEMP_DOC_ID,
    paragraphId: null,
    paragraphIndex: 0,
    paragraphPreview: '',
    kind: 'note',
    selectedText: '',
    note: '临时想法',
    question: '',
    createdAt: '2026-12-24T00:00:00Z',
  };

  const okRes = await syncPendingMemoriesToServer({
    terms: [entry],
    annotations: [tempAnn],
    archivedDocIds: new Set([DOC_UUID]),
    deviceUuid: DEVICE_UUID,
    deps: {
      createMemoryFn: async (payload) => {
        sent.push(payload);
        return {
          id: 'mem-1',
          device_uuid: DEVICE_UUID,
          memory_type: payload.memory_type,
          source_origin: payload.source_origin ?? 'user_note',
          source_unarchived: Boolean(payload.source_unarchived),
          source_provenance: payload.source_provenance ?? {},
          content: payload.content ?? '',
          status: payload.status ?? 'confirmed',
          allow_rag_index: Boolean(payload.allow_rag_index),
        };
      },
    },
  });
  assert.equal(okRes.attempted, 1);
  assert.equal(okRes.synced, 1);
  assert.equal(okRes.skipped, 1);
  assert.equal(sent.length, 1);

  const failRes = await syncPendingMemoriesToServer({
    terms: [entry],
    archivedDocIds: new Set(),
    deviceUuid: DEVICE_UUID,
    deps: {
      createMemoryFn: async () => {
        throw new Error('offline');
      },
    },
  });
  assert.equal(failRes.failed, 1);
  assert.equal(listConfirmedTerms({ status: 'confirmed', deviceUuid: DEVICE_UUID }).length, 1);
});

test('pullConfirmedTermsFromServer 合并远端词条并同步远端撤销状态', async () => {
  const local = upsertConfirmedTerm({ left: 'RAG', right: '检索增强生成' }, DEVICE_UUID)!;
  const remoteItems: LearningMemoryItem[] = [
    {
      id: 'm-1',
      device_uuid: DEVICE_UUID,
      memory_type: 'confirmed_term',
      source_origin: 'user_note',
      source_unarchived: true,
      source_provenance: {},
      content: '',
      term_left: 'RAG',
      term_right: '检索增强生成',
      status: 'revoked',
      allow_rag_index: false,
      client_local_id: `term:${local.id}`,
      updated_at: '2099-01-01T00:00:00Z',
    },
    {
      id: 'm-2',
      device_uuid: DEVICE_UUID,
      memory_type: 'confirmed_term',
      source_origin: 'user_note',
      source_unarchived: true,
      source_provenance: {},
      content: '',
      term_left: 'KV Cache',
      term_right: '键值缓存',
      domain: 'LLM',
      status: 'confirmed',
      allow_rag_index: false,
      client_local_id: 'term:remote-only',
      updated_at: '2026-12-24T01:00:00Z',
    },
  ];

  const res = await pullConfirmedTermsFromServer({
    deviceUuid: DEVICE_UUID,
    deps: {
      listMemoriesFn: async () => remoteItems,
    },
  });
  assert.equal(res.pulled, 2);
  assert.equal(res.merged, 2);

  const all = listConfirmedTerms({ status: 'all', deviceUuid: DEVICE_UUID });
  assert.equal(all.find((t) => t.id === local.id)?.status, 'revoked');
  assert.ok(all.some((t) => t.left === 'KV Cache' && t.right === '键值缓存' && t.status === 'confirmed'));
});

test('409 冲突或未同步本地编辑时，pull 不覆盖本地术语文本', async () => {
  const local = upsertConfirmedTerm({ left: 'local-term', right: '本地译法' }, DEVICE_UUID)!;
  const conflict = await syncConfirmedTermToServer(local, {
    deviceUuid: DEVICE_UUID,
    deps: {
      createMemoryFn: async () => {
        throw new Error('409 conflict');
      },
    },
  });
  assert.equal(conflict.conflict, true);
  assert.equal(listConfirmedTerms({ status: 'all', deviceUuid: DEVICE_UUID })[0]?.hasConflict, true);

  const result = await pullConfirmedTermsFromServer({
    deviceUuid: DEVICE_UUID,
    deps: {
      listMemoriesFn: async () => [{
        id: 'remote-conflict',
        device_uuid: DEVICE_UUID,
        memory_type: 'confirmed_term',
        source_origin: 'user_note',
        source_unarchived: true,
        source_provenance: {},
        content: '',
        term_left: 'remote-term',
        term_right: '远端译法',
        status: 'confirmed',
        allow_rag_index: false,
        client_local_id: `term:${local.id}`,
        updated_at: '2099-01-01T00:00:00Z',
      }],
    },
  });

  assert.equal(result.skippedConflicts, 1);
  const preserved = listConfirmedTerms({ status: 'all', deviceUuid: DEVICE_UUID })[0];
  assert.equal(preserved?.left, 'local-term');
  assert.equal(preserved?.right, '本地译法');
});

test('P1-07/08/09 & P2-10: 批量同步保留 allowRagIndex、离线删除墓碑防复活、忽略远端 draft、数值时间比较', async () => {
  const ragTerm = upsertConfirmedTerm(
    { left: 'MoE', right: '混合专家', allowRagIndex: true },
    DEVICE_UUID,
  )!;
  setConfirmedTermSyncMeta(
    ragTerm.id,
    { remoteId: 'rem-moe', remoteUpdatedAt: '2026-12-24T00:00:00.000Z', allowRagIndex: true },
    DEVICE_UUID,
  );

  // 1) mapTermToMemoryPayload without explicit override must preserve allowRagIndex & send expected_updated_at
  const preservedPayload = mapTermToMemoryPayload(
    listConfirmedTerms({ status: 'all', deviceUuid: DEVICE_UUID }).find((t) => t.id === ragTerm.id)!,
  );
  assert.equal(preservedPayload.allow_rag_index, true);
  assert.equal(preservedPayload.expected_updated_at, '2026-12-24T00:00:00.000Z');

  // 2) Delete term offline -> tombstone prevents resurrection on pull & flushes on sync
  const deleted = upsertConfirmedTerm({ left: 'GQA', right: '分组查询注意力' }, DEVICE_UUID)!;
  setConfirmedTermSyncMeta(
    deleted.id,
    { remoteId: 'rem-gqa', remoteUpdatedAt: '2026-12-24T00:00:00Z' },
    DEVICE_UUID,
  );
  assert.equal(deleteConfirmedTerm(deleted.id, DEVICE_UUID), true);
  assert.equal(listTerminologyTombstones(DEVICE_UUID).length, 1);

  const remoteItems: LearningMemoryItem[] = [
    {
      id: 'rem-gqa',
      device_uuid: DEVICE_UUID,
      memory_type: 'confirmed_term',
      source_origin: 'user_note',
      source_unarchived: true,
      source_provenance: {},
      content: '',
      term_left: 'GQA',
      term_right: '分组查询注意力',
      status: 'confirmed',
      allow_rag_index: true,
      client_local_id: `term:${deleted.id}`,
      updated_at: '2026-12-25T00:00:00Z',
    },
    {
      id: 'rem-draft',
      device_uuid: DEVICE_UUID,
      memory_type: 'confirmed_term',
      source_origin: 'user_note',
      source_unarchived: true,
      source_provenance: {},
      content: '',
      term_left: 'DRAFT_T',
      term_right: '草稿词条',
      status: 'draft',
      allow_rag_index: false,
      client_local_id: 'term:draft-1',
      updated_at: '2026-12-25T00:00:00Z',
    },
    {
      id: 'rem-moe',
      device_uuid: DEVICE_UUID,
      memory_type: 'confirmed_term',
      source_origin: 'user_note',
      source_unarchived: true,
      source_provenance: {},
      content: '',
      term_left: 'MoE',
      term_right: '混合专家模型',
      status: 'confirmed',
      allow_rag_index: true,
      client_local_id: `term:${ragTerm.id}`,
      // Equivalent timezone + later instant (08:00:01+08:00 == 00:00:01Z > 00:00:00Z)
      updated_at: '2026-12-24T08:00:01+08:00',
    },
  ];

  const pullRes = await pullConfirmedTermsFromServer({
    deviceUuid: DEVICE_UUID,
    deps: { listMemoriesFn: async () => remoteItems },
  });
  assert.equal(pullRes.merged, 1);
  const afterPull = listConfirmedTerms({ status: 'all', deviceUuid: DEVICE_UUID });
  assert.ok(!afterPull.some((t) => t.left === 'GQA'));
  assert.ok(!afterPull.some((t) => t.left === 'DRAFT_T'));
  assert.equal(afterPull.find((t) => t.id === ragTerm.id)?.right, '混合专家模型');

  // 3) Sync flushes tombstone and clears it
  const sent: LearningMemoryCreatePayload[] = [];
  const updatedIds: string[] = [];
  const batchRes = await syncPendingMemoriesToServer({
    terms: [],
    archivedDocIds: new Set(),
    deviceUuid: DEVICE_UUID,
    deps: {
      createMemoryFn: async (payload) => {
        sent.push(payload);
        return {
          id: 'rem-gqa',
          device_uuid: DEVICE_UUID,
          memory_type: 'confirmed_term',
          source_origin: 'user_note',
          source_unarchived: true,
          source_provenance: {},
          content: '',
          term_left: payload.term_left,
          term_right: payload.term_right,
          status: 'revoked',
          allow_rag_index: false,
          client_local_id: payload.client_local_id,
          updated_at: '2026-12-25T01:00:00Z',
        };
      },
      updateMemoryFn: async (id, payload) => {
        updatedIds.push(id);
        assert.deepEqual(payload, { status: 'revoked', allow_rag_index: false });
        return {
          id, device_uuid: DEVICE_UUID, memory_type: 'confirmed_term', source_origin: 'user_note',
          source_unarchived: true, source_provenance: {}, content: '', term_left: 'GQA',
          term_right: '分组查询注意力', status: 'revoked', allow_rag_index: false,
        };
      },
    },
  });
  assert.equal(batchRes.tombstonesCleared, 1);
  assert.deepEqual(updatedIds, ['rem-gqa']);
  assert.equal(sent.length, 0, 'remote tombstone is revoked by exact remote id, never recreated');
  assert.equal(listTerminologyTombstones(DEVICE_UUID).length, 0);
});

test('failed remote revocation preserves tombstone and prevents later pull resurrection', async () => {
  __resetTerminologyStoreForTests();
  const term = upsertConfirmedTerm({ left: 'Remote', right: '远端词条' }, DEVICE_UUID)!;
  setConfirmedTermSyncMeta(term.id, { remoteId: 'non-term-prefixed-remote-id' }, DEVICE_UUID);
  deleteConfirmedTerm(term.id, DEVICE_UUID);
  const failed = await syncPendingMemoriesToServer({
    terms: [], archivedDocIds: new Set(), deviceUuid: DEVICE_UUID,
    deps: {
      createMemoryFn: async () => { throw new Error('must not create'); },
      updateMemoryFn: async () => ({ id: 'non-term-prefixed-remote-id', device_uuid: DEVICE_UUID, memory_type: 'confirmed_term', source_origin: 'user_note', source_unarchived: true, source_provenance: {}, content: '', status: 'confirmed', allow_rag_index: true }),
    },
  });
  assert.equal(failed.failed, 1);
  assert.equal(listTerminologyTombstones(DEVICE_UUID).length, 1);
  const transportFailure = await syncPendingMemoriesToServer({
    terms: [], archivedDocIds: new Set(), deviceUuid: DEVICE_UUID,
    deps: { updateMemoryFn: async () => { throw new Error('network disconnected'); } },
  });
  assert.equal(transportFailure.failed, 1);
  assert.equal(listTerminologyTombstones(DEVICE_UUID).length, 1);
  const pull = await pullConfirmedTermsFromServer({
    deviceUuid: DEVICE_UUID,
    deps: { listMemoriesFn: async () => [{ id: 'non-term-prefixed-remote-id', device_uuid: DEVICE_UUID, memory_type: 'confirmed_term', source_origin: 'user_note', source_unarchived: true, source_provenance: {}, content: '', term_left: 'Remote', term_right: '远端词条', status: 'confirmed', allow_rag_index: true }] },
  });
  assert.equal(pull.merged, 0);
  assert.equal(listConfirmedTerms({ status: 'all', deviceUuid: DEVICE_UUID }).some((item) => item.left === 'Remote'), false);
});
