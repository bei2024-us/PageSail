/**
 * 端侧 embedding 回填（P0-4，由 App 调用）。
 *
 * 模型 ready 后，对本地 chunk 中「缺向量 / 版本或维度不符」的项批量调 `embedTexts` 编码，
 * 再 `updateLocalVectorChunkEmbeddings` 写回，使 `retrieveLocalRagHits` 能算出
 * `on_device_vector`。该过程可能较重，需由 UI 显式触发或在小批次中执行。
 *
 * chunk 文本拼法与 `eval_real_local_hybrid.ts` / 桌面原型一致（section + contentType + content），
 * 保证回填向量与评测脚本同构。
 */
import { getLocalEmbeddingRebuildChunks, inspectLocalEmbeddingIndex } from './localEmbeddingIndex';
import { readLocalEmbeddingModelState } from './localEmbeddingModelManager';
import { embedTexts } from './localEmbeddingRuntime';
import {
  ensureLocalVectorStoreHydrated,
  readLocalVectorStore,
  updateLocalVectorChunkEmbeddings,
  type LocalVectorChunk,
} from './vectorStore';

export type LocalEmbeddingBackfillResult = {
  rebuilt: number;
  totalChunks: number;
  readyChunks: number;
  rebuildChunks: number;
  skipped: 'model_not_ready' | 'no_chunks' | null;
};

export type LocalEmbeddingBackfillProgress = {
  rebuilt: number;
  totalChunks: number;
  readyChunks: number;
  rebuildChunks: number;
  batch: number;
  batchCount: number;
};

const DEFAULT_BACKFILL_BATCH_SIZE = 4;

const chunkEmbeddingText = (chunk: LocalVectorChunk): string =>
  [chunk.sectionTitle, chunk.contentType, chunk.content].filter(Boolean).join('\n');

const yieldToMainThread = (): Promise<void> =>
  new Promise((resolve) => {
    if (typeof window === 'undefined') {
      resolve();
      return;
    }
    window.setTimeout(resolve, 0);
  });

const createAbortError = (): Error =>
  typeof DOMException !== 'undefined'
    ? new DOMException('Local embedding backfill aborted', 'AbortError')
    : new Error('Local embedding backfill aborted');

const throwIfAborted = (signal?: AbortSignal): void => {
  if (signal?.aborted) {
    throw createAbortError();
  }
};

/**
 * 回填本地 chunk 的端侧 embedding。模型未 ready 或无 chunk 时安全跳过（不抛错）。
 * 返回本次回填数量与总 chunk 数，便于 UI 提示。
 */
export const backfillLocalEmbeddings = async (
  options?: {
    batchSize?: number;
    onProgress?: (progress: LocalEmbeddingBackfillProgress) => void;
    /** Test seam; production always uses the Transformers runtime. */
    embedTextsFn?: typeof embedTexts;
    /** Test seam; production yields with setTimeout(0). */
    yieldAfterBatch?: () => Promise<void>;
    signal?: AbortSignal;
  },
): Promise<LocalEmbeddingBackfillResult> => {
  throwIfAborted(options?.signal);
  const state = readLocalEmbeddingModelState();
  if (state.runtimeMode !== 'hybrid_available') {
    return { rebuilt: 0, totalChunks: 0, readyChunks: 0, rebuildChunks: 0, skipped: 'model_not_ready' };
  }

  await ensureLocalVectorStoreHydrated();
  throwIfAborted(options?.signal);
  const snapshot = readLocalVectorStore();
  if (!snapshot || snapshot.chunks.length === 0) {
    return { rebuilt: 0, totalChunks: 0, readyChunks: 0, rebuildChunks: 0, skipped: 'no_chunks' };
  }

  const profile = state.profile;
  const initialIndex = inspectLocalEmbeddingIndex(snapshot.chunks, profile);
  const pending = getLocalEmbeddingRebuildChunks(snapshot.chunks, profile);
  if (pending.length === 0) {
    return {
      rebuilt: 0,
      totalChunks: initialIndex.totalChunks,
      readyChunks: initialIndex.readyChunks,
      rebuildChunks: initialIndex.rebuildChunks,
      skipped: null,
    };
  }

  const batchSize = Math.max(1, options?.batchSize ?? DEFAULT_BACKFILL_BATCH_SIZE);
  const batchCount = Math.ceil(pending.length / batchSize);
  const encode = options?.embedTextsFn ?? embedTexts;
  const waitForUi = options?.yieldAfterBatch ?? yieldToMainThread;
  let rebuilt = 0;
  let batchIndex = 0;
  for (let start = 0; start < pending.length; start += batchSize) {
    throwIfAborted(options?.signal);
    batchIndex += 1;
    const batch = pending.slice(start, start + batchSize);
    const vectors = await encode(batch.map(chunkEmbeddingText), { allowRemoteDownload: false });
    throwIfAborted(options?.signal);
    const updates = batch
      .map((chunk, index) => ({ chunk, embedding: vectors[index] }))
      .filter(
        (item): item is { chunk: LocalVectorChunk; embedding: number[] } =>
          Array.isArray(item.embedding) && item.embedding.length === profile.embeddingDim,
      )
      .map((item) => ({
        chunkId: item.chunk.chunkId,
        embedding: item.embedding,
        embeddingModel: profile.embeddingModel,
        embeddingVersion: profile.embeddingVersion,
      }));
    if (updates.length > 0) {
      updateLocalVectorChunkEmbeddings(updates);
      rebuilt += updates.length;
    }
    const latestSnapshot = readLocalVectorStore() || snapshot;
    const latestIndex = inspectLocalEmbeddingIndex(latestSnapshot.chunks, profile);
    options?.onProgress?.({
      rebuilt,
      totalChunks: latestIndex.totalChunks,
      readyChunks: latestIndex.readyChunks,
      rebuildChunks: latestIndex.rebuildChunks,
      batch: batchIndex,
      batchCount,
    });
    throwIfAborted(options?.signal);
    if (start + batchSize < pending.length) {
      await waitForUi();
    }
  }

  const finalSnapshot = readLocalVectorStore() || snapshot;
  const finalIndex = inspectLocalEmbeddingIndex(finalSnapshot.chunks, profile);
  return {
    rebuilt,
    totalChunks: finalIndex.totalChunks,
    readyChunks: finalIndex.readyChunks,
    rebuildChunks: finalIndex.rebuildChunks,
    skipped: null,
  };
};
