import assert from 'node:assert/strict';
import test from 'node:test';

import { createLocalRagEvalChunks, localRagEvalCases } from './localRagEvalFixture';
import { scoreLocalRagChunks } from './localRagScoring';
import { extractLocalRagTerms } from './localRagTokenizer';
import type { LocalVectorChunk } from './vectorStore';

test('scoreLocalRagChunks ranks rare mixed-language terms above generic overlap', () => {
  const scored = scoreLocalRagChunks('qwen3-rerank 重排怎么做', createLocalRagEvalChunks());

  assert.equal(scored[0]?.chunk.chunkId, 'rare-rerank');
  assert.ok((scored[0]?.bm25Score || 0) > (scored[1]?.bm25Score || 0));
});

test('scoreLocalRagChunks satisfies local eval fixture cases', () => {
  const chunks = createLocalRagEvalChunks();

  for (const testCase of localRagEvalCases.filter((item) => item.group === 'lexical-friendly')) {
    const scored = scoreLocalRagChunks(testCase.query, chunks);
    assert.equal(
      scored[0]?.chunk.chunkId ?? null,
      testCase.expectedTopChunkId,
      `${testCase.id}: ${testCase.description}`,
    );
  }
});

test('local eval fixture marks semantic-gap cases without requiring BM25 to pass them yet', () => {
  const chunks = createLocalRagEvalChunks();
  const semanticGapCases = localRagEvalCases.filter((item) => item.group === 'semantic-gap');
  const distractorChunks = chunks.filter((chunk) => chunk.chunkId.startsWith('distractor-'));

  assert.ok(semanticGapCases.length >= 15, `semantic-gap cases should be expanded, got ${semanticGapCases.length}`);
  assert.ok(chunks.length >= 30, `candidate chunks should include distractors, got ${chunks.length}`);
  assert.ok(distractorChunks.length >= 10, `distractor chunks should be explicit, got ${distractorChunks.length}`);

  for (const testCase of semanticGapCases) {
    assert.ok(testCase.expectedTopChunkId, `${testCase.id}: expected target chunk is required`);
    assert.ok(testCase.bm25Challenge, `${testCase.id}: BM25 challenge note is required`);

    const targetChunk = chunks.find((chunk) => chunk.chunkId === testCase.expectedTopChunkId);
    assert.ok(targetChunk, `${testCase.id}: expected target chunk must exist in fixture chunks`);

    const queryTerms = new Set(extractLocalRagTerms(testCase.query));
    const targetTerms = new Set(
      extractLocalRagTerms([targetChunk.sectionTitle, targetChunk.contentType, targetChunk.content].join('\n')),
    );
    const overlappingTerms = [...queryTerms].filter((term) => targetTerms.has(term));
    assert.ok(
      overlappingTerms.length <= 2,
      `${testCase.id}: semantic-gap query should keep low lexical overlap, got ${overlappingTerms.join(', ')}`,
    );
  }
});

test('scoreLocalRagChunks fuses conflicting BM25 and overlap ranks with RRF', () => {
  const scored = scoreLocalRagChunks('移动端 RAG trace latency_ms', createLocalRagEvalChunks());
  const trace = scored.find((item) => item.chunk.chunkId === 'trace-warning');
  const mobile = scored.find((item) => item.chunk.chunkId === 'mobile-latency');

  assert.equal(scored[0]?.chunk.chunkId, 'trace-warning');
  assert.equal(trace?.bm25Rank, 1);
  assert.equal(mobile?.overlapRank, 1);
  assert.notEqual(trace?.overlapRank, trace?.bm25Rank);
  assert.notEqual(mobile?.overlapRank, mobile?.bm25Rank);
});

test('scoreLocalRagChunks includes vector-only chunks as the third RRF path', () => {
  const chunks: LocalVectorChunk[] = [
    {
      chunkId: 'lexical',
      docId: 'doc-lexical',
      content: 'qwen3 rerank tool notes',
      chunkIndex: 0,
      sourceUrl: null,
      sectionTitle: null,
      contentType: 'paragraph',
      docTitle: null,
      lastAccessedAt: null,
    },
    {
      chunkId: 'semantic',
      docId: 'doc-semantic',
      content: '候选召回交叉编码器排序',
      chunkIndex: 1,
      sourceUrl: null,
      sectionTitle: null,
      contentType: 'paragraph',
      docTitle: null,
      lastAccessedAt: null,
    },
  ];

  const lexicalOnly = scoreLocalRagChunks('qwen3-rerank', chunks);
  const hybrid = scoreLocalRagChunks('qwen3-rerank', chunks, {
    vectorRanks: [{ chunkId: 'semantic', vectorScore: 0.99, vectorRank: 1 }],
  });
  const semantic = hybrid.find((item) => item.chunk.chunkId === 'semantic');

  assert.equal(lexicalOnly.some((item) => item.chunk.chunkId === 'semantic'), false);
  assert.equal(semantic?.bm25Rank, 0);
  assert.equal(semantic?.overlapRank, 0);
  assert.equal(semantic?.vectorRank, 1);
  assert.equal(semantic?.vectorScore, 0.99);
  assert.ok((semantic?.score || 0) > 0);
});

test('scoreLocalRagChunks returns empty results for empty query', () => {
  assert.deepEqual(scoreLocalRagChunks(' ，！？ ', createLocalRagEvalChunks()), []);
});

test('a single Chinese character can use a strong vector candidate without lexical terms', () => {
  const chunk = createLocalRagEvalChunks()[0];
  assert.deepEqual(extractLocalRagTerms('词'), []);
  const ranked = scoreLocalRagChunks('词', [chunk], {
    vectorRanks: [{ chunkId: chunk.chunkId, vectorScore: 0.95, vectorRank: 1 }],
  });
  assert.equal(ranked[0]?.chunk.chunkId, chunk.chunkId);
  assert.equal(ranked[0]?.vectorScore, 0.95);
});

test('scoreLocalRagChunks drops negative, zero, and non-finite vector cosine scores (E19)', () => {
  const [c1, c2, c3, c4, c5] = createLocalRagEvalChunks();
  const ranked = scoreLocalRagChunks('不存在的查询词xyz', [c1, c2, c3, c4, c5], {
    vectorRanks: [
      { chunkId: c1.chunkId, vectorScore: -0.4, vectorRank: 1 },
      { chunkId: c2.chunkId, vectorScore: 0, vectorRank: 2 },
      { chunkId: c3.chunkId, vectorScore: Number.NaN, vectorRank: 3 },
      { chunkId: c4.chunkId, vectorScore: Number.POSITIVE_INFINITY, vectorRank: 4 },
      { chunkId: c5.chunkId, vectorScore: 0.55, vectorRank: 5 },
    ],
  });

  assert.deepEqual(
    ranked.map((item) => item.chunk.chunkId),
    [c5.chunkId],
  );
  assert.equal(ranked[0]?.vectorScore, 0.55);
  assert.equal(ranked[0]?.vectorRank, 5);
});
