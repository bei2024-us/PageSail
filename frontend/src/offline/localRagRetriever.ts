import { markVectorDocAccessed, readLocalVectorStore } from './vectorStore';
import { scoreLocalRagChunks, type LocalRagScoredChunk } from './localRagScoring';
import { rankLocalEmbeddingChunksByCosine, type LocalEmbeddingProfile } from './localEmbeddingIndex';
import { readLocalEmbeddingModelState } from './localEmbeddingModelManager';
import type { RagInlineHit } from '../types/rag';
import type { LocalVectorChunk } from './vectorStore';

// P2-2：端侧最低分兜底——off-topic 段落（语义远 + 词面少）返回 []，避免强行回 topK 造成假关联。
// 端侧最终分是 RRF 相对排名分（范围小、不适合绝对阈值），故用「语义 cosine 或 词面重叠」任一达下限判定相关。
const MIN_LOCAL_VECTOR_SCORE = 0.2; // hybrid：cosine 语义相关下限（与云端对称）
const MIN_LOCAL_VECTOR_ONLY_SCORE = 0.65; // 低词面锚点时，只有高置信语义命中才展示
const MIN_LOCAL_OVERLAP_SCORE = 0.1; // 纯词面：query 词重叠率下限
const MIN_LOCAL_SEMANTIC_ANCHOR_OVERLAP_SCORE = 0.12; // 排除泛词后的内容锚点占比

const isLocallyRelevant = (item: LocalRagScoredChunk): boolean => {
  const hasLexicalOverlap = item.overlapScore >= MIN_LOCAL_OVERLAP_SCORE;
  if (hasLexicalOverlap) {
    return true;
  }

  if (item.vectorScore === null || item.vectorScore < MIN_LOCAL_VECTOR_SCORE) {
    return false;
  }

  return (
    item.vectorScore >= MIN_LOCAL_VECTOR_ONLY_SCORE ||
    item.semanticAnchorOverlapScore >= MIN_LOCAL_SEMANTIC_ANCHOR_OVERLAP_SCORE
  );
};

const DEFAULT_MAX_PER_DOC = 2;

export type RetrieveLocalRagOptions = {
  topK?: number;
  excludeDocId?: string;
  scopeDocIds?: string[];
  maxPerDoc?: number;
  queryEmbedding?: number[];
  embeddingProfile?: LocalEmbeddingProfile;
};

type CurrentDocumentRagParagraph = {
  id: string;
  text: string;
};

type RetrieveCurrentDocumentRagOptions = {
  docId: string;
  activeParagraphId: string;
  paragraphs: CurrentDocumentRagParagraph[];
  topK?: number;
};

export const retrieveLocalRagHits = (
  currentText: string,
  options?: RetrieveLocalRagOptions,
): RagInlineHit[] => {
  const topK = Math.max(1, options?.topK || 3);
  const excludeDocId = options?.excludeDocId?.trim() || undefined;
  const maxPerDoc =
    options?.maxPerDoc === undefined
      ? DEFAULT_MAX_PER_DOC
      : options.maxPerDoc <= 0 || !Number.isFinite(options.maxPerDoc)
        ? Number.POSITIVE_INFINITY
        : Math.max(1, Math.floor(options.maxPerDoc));
  let allowedDocIds: Set<string> | null = null;
  if (options?.scopeDocIds !== undefined) {
    allowedDocIds = new Set(
      options.scopeDocIds
        .map((id) => id.trim())
        .filter((id) => id.length > 0 && id !== excludeDocId),
    );
    if (allowedDocIds.size === 0) {
      return [];
    }
  }
  const snapshot = readLocalVectorStore();
  if (!snapshot || snapshot.chunks.length === 0) {
    return [];
  }

  const candidateChunks = snapshot.chunks.filter((chunk) => {
    if (excludeDocId && chunk.docId === excludeDocId) {
      return false;
    }
    if (allowedDocIds !== null && !allowedDocIds.has(chunk.docId)) {
      return false;
    }
    return true;
  });
  if (candidateChunks.length === 0) {
    return [];
  }
  const modelState = readLocalEmbeddingModelState({ profile: options?.embeddingProfile });
  const vectorRanks =
    modelState.runtimeMode === 'hybrid_available' && Array.isArray(options?.queryEmbedding)
      ? rankLocalEmbeddingChunksByCosine(options.queryEmbedding, candidateChunks, modelState.profile)
          .filter((item) => Number.isFinite(item.vectorScore) && item.vectorScore > 0)
          .map((item) => ({
            chunkId: item.chunk.chunkId,
            vectorScore: item.vectorScore,
            vectorRank: item.vectorRank,
          }))
      : [];
  const scored = scoreLocalRagChunks(currentText, candidateChunks, { vectorRanks })
    .filter(isLocallyRelevant)
    .map((item) => {
      return {
        doc_id: item.chunk.docId,
        chunk_id: item.chunk.chunkId,
        content: item.chunk.content,
        score: item.score,
        embedding_score: item.vectorScore ?? item.bm25Score,
        rag_hit_source: item.vectorRank > 0 ? 'on_device_vector' : 'bm25_local',
        section_title: item.chunk.sectionTitle || null,
        content_type: item.chunk.contentType || null,
        source_origin:
          item.chunk.sourceOrigin ??
          (item.chunk.contentType === 'learning_memory' ||
          item.chunk.contentType === 'handwritten_index_card' ||
          item.chunk.docId.startsWith('memory:')
            ? 'user_note'
            : 'original_doc'),
        ...(item.chunk.stableParagraphId ? { stable_paragraph_id: item.chunk.stableParagraphId } : {}),
        ...(typeof item.chunk.pageIndex === 'number' && Number.isFinite(item.chunk.pageIndex)
          ? { page_index: item.chunk.pageIndex }
          : {}),
      } satisfies RagInlineHit;
    });

  const topHits: RagInlineHit[] = [];
  const perDocCount = new Map<string, number>();
  for (const hit of scored) {
    const seen = perDocCount.get(hit.doc_id) || 0;
    if (seen >= maxPerDoc) {
      continue;
    }
    topHits.push(hit);
    perDocCount.set(hit.doc_id, seen + 1);
    if (topHits.length >= topK) {
      break;
    }
  }
  const touchedDocIds = new Set(topHits.map((item) => item.doc_id));
  for (const docId of touchedDocIds) {
    markVectorDocAccessed(docId);
  }

  return topHits;
};

export const retrieveCurrentDocumentRagHits = (
  currentText: string,
  options: RetrieveCurrentDocumentRagOptions,
): RagInlineHit[] => {
  const topK = Math.max(1, options.topK || 3);
  const chunks: LocalVectorChunk[] = options.paragraphs
    .map((paragraph, index) => ({
      chunkId: `current-doc:${paragraph.id}`,
      docId: options.docId,
      content: paragraph.text,
      chunkIndex: index,
      sectionTitle: '当前文章上下文',
      contentType: 'current_document_context',
    }))
    .filter((chunk) => chunk.content.trim() && chunk.chunkId !== `current-doc:${options.activeParagraphId}`);

  return scoreLocalRagChunks(currentText, chunks)
    .filter(isLocallyRelevant)
    .slice(0, topK)
    .map((item) => ({
      doc_id: item.chunk.docId,
      chunk_id: item.chunk.chunkId,
      content: item.chunk.content,
      score: item.score,
      embedding_score: item.bm25Score,
      rag_hit_source: 'bm25_local',
      section_title: item.chunk.sectionTitle || null,
      content_type: item.chunk.contentType || null,
    }));
};
