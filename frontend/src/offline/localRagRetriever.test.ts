import assert from 'node:assert/strict';
import test from 'node:test';

import type { LocalEmbeddingProfile } from './localEmbeddingIndex';
import {
  __resetLocalEmbeddingModelManagerForTests,
  markLocalEmbeddingModelReady,
} from './localEmbeddingModelManager';
import { createLocalRagEvalChunks, localRagEvalCases } from './localRagEvalFixture';
import { retrieveCurrentDocumentRagHits, retrieveLocalRagHits } from './localRagRetriever';
import {
  __resetVectorStoreForTests,
  applyVectorSyncDelta,
  readLocalVectorStore,
  updateLocalVectorChunkEmbeddings,
} from './vectorStore';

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
  __resetVectorStoreForTests();
  __resetLocalEmbeddingModelManagerForTests();
});

test.afterEach(() => {
  __resetLocalEmbeddingModelManagerForTests();
  __resetVectorStoreForTests();
});

const hybridProfile: LocalEmbeddingProfile = {
  embeddingModel: 'test-local-embedding',
  embeddingVersion: 'r3-hybrid-test',
  embeddingDim: 3,
};

const seedLocalRagFixture = () => {
  const chunks = createLocalRagEvalChunks();
  applyVectorSyncDelta({
    synced: true,
    device_uuid: 'device-local-rag',
    server_version: 'v1',
    total_vectors: chunks.length,
    collection_name: 'local-test',
    is_full_sync: true,
    chunks: chunks.map((chunk) => ({
      chunk_id: chunk.chunkId,
      doc_id: chunk.docId,
      content: chunk.content,
      chunk_index: chunk.chunkIndex,
      source_url: chunk.sourceUrl ?? null,
      section_title: chunk.sectionTitle ?? null,
      content_type: chunk.contentType ?? null,
    })),
  });
};

const seedHybridFixture = () => {
  applyVectorSyncDelta({
    synced: true,
    device_uuid: 'device-local-rag',
    server_version: 'v1',
    total_vectors: 2,
    collection_name: 'local-test',
    is_full_sync: true,
    chunks: [
      {
        chunk_id: 'lexical',
        doc_id: 'doc-lexical',
        content: 'qwen3 rerank tool notes',
        chunk_index: 0,
        source_url: null,
        section_title: 'Rerank',
        content_type: 'paragraph',
      },
      {
        chunk_id: 'semantic',
        doc_id: 'doc-semantic',
        content: '候选召回交叉编码器排序',
        chunk_index: 1,
        source_url: null,
        section_title: 'Semantic',
        content_type: 'paragraph',
      },
    ],
  });
  updateLocalVectorChunkEmbeddings([
    {
      chunkId: 'lexical',
      embedding: [0, 1, 0],
      embeddingModel: hybridProfile.embeddingModel,
      embeddingVersion: hybridProfile.embeddingVersion,
    },
    {
      chunkId: 'semantic',
      embedding: [1, 0, 0],
      embeddingModel: hybridProfile.embeddingModel,
      embeddingVersion: hybridProfile.embeddingVersion,
    },
  ]);
};

const vectorForCosine = (score: number): number[] => [score, Math.sqrt(1 - score * score), 0];

test('retrieveLocalRagHits uses BM25 to prioritize rare local terms', () => {
  seedLocalRagFixture();

  const hits = retrieveLocalRagHits('qwen3-rerank 重排怎么做', { topK: 2 });

  assert.equal(hits[0]?.chunk_id, 'rare-rerank');
  assert.equal(hits[0]?.doc_id, 'doc-rerank');
  assert.equal(hits[0]?.section_title, 'RAG 重排');
  assert.equal(hits[0]?.rag_hit_source, 'bm25_local');
  assert.ok(hits.length >= 1);
  const snapshot = readLocalVectorStore();
  assert.ok(snapshot?.chunks.find((item) => item.docId === 'doc-rerank')?.lastAccessedAt);
});

test('retrieveLocalRagHits satisfies local eval fixture cases', () => {
  seedLocalRagFixture();

  for (const testCase of localRagEvalCases.filter((item) => item.group === 'lexical-friendly')) {
    const hits = retrieveLocalRagHits(testCase.query, {
      topK: 1,
      excludeDocId: testCase.excludeDocId,
    });
    assert.equal(
      hits[0]?.chunk_id ?? null,
      testCase.expectedTopChunkId,
      `${testCase.id}: ${testCase.description}`,
    );
  }
});

test('retrieveLocalRagHits respects excludeDocId', () => {
  applyVectorSyncDelta({
    synced: true,
    device_uuid: 'device-local-rag',
    server_version: 'v1',
    total_vectors: 2,
    collection_name: 'local-test',
    is_full_sync: true,
    chunks: [
      {
        chunk_id: 'current',
        doc_id: 'doc-current',
        content: 'qwen3-rerank 当前文档片段。',
        chunk_index: 0,
        source_url: null,
      },
      {
        chunk_id: 'other',
        doc_id: 'doc-other',
        content: 'qwen3-rerank 其他文档片段。',
        chunk_index: 0,
        source_url: null,
      },
    ],
  });

  const hits = retrieveLocalRagHits('qwen3-rerank', { topK: 2, excludeDocId: 'doc-current' });

  assert.deepEqual(hits.map((item) => item.doc_id), ['doc-other']);
});

test('retrieveCurrentDocumentRagHits can fall back to same article paragraphs', () => {
  const hits = retrieveCurrentDocumentRagHits('第三段介绍 qwen3-rerank 的重排策略', {
    docId: 'doc-current',
    activeParagraphId: 'p3',
    topK: 2,
    paragraphs: [
      { id: 'p1', text: '开头介绍普通阅读体验。' },
      { id: 'p2', text: '第二段记录 qwen3-rerank 候选召回和交叉编码器排序。' },
      { id: 'p3', text: '第三段介绍 qwen3-rerank 的重排策略。' },
      { id: 'p4', text: '结尾讨论天气和郊游。' },
    ],
  });

  assert.equal(hits[0]?.doc_id, 'doc-current');
  assert.equal(hits[0]?.chunk_id, 'current-doc:p2');
  assert.equal(hits[0]?.content_type, 'current_document_context');
});


test('retrieveLocalRagHits includes vector-only chunks when the local embedding model is ready', () => {
  seedHybridFixture();
  markLocalEmbeddingModelReady({ profile: hybridProfile });

  const hits = retrieveLocalRagHits('qwen3-rerank', {
    topK: 2,
    queryEmbedding: [1, 0, 0],
    embeddingProfile: hybridProfile,
  });
  const semantic = hits.find((item) => item.chunk_id === 'semantic');

  assert.deepEqual(
    hits.map((item) => item.chunk_id),
    ['lexical', 'semantic'],
  );
  assert.equal(semantic?.doc_id, 'doc-semantic');
  assert.equal(semantic?.embedding_score, 1);
  assert.equal(semantic?.rag_hit_source, 'on_device_vector');
});

test('retrieveLocalRagHits filters medium-confidence vector hits that only share generic reading terms', () => {
  const query =
    '可执行提示模板可以很轻量：关联点：当前段落与历史片段的共同主题 差异点：两者在观点或方法上的不同 下一步：建议补读或复盘动作';
  applyVectorSyncDelta({
    synced: true,
    device_uuid: 'device-local-rag',
    server_version: 'v1',
    total_vectors: 2,
    collection_name: 'local-test',
    is_full_sync: true,
    chunks: [
      {
        chunk_id: 'weak-generic',
        doc_id: 'doc-weak',
        content:
          '在前端高亮层面，可设置严格阈值，例如短语长度、停用词过滤、跨文档约束。只有命中片段与当前段落存在可解释的词面重叠，才渲染可点击波浪线。',
        chunk_index: 0,
        source_url: null,
        section_title: '阅读助手中的误提示治理',
        content_type: 'paragraph',
      },
      {
        chunk_id: 'anchored-method',
        doc_id: 'doc-method',
        content:
          '方法论可迁移性用于筛选可直接借鉴的片段。相比泛泛观点，包含步骤、策略或对比结论的文本更适合作为阅读提示。',
        chunk_index: 1,
        source_url: null,
        section_title: '重排策略：主题、术语、方法论三级排序',
        content_type: 'paragraph',
      },
    ],
  });
  updateLocalVectorChunkEmbeddings([
    {
      chunkId: 'weak-generic',
      embedding: vectorForCosine(0.608),
      embeddingModel: hybridProfile.embeddingModel,
      embeddingVersion: hybridProfile.embeddingVersion,
    },
    {
      chunkId: 'anchored-method',
      embedding: vectorForCosine(0.66),
      embeddingModel: hybridProfile.embeddingModel,
      embeddingVersion: hybridProfile.embeddingVersion,
    },
  ]);
  markLocalEmbeddingModelReady({ profile: hybridProfile });

  const hits = retrieveLocalRagHits(query, {
    topK: 3,
    queryEmbedding: [1, 0, 0],
    embeddingProfile: hybridProfile,
  });

  assert.equal(
    hits.some((hit) => hit.chunk_id === 'weak-generic'),
    false,
  );
  assert.equal(hits[0]?.chunk_id, 'anchored-method');
  assert.equal(hits[0]?.rag_hit_source, 'on_device_vector');
});

test('retrieveLocalRagHits suppresses medium-confidence weak semantic matches across persona contexts', () => {
  const cases = [
    {
      id: 'pm-growth',
      query: 'A/B 测试需要同时观察点击率、停留时长和打断感，不能只看某一次提示是否被打开。',
      weak:
        '模型量化加载耗时 q8 模型首次加载耗时会影响端侧检索冷启动，但不能直接说明 A/B 实验里的用户满意度。',
      strong: '评估阅读助手时，点击率必须与停留时长、关闭率和主观打断感一起看，避免高点击但低满意。',
    },
    {
      id: 'legal-compliance',
      query: '本地优先策略可以减少云端请求，但仍要说明哪些事件会被记录、如何导出和清除。',
      weak: '营销转化分层会把用户按转化路径分层，但这不等于合规留存策略或本地清除能力。',
      strong: '反馈日志应保存在本机，并提供导出与清除入口；报告中必须说明它不是云端用户画像。',
    },
    {
      id: 'finance-analyst',
      query: '风险结论必须标明假设、数据来源和不确定性，不能把相关性直接写成因果。',
      weak: 'A/B 实验点击率上升可能来自位置变化，也可能来自真实价值提升，必须结合其他指标。',
      strong: '分析报告应区分事实、推断和假设；当证据只是相关线索时，需要保留不确定性。',
    },
    {
      id: 'content-editor',
      query: '长文编辑需要控制段落节奏：转折、例子和总结不应挤在同一屏里。',
      weak: '模型缓存命中可以减少重复下载，但它不说明段落结构是否更易读。',
      strong: '当 RAG 只在关键转折处提示结构关系，读者更容易理解文章骨架，而不会被频繁打断。',
    },
    {
      id: 'ux-designer',
      query: '阅读提示应像低打扰助手，而不是通知器；视觉强度越高，越容易破坏阅读心流。',
      weak: '可以对比内联波浪线和浮层卡片，观察点击率、打断感和提示疲劳。',
      strong: '内联波浪线、可折叠提示和底部抽屉比全屏弹窗更适合阅读场景。',
    },
    {
      id: 'beginner-student',
      query: 'RAG 的核心是先找到相关资料，再把资料交给回答模型；检索结果不等于最终答案。',
      weak: '不同 embedding 模型维度必须一致，否则不能参与 cosine ranking。',
      strong: '检索负责找证据，生成负责组织语言；如果证据不足，回答应该说明不确定。',
    },
  ];

  applyVectorSyncDelta({
    synced: true,
    device_uuid: 'device-local-rag',
    server_version: 'v1',
    total_vectors: cases.length * 2,
    collection_name: 'local-test',
    is_full_sync: true,
    chunks: cases.flatMap((item, index) => [
      {
        chunk_id: `${item.id}-weak`,
        doc_id: `${item.id}-weak-doc`,
        content: item.weak,
        chunk_index: index * 2,
        source_url: null,
        section_title: `${item.id} weak semantic neighbor`,
        content_type: 'paragraph',
      },
      {
        chunk_id: `${item.id}-strong`,
        doc_id: `${item.id}-strong-doc`,
        content: item.strong,
        chunk_index: index * 2 + 1,
        source_url: null,
        section_title: `${item.id} direct evidence`,
        content_type: 'paragraph',
      },
    ]),
  });
  updateLocalVectorChunkEmbeddings(
    cases.flatMap((item) => [
      {
        chunkId: `${item.id}-weak`,
        embedding: vectorForCosine(0.61),
        embeddingModel: hybridProfile.embeddingModel,
        embeddingVersion: hybridProfile.embeddingVersion,
      },
      {
        chunkId: `${item.id}-strong`,
        embedding: vectorForCosine(0.66),
        embeddingModel: hybridProfile.embeddingModel,
        embeddingVersion: hybridProfile.embeddingVersion,
      },
    ]),
  );
  markLocalEmbeddingModelReady({ profile: hybridProfile });

  for (const item of cases) {
    const hits = retrieveLocalRagHits(item.query, {
      topK: 5,
      queryEmbedding: [1, 0, 0],
      embeddingProfile: hybridProfile,
    });
    assert.equal(
      hits.some((hit) => hit.chunk_id === `${item.id}-weak`),
      false,
      `${item.id}: weak semantic neighbor should be filtered`,
    );
    assert.equal(
      hits.some((hit) => hit.chunk_id === `${item.id}-strong`),
      true,
      `${item.id}: direct evidence should remain retrievable`,
    );
  }
});

test('retrieveLocalRagHits falls back to lexical scoring when hybrid prerequisites are missing', () => {
  seedHybridFixture();

  const notReadyHits = retrieveLocalRagHits('qwen3-rerank', {
    topK: 2,
    queryEmbedding: [1, 0, 0],
    embeddingProfile: hybridProfile,
  });
  markLocalEmbeddingModelReady({ profile: hybridProfile });
  const wrongDimHits = retrieveLocalRagHits('qwen3-rerank', {
    topK: 2,
    queryEmbedding: [1, 0],
    embeddingProfile: hybridProfile,
  });

  assert.deepEqual(
    notReadyHits.map((item) => item.chunk_id),
    ['lexical'],
  );
  assert.deepEqual(
    wrongDimHits.map((item) => item.chunk_id),
    ['lexical'],
  );
});

test('守口径：模型未下载（bm25_only）时不传 queryEmbedding → 命中全为 bm25_local，绝不出现 on_device_vector', () => {
  seedLocalRagFixture();

  // 模型未 ready 时 Reader 只传 { topK, excludeDocId }（P0-5 仅在 hybrid_available 才算 query 向量）
  const hits = retrieveLocalRagHits('qwen3-rerank 重排怎么做', { topK: 3 });

  assert.ok(hits.length > 0);
  for (const hit of hits) {
    assert.equal(hit.rag_hit_source, 'bm25_local');
  }
  assert.equal(
    hits.some((hit) => hit.rag_hit_source === 'on_device_vector'),
    false,
  );
});

test('P0-5 保真：模型 ready 传 query 向量出 on_device_vector，不传则回退 bm25（印证 query 向量是关键的一根线）', () => {
  seedHybridFixture();
  markLocalEmbeddingModelReady({ profile: hybridProfile });

  // 对照①：不传 query 向量（模型未 ready 时 Reader 的形态）→ 回退 bm25
  const readerShapeHits = retrieveLocalRagHits('qwen3-rerank', { topK: 2 });
  assert.ok(readerShapeHits.length > 0);
  for (const hit of readerShapeHits) {
    assert.equal(hit.rag_hit_source, 'bm25_local');
  }
  assert.equal(
    readerShapeHits.some((hit) => hit.rag_hit_source === 'on_device_vector'),
    false,
  );

  // 对照②：P0-5 接通后，Reader 在 hybrid_available 时正是这样传入 query 向量 → 出 on_device_vector
  const withQueryEmbedding = retrieveLocalRagHits('qwen3-rerank', {
    topK: 2,
    queryEmbedding: [1, 0, 0],
    embeddingProfile: hybridProfile,
  });
  assert.equal(
    withQueryEmbedding.some((hit) => hit.rag_hit_source === 'on_device_vector'),
    true,
  );
});

test('守口径：off-topic 段落（与本地库无关）→ 端侧返回空，不强行回 topK（P2-2 最低分兜底）', () => {
  seedLocalRagFixture();

  // 本地库均为 RAG/rerank/向量/语音 等技术 chunk；用完全无关的生活化 query（零词面重叠、无端侧向量）
  const hits = retrieveLocalRagHits('周末计划去郊外爬山野餐顺便拍照看风景', { topK: 3 });

  assert.deepEqual(hits, []);
});

test('retrieveLocalRagHits treats scopeDocIds=[] as empty scope and scopes before ranking', () => {
  seedLocalRagFixture();

  assert.deepEqual(retrieveLocalRagHits('qwen3-rerank', { topK: 3, scopeDocIds: [] }), []);
  assert.deepEqual(retrieveLocalRagHits('qwen3-rerank', { topK: 3, scopeDocIds: ['  ', ''] }), []);
  assert.deepEqual(
    retrieveLocalRagHits('qwen3-rerank', {
      topK: 3,
      scopeDocIds: ['doc-a'],
      excludeDocId: 'doc-a',
    }),
    [],
  );

  const scoped = retrieveLocalRagHits('qwen3-rerank', {
    topK: 3,
    scopeDocIds: ['doc-missing', 'doc-rare'],
  });
  assert.ok(scoped.every((hit) => hit.doc_id === 'doc-rare'));
});

test('retrieveLocalRagHits enforces default maxPerDoc=2 diversity cap and drops negative vectors (E19)', () => {
  const rows = [
    {
      chunk_id: 'same-1',
      doc_id: 'doc-flood',
      content: 'qwen3-rerank 重排策略第一段',
      chunk_index: 0,
      content_type: 'paragraph',
      embedding: [1, 0, 0],
    },
    {
      chunk_id: 'same-2',
      doc_id: 'doc-flood',
      content: 'qwen3-rerank 重排策略第二段',
      chunk_index: 1,
      content_type: 'paragraph',
      embedding: [0.99, 0.01, 0],
    },
    {
      chunk_id: 'same-3',
      doc_id: 'doc-flood',
      content: 'qwen3-rerank 重排策略第三段',
      chunk_index: 2,
      content_type: 'paragraph',
      embedding: [0.98, 0.02, 0],
    },
    {
      chunk_id: 'other-1',
      doc_id: 'doc-other',
      content: 'qwen3-rerank 其他文档补充说明',
      chunk_index: 0,
      content_type: 'paragraph',
      embedding: [0.8, 0.2, 0],
    },
    {
      chunk_id: 'neg-1',
      doc_id: 'doc-neg',
      content: '完全相反的无关向量片段',
      chunk_index: 0,
      content_type: 'paragraph',
      embedding: [-1, 0, 0],
    },
  ];
  applyVectorSyncDelta({
    synced: true,
    device_uuid: 'device-local-rag',
    server_version: 'v-diversity',
    total_vectors: rows.length,
    collection_name: 'local-test',
    is_full_sync: true,
    next_cursor: null,
    returned_count: rows.length,
    has_more: false,
    chunks: rows.map((row) => ({
      chunk_id: row.chunk_id,
      doc_id: row.doc_id,
      content: row.content,
      chunk_index: row.chunk_index,
      content_type: row.content_type,
      parse_status: 'ready',
      quality_status: 'ready',
      rag_status: 'ready',
    })),
  });
  updateLocalVectorChunkEmbeddings(
    rows.map((row) => ({
      chunkId: row.chunk_id,
      embedding: row.embedding,
      embeddingModel: hybridProfile.embeddingModel,
      embeddingVersion: hybridProfile.embeddingVersion,
      embeddingDim: hybridProfile.embeddingDim,
    })),
  );
  markLocalEmbeddingModelReady({ profile: hybridProfile });

  const hits = retrieveLocalRagHits('qwen3-rerank 重排策略', {
    topK: 3,
    queryEmbedding: [1, 0, 0],
    embeddingProfile: hybridProfile,
  });

  assert.equal(hits.length, 3);
  assert.equal(hits.filter((h) => h.doc_id === 'doc-flood').length, 2);
  assert.equal(hits.filter((h) => h.doc_id === 'doc-other').length, 1);
  assert.equal(hits.some((h) => h.doc_id === 'doc-neg'), false);
});
