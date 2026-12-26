import assert from 'node:assert/strict';
import test from 'node:test';

import type { DocumentItem } from '../types/document';
import type { Filing } from './folders';
import {
  SEARCH_MATCH_TYPE_LABELS,
  SOURCE_ORIGIN_LABELS,
  buildShelfSearchCacheKey,
  clearShelfSearchCache,
  collectConfirmedTermHits,
  collectLiteralHits,
  collectRelationHits,
  evaluateCloudScopeCompatibility,
  fuseAndGroupSearchHits,
  matchMemories,
  resolveFolderScope,
  runShelfSemanticSearch,
} from './libraryLookup';
import {
  __resetTerminologyStoreForTests,
  getTerminologyVersion,
  revokeConfirmedTerm,
  upsertConfirmedTerm,
} from '../offline/terminologyStore';
import {
  __resetReaderAnnotationsForTests,
  addReaderAnnotation,
  listReadingMemories,
} from '../offline/readerAnnotations';

const DEVICE_UUID = '11111111-1111-4111-8111-111111111111';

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

const makeDoc = (overrides: Partial<DocumentItem> & { id: string; title: string }): DocumentItem => ({
  device_uuid: DEVICE_UUID,
  created_at: '2026-12-20T00:00:00Z',
  raw_content: '',
  content_preview: '',
  parse_status: 'ready',
  quality_status: 'ready',
  rag_status: 'ready',
  ...overrides,
});

const baseDocs: DocumentItem[] = [
  makeDoc({
    id: 'doc-peft-no-punct',
    title: '中文讲义（无标点）',
    raw_content: '参数高效微调旨在减少训练参数量，同时保持下游效果。\n\n另一个段落讨论显存优化策略。',
  }),
  makeDoc({
    id: 'doc-peft-with-punct',
    title: '中文讲义（有标点）',
    raw_content: '参数高效微调，旨在减少训练参数量。\n\n通过冻结主干权重只训练一小部分参数来降低成本。',
  }),
  makeDoc({
    id: 'doc-en-peft',
    title: 'PEFT Overview',
    raw_content: 'PEFT freezes most pretrained parameters.\n\nPEFT scales well across vision backbones.',
  }),
  makeDoc({
    id: 'doc-lora-only',
    title: 'LoRA 笔记',
    raw_content: 'LoRA injects low-rank matrices into transformer attention projections.',
  }),
  makeDoc({
    id: 'doc-preview-only',
    title: '仅摘要资料',
    raw_content: '',
    content_preview: '这里仅保存了摘要，包含参数高效微调简介。',
    content_is_preview: true,
  }),
];

const baseFiling: Filing = {
  folders: [
    { id: 'ml', name: '机器学习' },
    { id: 'empty', name: '空文件夹' },
  ],
  locations: {
    'doc-peft-no-punct': 'ml',
    'doc-peft-with-punct': 'ml',
    'doc-en-peft': 'ml',
    'doc-lora-only': 'inbox',
  },
};

test.beforeEach(() => {
  (globalThis as { window?: unknown }).window = { localStorage: createLocalStorageMock() };
  clearShelfSearchCache();
  __resetTerminologyStoreForTests(DEVICE_UUID);
  __resetReaderAnnotationsForTests();
});

test.afterEach(() => {
  clearShelfSearchCache();
  __resetTerminologyStoreForTests(DEVICE_UUID);
  __resetReaderAnnotationsForTests();
});

test('空文件夹范围直接返回空，绝不退回全库且不调用向量或云端接口', async () => {
  const scope = resolveFolderScope(baseDocs, baseFiling, 'folder', 'empty');
  assert.deepEqual(scope.scopeDocIds, []);
  assert.equal(scope.isEmptyFolder, true);
  assert.equal(scope.scopeLabel, '空文件夹');

  let localVectorCalled = false;
  let cloudCalled = false;
  const result = await runShelfSemanticSearch({
    docs: baseDocs,
    filing: baseFiling,
    query: 'PEFT',
    mode: 'combined',
    tab: '全部',
    scopeMode: 'folder',
    folderId: 'empty',
    allowCloud: true,
    deviceUuid: DEVICE_UUID,
    deps: {
      isLocalEmbeddingAvailable: () => true,
      embedTexts: async () => {
        localVectorCalled = true;
        return [[1, 0]];
      },
      retrieveLocalRag: () => {
        localVectorCalled = true;
        return [];
      },
      fetchCloudRag: async () => {
        cloudCalled = true;
        return { hits: [] };
      },
    },
  });

  assert.equal(result.isEmptyFolder, true);
  assert.deepEqual(result.groups, []);
  assert.equal(localVectorCalled, false);
  assert.equal(cloudCalled, false);
});

test('非空文件夹范围严格过滤，不泄漏文件夹外文档', async () => {
  let seenScope: string[] | undefined;
  let seenCloudScope: string[] | null | undefined;
  const result = await runShelfSemanticSearch({
    docs: baseDocs,
    filing: baseFiling,
    query: '参数',
    mode: 'combined',
    tab: '全部',
    scopeMode: 'folder',
    folderId: 'ml',
    allowCloud: true,
    deviceUuid: DEVICE_UUID,
    deps: {
      isLocalEmbeddingAvailable: () => true,
      embedTexts: async () => [[0.1, 0.9]],
      retrieveLocalRag: (_text, options) => {
        seenScope = options?.scopeDocIds;
        return [
          { rag_hit_source: 'on_device_vector', doc_id: 'doc-lora-only', chunk_id: 'c-leak', content: '不应泄漏的文件夹外文档', score: 0.99 },
          { rag_hit_source: 'on_device_vector', doc_id: 'doc-peft-with-punct', chunk_id: 'c-ok', content: '通过冻结主干权重只训练一小部分参数来降低成本。', score: 0.7 },
        ];
      },
      fetchCloudRag: async (payload) => {
        seenCloudScope = payload.scope_doc_ids;
        return {
          hits: [
            { doc_id: 'doc-preview-only', chunk_id: 'c-cloud-leak', content: '文件夹外云端命中', score: 0.95 },
            { doc_id: 'doc-en-peft', chunk_id: 'c-cloud-ok', content: 'PEFT freezes most pretrained parameters.', score: 0.8 },
          ],
          trace: {
            embedding_provider: 'qwen',
            embedding_model: 'text-embedding-v4',
            collection_name: 'v2',
            requested_top_k: 5,
            candidate_count: 2,
            returned_count: 2,
            rerank_enabled: false,
            rerank_applied: false,
            latency_ms: 10,
            scope_applied: true,
          },
        };
      },
    },
  });

  assert.deepEqual(seenScope, ['doc-en-peft', 'doc-peft-no-punct', 'doc-peft-with-punct']);
  assert.deepEqual(seenCloudScope, ['doc-en-peft', 'doc-peft-no-punct', 'doc-peft-with-punct']);
  const ids = result.groups.map((g) => g.docId);
  assert.ok(!ids.includes('doc-lora-only'));
  assert.ok(!ids.includes('doc-preview-only'));
  assert.ok(ids.includes('doc-en-peft'));
  assert.equal(result.cloudQueried, true);
  assert.equal(result.legacyScopeUnsupported, false);
});

test('原词命中不被语义结果挤掉，且同文档多命中按锚点去重并可展开', () => {
  const docsById = new Map(baseDocs.map((d) => [d.id, d]));
  const literalHits = collectLiteralHits(baseDocs, 'PEFT', '全部');
  const semanticHits = [
    {
      docId: 'doc-lora-only',
      chunkId: 'c1',
      anchorId: 'rvp-lora-1',
      matchType: 'semantic' as const,
      evidenceText: 'LoRA 高度语义相似但未出现原词。',
      provenance: '云端语义检索',
      channel: 'cloud' as const,
      score: 0.99,
    },
    {
      docId: 'doc-en-peft',
      chunkId: 'c2',
      anchorId: 'rvp-en-1',
      matchType: 'semantic' as const,
      evidenceText: 'PEFT freezes most pretrained parameters.',
      provenance: '本机向量检索',
      channel: 'local_vector' as const,
      score: 0.85,
    },
    {
      docId: 'doc-en-peft',
      chunkId: 'c3',
      anchorId: 'rvp-en-1',
      matchType: 'semantic' as const,
      evidenceText: 'PEFT freezes most pretrained parameters.',
      provenance: '云端语义检索',
      channel: 'cloud' as const,
      score: 0.9,
    },
  ];

  const groups = fuseAndGroupSearchHits([literalHits, semanticHits], docsById);
  assert.equal(groups[0].docId, 'doc-en-peft');
  assert.equal(groups[0].primaryHit.matchType, 'literal');
  assert.equal(SEARCH_MATCH_TYPE_LABELS[groups[0].primaryHit.matchType], '原词命中');
  // doc-en-peft 有两行正文 + 标题共 3 处不同原词命中，且语义重复锚点 rvp-en-1 已与第一行正文合并并继承锚点
  assert.equal(groups[0].totalHits, 3);
  assert.equal(groups[0].additionalHits.length, 2);
  assert.equal(groups[0].primaryHit.anchorId, 'rvp-en-1');

  const previewLiteral = collectLiteralHits(baseDocs, '参数高效微调', '全部');
  const previewGroup = fuseAndGroupSearchHits([previewLiteral], docsById).find(
    (g) => g.docId === 'doc-preview-only',
  );
  assert.ok(previewGroup);
  assert.equal(previewGroup.previewOnly, true);
});

test('已确认术语 PEFT = 参数高效微调双向命中，撤销后缓存失效且不再返回已确认词条', async () => {
  const entry = upsertConfirmedTerm(
    {
      left: 'PEFT',
      right: '参数高效微调',
      sourceDocId: 'doc-en-peft',
      sourceAnchor: 'rvp-glossary',
    },
    DEVICE_UUID,
  );
  assert.ok(entry);
  const v1 = getTerminologyVersion(DEVICE_UUID);

  const deps = {
    isLocalEmbeddingAvailable: () => false,
    retrieveLocalRag: () => [],
  };

  const first = await runShelfSemanticSearch({
    docs: baseDocs,
    filing: baseFiling,
    query: 'PEFT',
    mode: 'combined',
    tab: '全部',
    scopeMode: 'all',
    allowCloud: false,
    deviceUuid: DEVICE_UUID,
    deps,
  });
  const firstTermDocIds = new Set(
    first.groups
      .filter((g) => g.primaryHit.matchType === 'confirmed_term')
      .map((g) => g.docId),
  );
  assert.ok(firstTermDocIds.has('doc-peft-no-punct'));
  assert.ok(firstTermDocIds.has('doc-peft-with-punct'));
  assert.ok(!firstTermDocIds.has('doc-lora-only'));

  // 相同版本再次查询应命中缓存
  const cached = await runShelfSemanticSearch({
    docs: baseDocs,
    filing: baseFiling,
    query: 'PEFT',
    mode: 'combined',
    tab: '全部',
    scopeMode: 'all',
    allowCloud: false,
    deviceUuid: DEVICE_UUID,
    deps,
  });
  assert.equal(cached.cacheHit, true);

  // 中文反向查询（有无标点）
  const zhHits = collectConfirmedTermHits(baseDocs, '参数高效微调旨在减少参数', {
    deviceUuid: DEVICE_UUID,
  });
  assert.ok(zhHits.some((h) => h.docId === 'doc-en-peft' && h.matchType === 'confirmed_term'));
  assert.ok(!zhHits.some((h) => h.docId === 'doc-lora-only'));

  // 撤销词条后版本号递增，搜索缓存自动失效
  assert.ok(revokeConfirmedTerm(entry.id, DEVICE_UUID));
  const v2 = getTerminologyVersion(DEVICE_UUID);
  assert.ok(v2 > v1);

  const keyV1 = buildShelfSearchCacheKey({
    deviceUuid: DEVICE_UUID,
    query: 'PEFT',
    mode: 'combined',
    tab: '全部',
    scopeKey: 'all',
    folderMembershipKey: 'all',
    terminologyVersion: v1,
    vectorStoreVersion: 'none',
    allowCloud: false,
  });
  const keyV2 = buildShelfSearchCacheKey({
    deviceUuid: DEVICE_UUID,
    query: 'PEFT',
    mode: 'combined',
    tab: '全部',
    scopeKey: 'all',
    folderMembershipKey: 'all',
    terminologyVersion: v2,
    vectorStoreVersion: 'none',
    allowCloud: false,
  });
  assert.notEqual(keyV1, keyV2);

  const afterRevoke = await runShelfSemanticSearch({
    docs: baseDocs,
    filing: baseFiling,
    query: 'PEFT',
    mode: 'combined',
    tab: '全部',
    scopeMode: 'all',
    allowCloud: false,
    deviceUuid: DEVICE_UUID,
    deps,
  });
  assert.equal(afterRevoke.cacheHit, false);
  assert.ok(afterRevoke.groups.every((g) => g.primaryHit.matchType !== 'confirmed_term'));
});

test('自然语言查询召回语义相关结果并标为 semantic', async () => {
  const result = await runShelfSemanticSearch({
    docs: baseDocs,
    filing: baseFiling,
    query: '只训练一小部分参数',
    mode: 'combined',
    tab: '全部',
    scopeMode: 'all',
    allowCloud: false,
    deviceUuid: DEVICE_UUID,
    deps: {
      isLocalEmbeddingAvailable: () => true,
      embedTexts: async () => [[0.1, 0.9]],
      retrieveLocalRag: () => [
        {
          doc_id: 'doc-peft-with-punct',
          chunk_id: 'chunk-peft-2',
          content: '通过冻结主干权重只训练一小部分参数来降低成本。',
          rag_hit_source: 'on_device_vector',
          score: 0.78,
          stable_paragraph_id: 'rvp-p2',
          page_index: 2,
          section_title: '2.1 方法',
        },
      ],
    },
  });

  const target = result.groups.find((g) => g.docId === 'doc-peft-with-punct');
  assert.ok(target);
  assert.equal(result.localVectorUsed, true);
  assert.equal(target.primaryHit.anchorId, 'rvp-p2');
  assert.equal(target.primaryHit.pageIndex, 2);
});

test('无字面命中时语义召回严格标记为 semantic 而非 confirmed_term', async () => {
  const result = await runShelfSemanticSearch({
    docs: baseDocs,
    filing: baseFiling,
    query: '如何用更少显存适配大模型',
    mode: 'combined',
    tab: '全部',
    scopeMode: 'all',
    allowCloud: false,
    deviceUuid: DEVICE_UUID,
    deps: {
      isLocalEmbeddingAvailable: () => true,
      embedTexts: async () => [[0.2, 0.8]],
      retrieveLocalRag: () => [
        {
          doc_id: 'doc-peft-no-punct',
          chunk_id: 'chunk-peft-1',
          content: '参数高效微调旨在减少训练参数量，同时保持下游效果。',
          rag_hit_source: 'on_device_vector',
          score: 0.72,
          stable_paragraph_id: 'rvp-p1',
        },
        {
          doc_id: 'doc-lora-only',
          chunk_id: 'bm25-only',
          content: '词法候选',
          score: 0.8,
          rag_hit_source: 'bm25_local',
        },
      ],
    },
  });

  assert.equal(result.groups.length, 1);
  assert.equal(result.groups[0].primaryHit.matchType, 'semantic');
  assert.equal(SEARCH_MATCH_TYPE_LABELS[result.groups[0].primaryHit.matchType], '语义相关');
});

test('旧后端不支持 scope_doc_ids 时，文件夹范围查询丢弃云端命中并降级提示', async () => {
  const legacyResponse = {
    hits: [
      { doc_id: 'doc-peft-no-punct', chunk_id: 'c-1', content: '云端返回', score: 0.9 },
    ],
    trace: {
      embedding_provider: 'qwen',
      embedding_model: 'text-embedding-v4',
      collection_name: 'legacy',
      requested_top_k: 3,
      candidate_count: 1,
      returned_count: 1,
      rerank_enabled: false,
      rerank_applied: false,
      latency_ms: 12,
      // 缺省或 false 表示旧后端未执行范围过滤
    },
  };
  const compat = evaluateCloudScopeCompatibility(legacyResponse, ['doc-peft-no-punct']);
  assert.equal(compat.legacyScopeUnsupported, true);
  assert.deepEqual(compat.acceptedHits, []);
  assert.match(compat.notice || '', /仅展示本机/);

  const result = await runShelfSemanticSearch({
    docs: baseDocs,
    filing: baseFiling,
    query: '适配器成本',
    mode: 'combined',
    tab: '全部',
    scopeMode: 'folder',
    folderId: 'ml',
    allowCloud: true,
    deviceUuid: DEVICE_UUID,
    deps: {
      isLocalEmbeddingAvailable: () => false,
      retrieveLocalRag: () => [],
      fetchCloudRag: async () => legacyResponse,
    },
  });
  assert.equal(result.legacyScopeUnsupported, true);
  assert.equal(result.cloudQueried, false);
  assert.deepEqual(result.groups, []);
  assert.match(result.notice || '', /暂不支持文件夹范围筛选/);
});

test('literal_only 模式不触发词条扩展、本机向量与云端调用', async () => {
  upsertConfirmedTerm({ left: 'PEFT', right: '参数高效微调' }, DEVICE_UUID);
  let calledLocal = false;
  let calledCloud = false;

  const result = await runShelfSemanticSearch({
    docs: baseDocs,
    filing: baseFiling,
    query: 'PEFT',
    mode: 'literal_only',
    tab: '全部',
    scopeMode: 'all',
    allowCloud: true,
    deviceUuid: DEVICE_UUID,
    deps: {
      isLocalEmbeddingAvailable: () => true,
      embedTexts: async () => {
        calledLocal = true;
        return [[1]];
      },
      retrieveLocalRag: () => {
        calledLocal = true;
        return [];
      },
      fetchCloudRag: async () => {
        calledCloud = true;
        return { hits: [] };
      },
    },
  });

  assert.equal(calledLocal, false);
  assert.equal(calledCloud, false);
  assert.ok(result.groups.length === 1);
  assert.equal(result.groups[0].docId, 'doc-en-peft');
  assert.equal(result.groups[0].primaryHit.matchType, 'literal');
});

test('relation 命中与独立摘录（原件未保存）可被检索', () => {
  const recall = addReaderAnnotation({
    docId: 'doc-peft-no-punct',
    paragraphIndex: 0,
    paragraphId: 'rvp-rel-1',
    kind: 'recall',
    selectedText: '参数高效微调',
    question: '与 LoRA 有什么关系？',
    note: 'PEFT freezes most pretrained parameters.',
    sourceDocId: 'doc-en-peft',
    sourceTitle: 'PEFT Overview',
    via: '人工核验 · 2026-12-20',
  });
  assert.ok(recall);

  const standalone = addReaderAnnotation({
    sourceUnarchived: true,
    paragraphIndex: 0,
    kind: 'qa_excerpt',
    question: '未归档论文摘录',
    note: '只保留这一段关键结论。',
    sourceProvenance: {
      fileName: 'wechat-temp-paper.pdf',
      pageIndex: 4,
      section: '3.2 Ablation',
    },
  });
  assert.ok(standalone);

  const relationHits = collectRelationHits(baseDocs, [recall], 'LoRA');
  assert.equal(relationHits.length, 1);
  assert.equal(relationHits[0].matchType, 'relation');
  assert.equal(SEARCH_MATCH_TYPE_LABELS[relationHits[0].matchType], '相关应用或分歧');
  assert.equal(relationHits[0].provenance, '人工核验 · 2026-12-20');

  const memories = listReadingMemories(new Set(['doc-peft-no-punct']));
  const titles = new Map(baseDocs.map((d) => [d.id, d.title]));
  assert.equal(matchMemories(memories, titles, 'wechat-temp-paper.pdf').length, 1);
  assert.equal(matchMemories(memories, titles, '原件未保存').length, 1);
  assert.equal(matchMemories(memories, titles, '3.2 Ablation').length, 1);
});

test('仅本机查询禁止下载模型；有无查询向量都不能把 BM25 标成语义命中', async () => {
  for (const available of [false, true]) {
    let downloadAllowed: boolean | undefined;
    let retrieved = false;
    const result = await runShelfSemanticSearch({
      docs: baseDocs,
      filing: baseFiling,
      query: `非字面检索 ${available}`,
      mode: 'combined',
      tab: '全部',
      scopeMode: 'all',
      allowCloud: false,
      deviceUuid: DEVICE_UUID,
      deps: {
        isLocalEmbeddingAvailable: () => available,
        embedTexts: async (_texts, options) => {
          downloadAllowed = options?.allowRemoteDownload;
          return [[0.1, 0.9]];
        },
        retrieveLocalRag: () => {
          retrieved = true;
          return [{ doc_id: 'doc-peft-no-punct', chunk_id: 'bm25', content: '参数高效微调', score: 1, rag_hit_source: 'bm25_local' }];
        },
      },
    });
    assert.equal(retrieved, true);
    assert.equal(downloadAllowed, available ? false : undefined);
    assert.equal(result.localVectorUsed, false);
    assert.equal(result.groups.length, 0);
  }
});

test('仅本机查询不会启动冷模型加载', async () => {
  const runtime = await import('../offline/localEmbeddingRuntime');
  await assert.rejects(runtime.embedTexts(['本地查询'], { allowRemoteDownload: false }), /尚未载入/);
  assert.equal(runtime.isLocalEmbeddingModelLoading(), false);
});

test('buildShelfSearchCacheKey 区分标点符号与文档修订版本 (M4)', async () => {
  const { buildShelfSearchCacheKey } = await import('./libraryLookup');
  const base = {
    deviceUuid: DEVICE_UUID,
    query: '参数高效微调？',
    mode: 'combined' as const,
    tab: '全部',
    scopeKey: 'all',
    folderMembershipKey: 'all',
    terminologyVersion: 1,
    vectorStoreVersion: 'v1',
    allowCloud: false,
    docsRevision: 'd1:2026-12-24T00:00:00Z',
  };
  assert.notEqual(
    buildShelfSearchCacheKey(base),
    buildShelfSearchCacheKey({ ...base, query: '参数高效微调！' }),
  );
  assert.notEqual(
    buildShelfSearchCacheKey(base),
    buildShelfSearchCacheKey({ ...base, docsRevision: 'd1:2026-12-24T01:00:00Z' }),
  );
});

test('fuseAndGroupSearchHits 不合并同一文档中文本相同但 anchorId 不同的命中 (M5)', () => {
  const docsById = new Map(baseDocs.map((d) => [d.id, d]));
  const sharedText = '参数高效微调旨在减少训练参数量，同时保持下游效果。';

  // 1) 先出现无锚点字面命中，再出现 rvp-p1（允许合并到无锚点条目），最后出现 rvp-p2（必须独立保留）
  const literal = [
    {
      docId: 'doc-peft-no-punct',
      matchType: 'literal' as const,
      evidenceText: sharedText,
      provenance: '正文',
      channel: 'local_lexical' as const,
      sourceOrigin: 'original_doc' as const,
    },
  ];
  const semantic = [
    {
      docId: 'doc-peft-no-punct',
      chunkId: 'c-p1',
      anchorId: 'rvp-p1',
      matchType: 'semantic' as const,
      evidenceText: sharedText,
      provenance: '本机向量检索',
      channel: 'local_vector' as const,
      score: 0.9,
      sourceOrigin: 'original_doc' as const,
    },
    {
      docId: 'doc-peft-no-punct',
      chunkId: 'c-p2',
      anchorId: 'rvp-p2',
      matchType: 'semantic' as const,
      evidenceText: sharedText,
      provenance: '云端语义检索',
      channel: 'cloud' as const,
      score: 0.85,
      sourceOrigin: 'user_note' as const,
    },
  ];

  const groups = fuseAndGroupSearchHits([literal, semantic], docsById);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].totalHits, 2);
  const anchors = [groups[0].primaryHit.anchorId, ...groups[0].additionalHits.map((h) => h.anchorId)];
  assert.deepEqual(new Set(anchors), new Set(['rvp-p1', 'rvp-p2']));

  // 2) 直接比较两条带不同 anchorId 的同文本命中
  const direct = fuseAndGroupSearchHits([semantic], docsById);
  assert.equal(direct[0].totalHits, 2);
});

test('runShelfSemanticSearch 透传 sourceOrigin 并保留全库下的独立 memory: 命中', async () => {
  const result = await runShelfSemanticSearch({
    docs: baseDocs,
    filing: baseFiling,
    query: '参数高效微调笔记',
    mode: 'combined',
    tab: '全部',
    scopeMode: 'all',
    allowCloud: true,
    deviceUuid: DEVICE_UUID,
    deps: {
      isLocalEmbeddingAvailable: () => false,
      retrieveLocalRag: () => [],
      fetchCloudRag: async () => ({
        hits: [
          {
            doc_id: 'doc-peft-no-punct',
            chunk_id: 'c-doc',
            content: '经过核验的云端补充说明。',
            score: 0.88,
            source_origin: 'ai_verified_note',
            stable_paragraph_id: 'rvp-ai',
          },
          {
            doc_id: 'memory:mem-123',
            chunk_id: 'learning_memory_mem-123',
            content: '独立摘录里的参数高效微调结论。',
            score: 0.84,
            source_origin: 'user_note',
            section_title: '未归档论文摘录',
            stable_paragraph_id: 'mem-123',
          },
        ],
        trace: {
          embedding_provider: 'qwen',
          embedding_model: 'text-embedding-v4',
          collection_name: 'v2',
          requested_top_k: 5,
          candidate_count: 2,
          returned_count: 2,
          rerank_enabled: false,
          rerank_applied: false,
          latency_ms: 8,
          scope_applied: false,
        },
      }),
    },
  });

  const docGroup = result.groups.find((g) => g.docId === 'doc-peft-no-punct');
  assert.ok(docGroup);
  assert.equal(docGroup.primaryHit.sourceOrigin, 'ai_verified_note');
  assert.equal(SOURCE_ORIGIN_LABELS[docGroup.primaryHit.sourceOrigin!], 'AI 核验笔记');

  const memGroup = result.groups.find((g) => g.docId === 'memory:mem-123');
  assert.ok(memGroup);
  assert.equal(memGroup.title, '未归档论文摘录');
  assert.equal(memGroup.primaryHit.sourceOrigin, 'user_note');
  assert.equal(SOURCE_ORIGIN_LABELS[memGroup.primaryHit.sourceOrigin!], '人工笔记');
});

test('M5 边界：空白或纯空格 anchorId 不会导致不同锚点 A 与 B 被合并 (P2-11)', () => {
  const docsById = new Map(baseDocs.map((d) => [d.id, d]));
  const sharedText = '同一段重复文本用于验证空白锚点合并边界。';

  for (const blank of ['', '   ', null, undefined]) {
    const groups = fuseAndGroupSearchHits(
      [
        [
          {
            docId: 'doc-peft-no-punct',
            anchorId: blank,
            matchType: 'literal',
            evidenceText: sharedText,
            provenance: '正文',
            channel: 'local_lexical',
          },
        ],
        [
          {
            docId: 'doc-peft-no-punct',
            anchorId: 'rvp-a',
            matchType: 'semantic',
            evidenceText: sharedText,
            provenance: '本机向量检索',
            channel: 'local_vector',
          },
          {
            docId: 'doc-peft-no-punct',
            anchorId: 'rvp-b',
            matchType: 'semantic',
            evidenceText: sharedText,
            provenance: '云端语义检索',
            channel: 'cloud',
          },
        ],
      ],
      docsById,
    );

    assert.equal(groups.length, 1);
    assert.equal(groups[0].totalHits, 2);
    const anchors = new Set([
      groups[0].primaryHit.anchorId,
      ...groups[0].additionalHits.map((h) => h.anchorId),
    ]);
    assert.deepEqual(anchors, new Set(['rvp-a', 'rvp-b']));
  }
});

test('离线向量缺少 source_origin 时，learning_memory 与 memory: 绝不误标为原文 (P1-06)', async () => {
  const result = await runShelfSemanticSearch({
    docs: baseDocs,
    filing: baseFiling,
    query: '未带来源的学习记忆',
    mode: 'combined',
    tab: '全部',
    scopeMode: 'all',
    allowCloud: false,
    deviceUuid: DEVICE_UUID,
    deps: {
      isLocalEmbeddingAvailable: () => true,
      embedTexts: async () => [[0.1, 0.9]],
      retrieveLocalRag: () => [
        {
          doc_id: 'doc-peft-no-punct',
          chunk_id: 'lm-1',
          content: '参数高效微调附着笔记。',
          score: 0.9,
          rag_hit_source: 'on_device_vector',
          content_type: 'learning_memory',
          // 刻意省略 source_origin
        },
        {
          doc_id: 'memory:mem-local',
          chunk_id: 'lm-2',
          content: '独立记忆摘录。',
          score: 0.85,
          rag_hit_source: 'on_device_vector',
        },
      ],
    },
  });

  const attached = result.groups.find((g) => g.docId === 'doc-peft-no-punct');
  const standalone = result.groups.find((g) => g.docId === 'memory:mem-local');
  assert.equal(attached?.primaryHit.sourceOrigin, 'user_note');
  assert.equal(standalone?.primaryHit.sourceOrigin, 'user_note');
});

test('fuseAndGroupSearchHits 不吞并同文档同锚点但 sourceOrigin 不同的 user_note 与 original_doc', () => {
  const docsById = new Map(baseDocs.map((doc) => [doc.id, doc]));
  const literalOriginal = [
    {
      docId: 'doc-peft-no-punct',
      title: 'PEFT 讲义',
      anchorId: 'rvp-same-anchor',
      matchType: 'literal' as const,
      evidenceText: '参数高效微调冻结基础权重',
      anchorText: '参数高效微调冻结基础权重',
      provenance: '正文',
      channel: 'local_lexical' as const,
      sourceOrigin: 'original_doc' as const,
    },
  ];
  const cloudUserNote = [
    {
      docId: 'doc-peft-no-punct',
      title: 'PEFT 讲义',
      anchorId: 'rvp-same-anchor',
      matchType: 'semantic' as const,
      evidenceText: '参数高效微调冻结基础权重',
      anchorText: '参数高效微调冻结基础权重',
      provenance: '云端语义检索',
      channel: 'cloud' as const,
      sourceOrigin: 'user_note' as const,
    },
  ];
  const groups = fuseAndGroupSearchHits([literalOriginal, cloudUserNote], docsById);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].totalHits, 2);
  assert.equal(groups[0].primaryHit.sourceOrigin, 'original_doc');
  assert.equal(groups[0].additionalHits[0].sourceOrigin, 'user_note');
});

test('runShelfSemanticSearch merges translation_literal with original semantic hit on same anchor', async () => {
  const docsById = new Map(baseDocs.map((doc) => [doc.id, doc]));
  let seenTransScope: string[] | undefined;

  const result = await runShelfSemanticSearch({
    docs: baseDocs,
    filing: baseFiling,
    query: '参数高效微调中文译名',
    mode: 'combined',
    tab: '全部',
    scopeMode: 'folder',
    folderId: 'ml',
    allowCloud: true,
    deviceUuid: DEVICE_UUID,
    deps: {
      isLocalEmbeddingAvailable: () => false,
      getTranslationCacheVersion: () => 42,
      searchLocalTranslations: () => [
        {
          docId: 'doc-en-peft',
          anchorId: 'rvp-en-1',
          targetLang: 'zh-CN',
          modelVersion: 'qwen-flash',
          translatedText: '这是参数高效微调中文译名段落。',
          matchedExcerpt: '这是参数高效微调中文译名段落。',
          updatedAt: '2026-12-25T10:00:00Z',
          originalExcerpt: 'PEFT freezes most pretrained parameters.',
        },
      ],
      searchCloudTranslations: async (params) => {
        seenTransScope = params.scopeDocIds;
        return {
          query: params.query,
          hits: [
            {
              doc_id: 'doc-en-peft',
              anchor_id: 'rvp-en-1',
              target_lang: 'zh-CN',
              model_version: 'qwen-flash',
              translated_text: '这是参数高效微调中文译名段落。',
              matched_excerpt: '这是参数高效微调中文译名段落。',
              updated_at: '2026-12-25T10:00:00Z',
            },
            {
              // Out-of-scope doc must be filtered defensively.
              doc_id: 'doc-lora-only',
              anchor_id: 'rvp-lora-1',
              target_lang: 'zh-CN',
              model_version: 'qwen-flash',
              translated_text: '参数高效微调中文译名（文件夹外）',
              matched_excerpt: '参数高效微调中文译名（文件夹外）',
              updated_at: '2026-12-25T10:00:00Z',
            },
          ],
        };
      },
      fetchCloudRag: async () => ({
        hits: [
          {
            doc_id: 'doc-en-peft',
            chunk_id: 'c-en-1',
            stable_paragraph_id: 'rvp-en-1',
            content: 'PEFT freezes most pretrained parameters.',
            score: 0.88,
          },
        ],
        trace: {
          embedding_provider: 'qwen',
          embedding_model: 'text-embedding-v4',
          collection_name: 'v2',
          requested_top_k: 5,
          candidate_count: 1,
          returned_count: 1,
          rerank_enabled: false,
          rerank_applied: false,
          latency_ms: 8,
          scope_applied: true,
        },
      }),
    },
  });

  assert.deepEqual(seenTransScope, ['doc-en-peft', 'doc-peft-no-punct', 'doc-peft-with-punct']);
  assert.equal(result.groups.length, 1);
  assert.equal(result.groups[0].docId, 'doc-en-peft');
  assert.equal(result.groups[0].totalHits, 1, 'Same (docId, anchorId) must merge into a single hit');
  assert.equal(result.groups[0].primaryHit.matchType, 'translation_literal');
  assert.equal(result.groups[0].primaryHit.translatedText, '这是参数高效微调中文译名段落。');
  assert.equal(result.groups[0].primaryHit.originalExcerpt, 'PEFT freezes most pretrained parameters.');
  assert.ok(docsById.has('doc-en-peft'));
});

test('runShelfSemanticSearch honors disclosed RAG-only search without translation endpoint', async () => {
  let translationsCalled = 0;
  const result = await runShelfSemanticSearch({
    docs: baseDocs, filing: baseFiling, query: '参数高效微调中文译名', mode: 'combined', tab: '全部',
    scopeMode: 'all', allowCloud: true, allowCloudTranslationSearch: false, deviceUuid: DEVICE_UUID,
    deps: {
      isLocalEmbeddingAvailable: () => false,
      fetchCloudRag: async () => ({ hits: [], trace: { embedding_provider: 'qwen', embedding_model: 'e', collection_name: 'v', requested_top_k: 1, candidate_count: 0, returned_count: 0, rerank_enabled: false, rerank_applied: false, latency_ms: 1, scope_applied: true } }),
      searchCloudTranslations: async () => { translationsCalled += 1; return { query: 'x', hits: [] }; },
    },
  });
  assert.equal(translationsCalled, 0);
  assert.equal(result.cloudQueried, true);
});

test('legacy scope response discards fulfilled cloud translation hits and cloud status', async () => {
  const result = await runShelfSemanticSearch({
    docs: baseDocs, filing: baseFiling, query: 'scope legacy term', mode: 'combined', tab: '全部',
    scopeMode: 'folder', folderId: 'ml', allowCloud: true, deviceUuid: DEVICE_UUID,
    deps: {
      isLocalEmbeddingAvailable: () => false,
      fetchCloudRag: async () => ({ hits: [], trace: { embedding_provider: 'qwen', embedding_model: 'e', collection_name: 'v', requested_top_k: 1, candidate_count: 0, returned_count: 0, rerank_enabled: false, rerank_applied: false, latency_ms: 1, scope_applied: false } }),
      searchCloudTranslations: async () => ({ query: 'scope legacy term', hits: [{ doc_id: 'doc-en-peft', anchor_id: 'rvp-en-1', target_lang: 'zh-CN', model_version: 'm', translated_text: 'scope legacy term', matched_excerpt: 'scope legacy term' }] }),
    },
  });
  assert.equal(result.legacyScopeUnsupported, true);
  assert.equal(result.cloudQueried, false);
  assert.deepEqual(result.groups, [], 'even an in-folder translation must be discarded for legacy scope');
  assert.ok(result.groups.every((group) => group.primaryHit.channel !== 'cloud' && group.additionalHits.every((hit) => hit.channel !== 'cloud')));
});

test('runShelfSemanticSearch invalidates cache when translationCacheVersion bumps', async () => {
  let version = 1;
  let localCalls = 0;
  const runOnce = () =>
    runShelfSemanticSearch({
      docs: baseDocs,
      filing: baseFiling,
      query: '专属缓存测试词',
      mode: 'literal_only',
      tab: '全部',
      scopeMode: 'all',
      allowCloud: false,
      deviceUuid: DEVICE_UUID,
      deps: {
        getTranslationCacheVersion: () => version,
        searchLocalTranslations: () => {
          localCalls += 1;
          return [];
        },
      },
    });

  const first = await runOnce();
  assert.equal(first.cacheHit, false);
  const second = await runOnce();
  assert.equal(second.cacheHit, true);
  assert.equal(localCalls, 1);

  version = 2;
  const third = await runOnce();
  assert.equal(third.cacheHit, false);
  assert.equal(localCalls, 2);
});

test('runShelfSemanticSearch handles B5 500-char query limit, B6 >500-doc scope, and translation failure notice', async () => {
  // B5: 500 chars calls cloud translation search; 501 chars skips it with notice while still running RAG.
  let transCalled = 0;
  let ragCalled = 0;
  const baseDeps = {
    isLocalEmbeddingAvailable: () => false,
    searchLocalTranslations: () => [],
    fetchCloudRag: async () => {
      ragCalled += 1;
      return {
        hits: [],
        trace: {
          embedding_provider: 'qwen',
          embedding_model: 'v4',
          collection_name: 'v2',
          requested_top_k: 5,
          candidate_count: 0,
          returned_count: 0,
          rerank_enabled: false,
          rerank_applied: false,
          latency_ms: 1,
          scope_applied: true,
        },
      };
    },
    searchCloudTranslations: async (params: { query: string }) => {
      transCalled += 1;
      return { query: params.query, hits: [] };
    },
  };

  await runShelfSemanticSearch({
    docs: baseDocs,
    filing: baseFiling,
    query: '译'.repeat(500),
    mode: 'combined',
    tab: '全部',
    scopeMode: 'all',
    allowCloud: true,
    deviceUuid: DEVICE_UUID,
    deps: baseDeps,
  });
  assert.equal(ragCalled, 1);
  assert.equal(transCalled, 1);

  const overQuery = await runShelfSemanticSearch({
    docs: baseDocs,
    filing: baseFiling,
    query: '译'.repeat(501),
    mode: 'combined',
    tab: '全部',
    scopeMode: 'all',
    allowCloud: true,
    deviceUuid: DEVICE_UUID,
    deps: baseDeps,
  });
  assert.equal(ragCalled, 2);
  assert.equal(transCalled, 1);
  assert.match(overQuery.notice || '', /500 字/);

  // B6: >500 docs in folder skips BOTH cloud channels consistently.
  const manyDocs = Array.from({ length: 501 }, (_, i) => ({
    ...baseDocs[0],
    id: `doc-many-${i}`,
    title: `Doc ${i}`,
  }));
  const manyFiling = {
    folders: [{ id: 'huge', name: '超大文件夹' }],
    locations: Object.fromEntries(manyDocs.map((d) => [d.id, 'huge'])),
  };
  let hugeRag = 0;
  let hugeTrans = 0;
  const overScope = await runShelfSemanticSearch({
    docs: manyDocs,
    filing: manyFiling,
    query: 'LoRA',
    mode: 'combined',
    tab: '全部',
    scopeMode: 'folder',
    folderId: 'huge',
    allowCloud: true,
    deviceUuid: DEVICE_UUID,
    deps: {
      isLocalEmbeddingAvailable: () => false,
      searchLocalTranslations: () => [],
      fetchCloudRag: async () => {
        hugeRag += 1;
        throw new Error('should not call');
      },
      searchCloudTranslations: async () => {
        hugeTrans += 1;
        throw new Error('should not call');
      },
    },
  });
  assert.equal(hugeRag, 0);
  assert.equal(hugeTrans, 0);
  assert.match(overScope.notice || '', /500 篇/);

  // Translation rejection surfaces notice when RAG succeeds.
  const rejected = await runShelfSemanticSearch({
    docs: baseDocs,
    filing: baseFiling,
    query: 'LoRA失败提示',
    mode: 'combined',
    tab: '全部',
    scopeMode: 'all',
    allowCloud: true,
    deviceUuid: DEVICE_UUID,
    deps: {
      ...baseDeps,
      searchCloudTranslations: async () => {
        throw new Error('network down');
      },
    },
  });
  assert.match(rejected.notice || '', /译文字面检索暂不可用/);
});

test('domain and reading memory mutations invalidate shelf results', async () => {
  upsertConfirmedTerm({ left: 'PEFT', right: '参数高效微调', domain: 'ML' }, DEVICE_UUID);
  const search = (domain: string) => runShelfSemanticSearch({
    docs: baseDocs, filing: baseFiling, query: 'PEFT', mode: 'combined', tab: '全部',
    scopeMode: 'all', allowCloud: false, deviceUuid: DEVICE_UUID, domain,
    memories: listReadingMemories(new Set(baseDocs.map((doc) => doc.id))),
    deps: { isLocalEmbeddingAvailable: () => false, retrieveLocalRag: () => [] },
  });
  const ml = await search('ML');
  assert.ok(ml.groups.some((group) => group.primaryHit.matchType === 'confirmed_term'));
  assert.equal((await search(' ml ')).cacheHit, true);
  const other = await search('biology');
  assert.equal(other.cacheHit, false);
  assert.ok(other.groups.every((group) => group.primaryHit.matchType !== 'confirmed_term'));
  assert.ok(addReaderAnnotation({
    docId: 'doc-en-peft', paragraphIndex: 0, kind: 'recall', sourceDocId: 'doc-lora-only',
    selectedText: 'PEFT', question: '与 LoRA 有什么关系？', note: 'PEFT 与低秩适配',
  }));
  const refreshed = await search('biology');
  assert.equal(refreshed.cacheHit, false);
  assert.ok(refreshed.groups.some((group) => [group.primaryHit, ...group.additionalHits]
    .some((hit) => hit.matchType === 'relation')));
  assert.equal((await search('biology')).cacheHit, true);
});

for (const failed of ['rag', 'translation']) {
  test(`shelf retries after ${failed} failure and caches only recovered results`, async () => {
    let attempts = 0;
    const search = () => runShelfSemanticSearch({
      docs: baseDocs, filing: baseFiling, query: 'retry cloud', mode: 'combined', tab: '全部',
      scopeMode: 'all', allowCloud: true, deviceUuid: DEVICE_UUID,
      deps: {
        isLocalEmbeddingAvailable: () => false,
        fetchCloudRag: async () => {
          attempts++;
          if (attempts === 1 && failed === 'rag') throw new Error('offline');
          return { hits: [], trace: {
            embedding_provider: 'qwen', embedding_model: 'e', collection_name: 'v', requested_top_k: 1,
            candidate_count: 0, returned_count: 0, rerank_enabled: false, rerank_applied: false, latency_ms: 1,
          } };
        },
        searchCloudTranslations: async ({ query }) => {
          if (attempts === 1 && failed === 'translation') throw new Error('offline');
          return { hits: [], query };
        },
      },
    });
    assert.ok((await search()).notice);
    assert.equal((await search()).cacheHit, false);
    assert.equal((await search()).cacheHit, true);
    assert.equal(attempts, 2);
  });
}
