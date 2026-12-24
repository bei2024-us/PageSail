import { extractLocalRagTerms } from './localRagTokenizer';
import type { LocalVectorChunk } from './vectorStore';

export type LocalRagScoredChunk = {
  chunk: LocalVectorChunk;
  bm25Score: number;
  overlapScore: number;
  semanticAnchorOverlapCount: number;
  semanticAnchorOverlapScore: number;
  bm25Rank: number;
  overlapRank: number;
  vectorScore: number | null;
  vectorRank: number;
  rrfScore: number;
  score: number;
};

export type LocalRagVectorRank = {
  chunkId: string;
  vectorScore: number;
  vectorRank: number;
};

export type LocalRagScoringOptions = {
  vectorRanks?: LocalRagVectorRank[];
};

type CachedLocalRagDocument = {
  terms: string[];
  termCounts: Map<string, number>;
  uniqueTerms: Set<string>;
  length: number;
};

const BM25_K1 = 1.4;
const BM25_B = 0.72;
const RRF_K = 60;
const BM25_RRF_WEIGHT = 1.15;
const OVERLAP_RRF_WEIGHT = 0.85;
const VECTOR_RRF_WEIGHT = 1;
const WEAK_SEMANTIC_ANCHOR_TERMS = new Set([
  'rag',
  '当前',
  '前段',
  '段落',
  '片段',
  '文档',
  '内容',
  '提示',
  '阅读',
  '关联',
  '历史',
  '用户',
  '可以',
  '需要',
  '系统',
  '结果',
  '资料',
  '问题',
]);

const chunkDocumentCache = new WeakMap<LocalVectorChunk, CachedLocalRagDocument>();

const countTerms = (terms: string[]): Map<string, number> => {
  const counts = new Map<string, number>();
  for (const term of terms) {
    counts.set(term, (counts.get(term) || 0) + 1);
  }
  return counts;
};

const getCachedDocumentTerms = (chunk: LocalVectorChunk): CachedLocalRagDocument => {
  const cached = chunkDocumentCache.get(chunk);
  if (cached) {
    return cached;
  }

  const terms = extractLocalRagTerms(
    [chunk.sectionTitle, chunk.contentType, chunk.content].filter(Boolean).join('\n'),
  );
  const document = {
    terms,
    termCounts: countTerms(terms),
    uniqueTerms: new Set(terms),
    length: Math.max(1, terms.length),
  };
  chunkDocumentCache.set(chunk, document);
  return document;
};

const calculateOverlapScore = (queryTerms: string[], documentTerms: Set<string>): number => {
  if (queryTerms.length === 0 || documentTerms.size === 0) {
    return 0;
  }

  let hits = 0;
  for (const term of queryTerms) {
    if (documentTerms.has(term)) {
      hits += 1;
    }
  }
  return hits / queryTerms.length;
};

const calculateSemanticAnchorOverlap = (
  queryTerms: string[],
  documentTerms: Set<string>,
): { count: number; score: number } => {
  const anchorTerms = queryTerms.filter((term) => !WEAK_SEMANTIC_ANCHOR_TERMS.has(term));
  if (anchorTerms.length === 0 || documentTerms.size === 0) {
    return { count: 0, score: 0 };
  }

  let count = 0;
  for (const term of anchorTerms) {
    if (documentTerms.has(term)) {
      count += 1;
    }
  }
  return {
    count,
    score: count / anchorTerms.length,
  };
};

export const scoreLocalRagChunks = (
  query: string,
  chunks: LocalVectorChunk[],
  options?: LocalRagScoringOptions,
): LocalRagScoredChunk[] => {
  const queryTerms = extractLocalRagTerms(query);
  if (chunks.length === 0 || !query.trim() || (queryTerms.length === 0 && !options?.vectorRanks?.length)) {
    return [];
  }
  const vectorRankByChunkId = new Map<string, LocalRagVectorRank>();
  for (const vectorRank of options?.vectorRanks || []) {
    if (
      vectorRank.vectorRank > 0 &&
      Number.isFinite(vectorRank.vectorScore) &&
      vectorRank.vectorScore > 0
    ) {
      vectorRankByChunkId.set(vectorRank.chunkId, vectorRank);
    }
  }

  const documents = chunks.map((chunk) => {
    const cached = getCachedDocumentTerms(chunk);
    return {
      chunk,
      ...cached,
    };
  });
  const avgDocumentLength =
    documents.reduce((sum, document) => sum + document.length, 0) / Math.max(1, documents.length);

  const documentFrequency = new Map<string, number>();
  for (const term of new Set(queryTerms)) {
    let frequency = 0;
    for (const document of documents) {
      if (document.uniqueTerms.has(term)) {
        frequency += 1;
      }
    }
    documentFrequency.set(term, frequency);
  }

  const scored = documents
    .map((document) => {
      let bm25Score = 0;
      for (const term of queryTerms) {
        const termFrequency = document.termCounts.get(term) || 0;
        if (termFrequency === 0) {
          continue;
        }
        const frequency = documentFrequency.get(term) || 0;
        const idf = Math.log(1 + (documents.length - frequency + 0.5) / (frequency + 0.5));
        const lengthNorm = 1 - BM25_B + BM25_B * (document.length / avgDocumentLength);
        bm25Score +=
          idf *
          ((termFrequency * (BM25_K1 + 1)) / (termFrequency + BM25_K1 * lengthNorm));
      }
      const overlapScore = calculateOverlapScore(queryTerms, document.uniqueTerms);
      const semanticAnchorOverlap = calculateSemanticAnchorOverlap(queryTerms, document.uniqueTerms);
      return {
        chunk: document.chunk,
        bm25Score,
        overlapScore,
        semanticAnchorOverlapCount: semanticAnchorOverlap.count,
        semanticAnchorOverlapScore: semanticAnchorOverlap.score,
      };
    })
    .filter((item) => {
      if (item.bm25Score > 0 || item.overlapScore > 0) {
        return true;
      }
      return vectorRankByChunkId.has(item.chunk.chunkId);
    });

  const rankBy = (
    items: typeof scored,
    scoreSelector: (item: (typeof scored)[number]) => number,
  ): Map<string, number> => {
    const ranks = new Map<string, number>();
    [...items]
      .filter((item) => scoreSelector(item) > 0)
      .sort((a, b) => {
        const scoreDiff = scoreSelector(b) - scoreSelector(a);
        if (scoreDiff !== 0) {
          return scoreDiff;
        }
        return a.chunk.chunkIndex - b.chunk.chunkIndex;
      })
      .forEach((item, index) => {
        ranks.set(item.chunk.chunkId, index + 1);
      });
    return ranks;
  };

  const bm25Ranks = rankBy(scored, (item) => item.bm25Score);
  const overlapRanks = rankBy(scored, (item) => item.overlapScore);

  return scored
    .map((item) => {
      const bm25Rank = bm25Ranks.get(item.chunk.chunkId) || 0;
      const overlapRank = overlapRanks.get(item.chunk.chunkId) || 0;
      const vectorRank = vectorRankByChunkId.get(item.chunk.chunkId);
      const rrfScore =
        (bm25Rank > 0 ? BM25_RRF_WEIGHT / (RRF_K + bm25Rank) : 0) +
        (overlapRank > 0 ? OVERLAP_RRF_WEIGHT / (RRF_K + overlapRank) : 0) +
        (vectorRank ? VECTOR_RRF_WEIGHT / (RRF_K + vectorRank.vectorRank) : 0);
      return {
        ...item,
        bm25Rank,
        overlapRank,
        vectorScore: vectorRank?.vectorScore ?? null,
        vectorRank: vectorRank?.vectorRank ?? 0,
        rrfScore,
        score: rrfScore,
      };
    })
    .sort((a, b) => {
      if (b.rrfScore !== a.rrfScore) {
        return b.rrfScore - a.rrfScore;
      }
      if (b.bm25Score !== a.bm25Score) {
        return b.bm25Score - a.bm25Score;
      }
      if (b.overlapScore !== a.overlapScore) {
        return b.overlapScore - a.overlapScore;
      }
      if ((b.vectorScore ?? 0) !== (a.vectorScore ?? 0)) {
        return (b.vectorScore ?? 0) - (a.vectorScore ?? 0);
      }
      return a.chunk.chunkIndex - b.chunk.chunkIndex;
    });
};
