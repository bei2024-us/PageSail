import assert from 'node:assert/strict';
import test from 'node:test';

import {
  __clearTerminologyStoreCacheForTests,
  __resetTerminologyStoreForTests,
  deleteConfirmedTerm,
  expandQueryWithConfirmedTerms,
  getTerminologyVersion,
  listConfirmedTerms,
  revokeConfirmedTerm,
  setConfirmedTermSyncMeta,
  updateConfirmedTerm,
  upsertConfirmedTerm,
} from './terminologyStore';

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
  (globalThis as { window?: unknown }).window = { localStorage };
  __resetTerminologyStoreForTests();
  __resetTerminologyStoreForTests('device-a');
  __resetTerminologyStoreForTests('device-b');
});

test.afterEach(() => {
  __resetTerminologyStoreForTests();
  __resetTerminologyStoreForTests('device-a');
  __resetTerminologyStoreForTests('device-b');
});

test('按设备隔离存储词条与版本号', () => {
  assert.equal(getTerminologyVersion('device-a'), 0);
  assert.equal(getTerminologyVersion('device-b'), 0);

  const a = upsertConfirmedTerm(
    { left: 'PEFT', right: '参数高效微调', domain: 'ml', sourceDocId: 'doc-a', sourceAnchor: 'rvp-1' },
    'device-a',
  );
  assert.ok(a);
  assert.equal(getTerminologyVersion('device-a'), 1);
  assert.equal(getTerminologyVersion('device-b'), 0);
  assert.equal(listConfirmedTerms({ deviceUuid: 'device-a' }).length, 1);
  assert.equal(listConfirmedTerms({ deviceUuid: 'device-b' }).length, 0);
});

test('支持增改、无序对去重更新、来源追溯与删除', () => {
  const created = upsertConfirmedTerm({
    left: 'PEFT',
    right: '参数高效微调',
    domain: 'NLP',
    sourceDocId: 'doc-1',
    sourceAnchor: 'rvp-anchor-1',
  });
  assert.ok(created);
  assert.equal(created.status, 'confirmed');
  assert.equal(created.sourceDocId, 'doc-1');
  assert.equal(created.sourceAnchor, 'rvp-anchor-1');
  assert.equal(getTerminologyVersion(), 1);

  // 反向同对 + 同领域（大小写不敏感）应去重并刷新来源
  const deduped = upsertConfirmedTerm({
    left: '参数高效微调',
    right: 'peft',
    domain: 'nlp',
    sourceDocId: 'doc-2',
    sourceAnchor: 'rvp-anchor-2',
  });
  assert.ok(deduped);
  assert.equal(deduped.id, created.id);
  assert.equal(deduped.sourceDocId, 'doc-2');
  assert.equal(deduped.sourceAnchor, 'rvp-anchor-2');
  assert.equal(listConfirmedTerms().length, 1);
  assert.equal(getTerminologyVersion(), 2);

  const updated = updateConfirmedTerm(created.id, { domain: 'AI', sourceAnchor: 'rvp-anchor-3' });
  assert.ok(updated);
  assert.equal(updated.domain, 'AI');
  assert.equal(updated.sourceAnchor, 'rvp-anchor-3');
  assert.equal(getTerminologyVersion(), 3);

  assert.equal(deleteConfirmedTerm(created.id), true);
  assert.equal(deleteConfirmedTerm(created.id), false);
  assert.equal(listConfirmedTerms({ status: 'all' }).length, 0);
  assert.equal(getTerminologyVersion(), 4);
});

test('非法词条被拒绝', () => {
  assert.equal(upsertConfirmedTerm({ left: 'a', right: '测试' }), null);
  assert.equal(upsertConfirmedTerm({ left: 'PEFT', right: 'peft' }), null);
  assert.equal(upsertConfirmedTerm({ left: '  ', right: '参数高效微调' }), null);
  assert.equal(getTerminologyVersion(), 0);
});

test('领域过滤区分匹配领域、跨领域与通用词条', () => {
  upsertConfirmedTerm({ left: 'RAG', right: '检索增强生成', domain: 'AI' });
  upsertConfirmedTerm({ left: 'RAG', right: '红黄绿状态灯', domain: 'PM' });
  upsertConfirmedTerm({ left: 'PEFT', right: '参数高效微调' });

  const strictAi = listConfirmedTerms({ domain: 'ai', includeUnscoped: false });
  assert.equal(strictAi.length, 1);
  assert.equal(strictAi[0].right, '检索增强生成');

  const aiWithGlobal = listConfirmedTerms({ domain: 'ai', includeUnscoped: true });
  assert.equal(aiWithGlobal.length, 2);

  const expandedAi = expandQueryWithConfirmedTerms('RAG', { domain: 'AI' });
  assert.equal(expandedAi.length, 1);
  assert.equal(expandedAi[0].expandedTerm, '检索增强生成');

  const expandedPm = expandQueryWithConfirmedTerms('RAG', { domain: 'PM' });
  assert.equal(expandedPm.length, 1);
  assert.equal(expandedPm[0].expandedTerm, '红黄绿状态灯');

  const expandedStrictEmpty = expandQueryWithConfirmedTerms('PEFT', {
    domain: 'AI',
    includeUnscoped: false,
  });
  assert.equal(expandedStrictEmpty.length, 0);

  const expandedWithUnscoped = expandQueryWithConfirmedTerms('PEFT', { domain: 'AI' });
  assert.equal(expandedWithUnscoped.length, 1);
  assert.equal(expandedWithUnscoped[0].expandedTerm, '参数高效微调');
});

test('双向查询扩展遵循中文完整短语与英文词边界规则', () => {
  upsertConfirmedTerm({ left: 'PEFT', right: '参数高效微调', sourceDocId: 'glossary-1' });

  const enToZh = expandQueryWithConfirmedTerms('How does peft work?');
  assert.equal(enToZh.length, 1);
  assert.equal(enToZh[0].direction, 'left_to_right');
  assert.equal(enToZh[0].expandedTerm, '参数高效微调');

  const zhNoPunct = expandQueryWithConfirmedTerms('参数高效微调旨在减少训练参数量');
  assert.equal(zhNoPunct.length, 1);
  assert.equal(zhNoPunct[0].direction, 'right_to_left');
  assert.equal(zhNoPunct[0].expandedTerm, 'PEFT');

  const zhWithPunct = expandQueryWithConfirmedTerms('参数高效微调，旨在减少训练参数量');
  assert.equal(zhWithPunct.length, 1);
  assert.equal(zhWithPunct[0].direction, 'right_to_left');
  assert.equal(zhWithPunct[0].expandedTerm, 'PEFT');

  assert.equal(expandQueryWithConfirmedTerms('XPEFT1').length, 0);
  assert.equal(expandQueryWithConfirmedTerms('PEFT2024').length, 0);
  assert.equal(expandQueryWithConfirmedTerms('LoRA').length, 0);
});

test('撤销词条后版本号递增且不再参与默认列表与查询扩展，可重新确认恢复', () => {
  const created = upsertConfirmedTerm({ left: 'PEFT', right: '参数高效微调', domain: 'ml' });
  assert.ok(created);
  const vBefore = getTerminologyVersion();

  const revoked = revokeConfirmedTerm(created.id);
  assert.ok(revoked);
  assert.equal(revoked.status, 'revoked');
  assert.equal(getTerminologyVersion(), vBefore + 1);
  assert.equal(listConfirmedTerms().length, 0);
  assert.equal(listConfirmedTerms({ status: 'revoked' }).length, 1);
  assert.equal(expandQueryWithConfirmedTerms('PEFT').length, 0);

  // 重新 upsert 可恢复确认状态并继续递增版本号
  const restored = upsertConfirmedTerm({ left: 'PEFT', right: '参数高效微调', domain: 'ml' });
  assert.ok(restored);
  assert.equal(restored.id, created.id);
  assert.equal(restored.status, 'confirmed');
  assert.equal(getTerminologyVersion(), vBefore + 2);
  assert.equal(expandQueryWithConfirmedTerms('PEFT').length, 1);
});

test('localStorage 配额异常返回 null 且不破坏内存缓存与版本号', () => {
  upsertConfirmedTerm({ left: 'PEFT', right: '参数高效微调' });
  const versionBefore = getTerminologyVersion();
  const windowRef = (globalThis as { window: { localStorage: Storage } }).window;
  const origSetItem = windowRef.localStorage.setItem.bind(windowRef.localStorage);
  windowRef.localStorage.setItem = (key: string, value: string) => {
    if (key.includes('terminology')) {
      throw new Error('QuotaExceededError');
    }
    origSetItem(key, value);
  };

  assert.equal(upsertConfirmedTerm({ left: 'LoRA', right: '低秩适配' }), null);
  assert.equal(getTerminologyVersion(), versionBefore);
  assert.equal(listConfirmedTerms().length, 1);
});

test('跨标签页写入自动使缓存失效', () => {
  upsertConfirmedTerm({ left: 'PEFT', right: '参数高效微调' }, 'device-a');
  assert.equal(getTerminologyVersion('device-a'), 1);

  const windowRef = (globalThis as { window: { localStorage: Storage } }).window;
  const scopedKey = 'readverse.offline.terminology.v1:device-a';
  windowRef.localStorage.setItem(
    scopedKey,
    JSON.stringify({
      deviceUuid: 'device-a',
      version: 9,
      entries: [
        {
          id: 'ext-1',
          left: 'QLoRA',
          right: '量化低秩适配',
          status: 'confirmed',
          updatedAt: new Date().toISOString(),
        },
      ],
    }),
  );

  assert.equal(getTerminologyVersion('device-a'), 9);
  const terms = listConfirmedTerms({ deviceUuid: 'device-a' });
  assert.equal(terms.length, 1);
  assert.equal(terms[0].left, 'QLoRA');

  __clearTerminologyStoreCacheForTests();
  assert.equal(getTerminologyVersion('device-a'), 9);
});

test('迟到同步回执不会覆盖用户已切换的 allowRagIndex 授权', () => {
  const created = upsertConfirmedTerm({ left: 'RRF', right: '倒排秩融合', allowRagIndex: true }, 'device-rev');
  assert.ok(created);
  const sentRevision = created.localRevision ?? 0;
  const updated = updateConfirmedTerm(created.id, { allowRagIndex: false }, 'device-rev');
  assert.ok(updated);
  assert.equal(updated.allowRagIndex, false);
  assert.equal(setConfirmedTermSyncMeta(
    created.id,
    { remoteId: 'mem-1', remoteUpdatedAt: '2026-12-28T00:00:00Z', allowRagIndex: true, expectedLocalRevision: sentRevision },
    'device-rev',
  ), false);
  const after = listConfirmedTerms({ deviceUuid: 'device-rev' }).find((item) => item.id === created.id);
  assert.equal(after?.allowRagIndex, false);
});
