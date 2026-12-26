import assert from 'node:assert/strict';
import test from 'node:test';
import {
  clearDocumentTranslationCache,
  clearDocumentTranslationPendingDelete,
  flushPendingDocumentTranslationDeletes,
  getTranslationCacheVersion,
  isDocumentTranslationPendingDelete,
  listPendingDocumentTranslationDeletes,
  markDocumentTranslationPendingDelete,
  mergeDocumentTranslations,
  readDocumentTranslationCache,
  searchLocalTranslationCache,
} from './translationCache';

function createMemoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
  };
}

test('translationCache persists per device, skips non-translated items, and bumps version', () => {
  const storage = createMemoryStorage();
  const v0 = getTranslationCacheVersion('dev-1', storage);

  mergeDocumentTranslations(
    'doc-a',
    'zh-CN',
    [
      {
        anchor_id: 'rvp-1',
        target_lang: 'zh-CN',
        model_version: 'qwen-flash',
        translated_text: '低秩适配冻结基础权重 $W_0$，仅训练矩阵 $A$ 与 $B$。',
        updated_at: '2026-12-25T10:00:00Z',
      },
      {
        anchor_id: 'rvp-math',
        target_lang: 'zh-CN',
        model_version: 'qwen-flash',
        translated_text: '$$E = mc^2$$',
        skipped: true,
      },
    ],
    {
      originalByAnchor: new Map([['rvp-1', 'LoRA freezes $W_0$ and only trains $A$ and $B$.']]),
      deviceUuid: 'dev-1',
      storage,
    },
  );

  const v1 = getTranslationCacheVersion('dev-1', storage);
  assert.ok(v1 > v0, 'Version should increment after merge');

  const cachedA = readDocumentTranslationCache('doc-a', 'zh-CN', 'dev-1', storage);
  assert.equal(Object.keys(cachedA).length, 1);
  assert.ok(cachedA['rvp-1'].translated_text.includes('低秩适配'));

  const cachedOtherDevice = readDocumentTranslationCache('doc-a', 'zh-CN', 'dev-2', storage);
  assert.deepEqual(cachedOtherDevice, {});

  clearDocumentTranslationCache('doc-a', 'zh-CN', 'dev-1', storage);
  assert.ok(getTranslationCacheVersion('dev-1', storage) > v1);
  assert.deepEqual(readDocumentTranslationCache('doc-a', 'zh-CN', 'dev-1', storage), {});
});

test('searchLocalTranslationCache respects scopedDocIds, empty scope, and deduplicates anchors', () => {
  const storage = createMemoryStorage();
  mergeDocumentTranslations(
    'doc-1',
    'zh-CN',
    [
      {
        anchor_id: 'rvp-1',
        target_lang: 'zh-CN',
        model_version: 'm1',
        translated_text: '参数高效微调显著降低显存占用。',
        updated_at: '2026-12-25T10:00:00Z',
      },
    ],
    { originalByAnchor: { 'rvp-1': 'PEFT drastically reduces memory footprint.' }, deviceUuid: 'dev-s', storage },
  );
  mergeDocumentTranslations(
    'doc-1',
    'ja',
    [
      {
        anchor_id: 'rvp-1',
        target_lang: 'ja',
        model_version: 'm1',
        translated_text: '参数高效微调 (JA duplicate anchor check)',
        updated_at: '2026-12-25T10:05:00Z',
      },
    ],
    { deviceUuid: 'dev-s', storage },
  );
  mergeDocumentTranslations(
    'doc-2',
    'zh-CN',
    [
      {
        anchor_id: 'rvp-2',
        target_lang: 'zh-CN',
        model_version: 'm1',
        translated_text: '另一篇文档中的参数高效微调示例。',
        updated_at: '2026-12-25T09:00:00Z',
      },
    ],
    { deviceUuid: 'dev-s', storage },
  );

  // Empty scope MUST return [] instead of falling back to full cache.
  assert.deepEqual(
    searchLocalTranslationCache({ query: '参数高效微调', scopedDocIds: [], deviceUuid: 'dev-s', storage }),
    [],
  );

  const scoped = searchLocalTranslationCache({
    query: '参数高效微调',
    scopedDocIds: ['doc-1'],
    targetLang: 'zh-CN',
    deviceUuid: 'dev-s',
    storage,
  });
  assert.equal(scoped.length, 1);
  assert.equal(scoped[0].docId, 'doc-1');
  assert.equal(scoped[0].originalExcerpt, 'PEFT drastically reduces memory footprint.');

  const all = searchLocalTranslationCache({
    query: '参数高效微调',
    deviceUuid: 'dev-s',
    storage,
  });
  // doc-1::rvp-1 deduplicated to newest (ja), plus doc-2::rvp-2
  assert.equal(all.length, 2);
  assert.equal(all[0].targetLang, 'ja');
  assert.equal(all[1].docId, 'doc-2');
});

test('translationCache evicts least recently used docs past capacity', () => {
  const storage = createMemoryStorage();
  for (let i = 0; i < 28; i += 1) {
    mergeDocumentTranslations(
      `doc-${i}`,
      'zh-CN',
      [
        {
          anchor_id: 'rvp-1',
          target_lang: 'zh-CN',
          model_version: 'm1',
          translated_text: `译文 ${i}`,
          updated_at: `2026-12-25T10:${String(i).padStart(2, '0')}:00Z`,
        },
      ],
      { deviceUuid: 'dev-lru', storage },
    );
  }
  const latest = readDocumentTranslationCache('doc-27', 'zh-CN', 'dev-lru', storage);
  assert.ok(latest['rvp-1']);
  let presentCount = 0;
  for (let i = 0; i < 28; i += 1) {
    if (Object.keys(readDocumentTranslationCache(`doc-${i}`, 'zh-CN', 'dev-lru', storage)).length > 0) {
      presentCount += 1;
    }
  }
  assert.equal(presentCount, 24);
});

test('translationCache pendingDeletes persists per device and targets doc+lang only', () => {
  const storage = createMemoryStorage();
  assert.equal(isDocumentTranslationPendingDelete('doc-1', 'zh-CN', 'dev-a', storage), false);

  markDocumentTranslationPendingDelete('doc-1', 'zh-CN', 'dev-a', storage);
  assert.equal(isDocumentTranslationPendingDelete('doc-1', 'zh-CN', 'dev-a', storage), true);
  assert.equal(isDocumentTranslationPendingDelete('doc-1', 'en', 'dev-a', storage), false);
  assert.equal(isDocumentTranslationPendingDelete('doc-1', 'zh-CN', 'dev-b', storage), false);

  clearDocumentTranslationPendingDelete('doc-1', 'zh-CN', 'dev-a', storage);
  assert.equal(isDocumentTranslationPendingDelete('doc-1', 'zh-CN', 'dev-a', storage), false);
});

test('较旧 ACK 不会清除更新后的 pending delete 意图', () => {
  const storage = createMemoryStorage();
  const first = markDocumentTranslationPendingDelete('doc-race', 'zh-CN', 'dev-race', storage);
  const second = markDocumentTranslationPendingDelete('doc-race', 'zh-CN', 'dev-race', storage);
  assert.ok(second > first);

  clearDocumentTranslationPendingDelete('doc-race', 'zh-CN', 'dev-race', storage, first);
  assert.equal(isDocumentTranslationPendingDelete('doc-race', 'zh-CN', 'dev-race', storage), true);
  assert.equal(
    listPendingDocumentTranslationDeletes('dev-race', storage)[0]?.markedAt,
    second,
  );
});

test('listPendingDocumentTranslationDeletes and flushPendingDocumentTranslationDeletes handle offline and partial failure', async () => {
  const storage = createMemoryStorage();
  markDocumentTranslationPendingDelete('doc-1', 'zh-CN', 'dev-flush', storage);
  markDocumentTranslationPendingDelete('doc::weird', 'en', 'dev-flush', storage);

  const listed = listPendingDocumentTranslationDeletes('dev-flush', storage);
  assert.equal(listed.length, 2);
  assert.deepEqual(
    listed.map((e) => `${e.docId}|${e.targetLang}`).sort(),
    ['doc-1|zh-CN', 'doc::weird|en'],
  );

  // Offline skips without calling deleteFn or clearing markers.
  let calls = 0;
  const offlineRes = await flushPendingDocumentTranslationDeletes(
    async () => {
      calls += 1;
    },
    { deviceUuid: 'dev-flush', storage, isOnline: false },
  );
  assert.deepEqual(offlineRes, { attempted: 0, flushed: 0, failed: 0 });
  assert.equal(calls, 0);
  assert.equal(listPendingDocumentTranslationDeletes('dev-flush', storage).length, 2);

  // Partial failure clears only the succeeded marker.
  const partialRes = await flushPendingDocumentTranslationDeletes(
    async (docId) => {
      if (docId === 'doc::weird') throw new Error('network error');
    },
    { deviceUuid: 'dev-flush', storage, isOnline: true },
  );
  assert.deepEqual(partialRes, { attempted: 2, flushed: 1, failed: 1 });
  assert.equal(isDocumentTranslationPendingDelete('doc-1', 'zh-CN', 'dev-flush', storage), false);
  assert.equal(isDocumentTranslationPendingDelete('doc::weird', 'en', 'dev-flush', storage), true);

  // Retry succeeds and clears the remaining marker.
  const retryRes = await flushPendingDocumentTranslationDeletes(
    async () => {},
    { deviceUuid: 'dev-flush', storage, isOnline: true },
  );
  assert.deepEqual(retryRes, { attempted: 1, flushed: 1, failed: 0 });
  assert.deepEqual(listPendingDocumentTranslationDeletes('dev-flush', storage), []);
});
