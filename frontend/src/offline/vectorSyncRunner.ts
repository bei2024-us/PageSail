import { pullVectorSyncDelta } from '../api/rag';
import type { VectorSyncDeltaResponse } from '../types/rag';
import { getEvictedVectorDocIds } from './vectorRestoreCenter';
import {
  applyVectorSyncDelta,
  ensureLocalVectorStoreHydrated,
  ensureLocalVectorStorePersisted,
  readLocalVectorStore,
  type LocalVectorStoreSnapshot,
} from './vectorStore';
import { readLocalVectorSyncMeta, saveVectorSyncFromDelta } from './vectorSync';

export type VectorSyncProgress = {
  batch: number;
  synced: number;
  total: number;
  retained: number;
};

export const syncAllVectorDeltaPages = async (options?: {
  docIds?: string[];
  excludedDocIds?: string[];
  onProgress?: (progress: VectorSyncProgress) => void;
  /** Test seam; production always uses the API client. */
  pullPage?: typeof pullVectorSyncDelta;
}): Promise<{
  lastResponse: VectorSyncDeltaResponse;
  snapshot: LocalVectorStoreSnapshot;
  syncedCount: number;
  retainedCount: number;
  batchCount: number;
}> => {
  await ensureLocalVectorStoreHydrated();
  const previousMeta = readLocalVectorSyncMeta();
  const pullPage = options?.pullPage ?? pullVectorSyncDelta;
  const targeted = Boolean(options?.docIds?.length);
  const localSnapshot = readLocalVectorStore();
  let cursor =
    !targeted &&
    previousMeta &&
    !previousMeta.isComplete &&
    localSnapshot?.version === previousMeta.version
      ? previousMeta.lastCursor || undefined
      : undefined;
  let batch = 0;
  let versionRestarts = 0;
  let activePageVersion = cursor ? previousMeta?.version : undefined;
  let targetedChunks: VectorSyncDeltaResponse['chunks'] = [];
  let synced = cursor ? previousMeta?.syncedChunkCount || 0 : 0;
  let snapshot: LocalVectorStoreSnapshot | null = null;
  let lastResponse: VectorSyncDeltaResponse | null = null;

  while (true) {
    const response = await pullPage({
      ...(targeted ? { doc_ids: options?.docIds } : {}),
      ...(!targeted && !cursor && previousMeta?.isComplete && previousMeta.version
        ? { last_version: previousMeta.version }
        : {}),
      ...(cursor ? { cursor } : {}),
      limit: 500,
    });
    batch += 1;

    if (
      cursor &&
      activePageVersion &&
      response.server_version !== activePageVersion
    ) {
      // An offset cursor only belongs to the version that produced it. If the
      // server changed while the app was interrupted, restart from page one.
      cursor = undefined;
      synced = 0;
      batch = 0;
      targetedChunks = [];
      activePageVersion = undefined;
      if (previousMeta) previousMeta.isComplete = false;
      if (++versionRestarts > 3) {
        throw new Error('向量同步期间服务端版本持续变化，请稍后重试');
      }
      continue;
    }
    activePageVersion = response.server_version;

    const isUnchangedCompleteSnapshot =
      !targeted &&
      !response.is_full_sync &&
      !response.chunks.length &&
      !response.has_more &&
      previousMeta?.isComplete &&
      previousMeta.version === response.server_version;

    if (isUnchangedCompleteSnapshot) {
      snapshot = readLocalVectorStore();
      if (!snapshot && response.total_vectors === 0) {
        snapshot = applyVectorSyncDelta({ ...response, is_full_sync: true }).snapshot;
        await ensureLocalVectorStorePersisted();
      }
      if (!snapshot) {
        // Metadata claimed completion but the local payload is absent. Restart
        // without last_version so the server returns a real full snapshot.
        cursor = undefined;
        synced = 0;
        batch = 0;
        previousMeta.isComplete = false;
        continue;
      }
      lastResponse = response;
      saveVectorSyncFromDelta(response, {
        syncedChunkCount: response.total_vectors,
        retainedChunkCount: snapshot.chunks.length,
        isComplete: true,
        lastCursor: null,
      });
      break;
    }

    if (targeted) {
      targetedChunks.push(...response.chunks);
      synced += response.returned_count ?? response.chunks.length;
      cursor = response.next_cursor || undefined;
      if (response.has_more && cursor) {
        options?.onProgress?.({ batch, synced, total: synced + 1, retained: localSnapshot?.chunks.length ?? 0 });
        continue;
      }
      const completeResponse = {
        ...response,
        chunks: targetedChunks,
        returned_count: targetedChunks.length,
        has_more: false,
        next_cursor: null,
        is_full_sync: false,
      };
      snapshot = applyVectorSyncDelta(completeResponse, {
        excludedDocIds: options?.excludedDocIds ?? getEvictedVectorDocIds(),
        replacedDocIds: options?.docIds,
      }).snapshot;
      await ensureLocalVectorStorePersisted();
      lastResponse = completeResponse;
      saveVectorSyncFromDelta(completeResponse, {
        syncedChunkCount: 0,
        retainedChunkCount: snapshot.chunks.length,
        isComplete: false,
        lastCursor: null,
      });
      options?.onProgress?.({ batch, synced, total: synced, retained: snapshot.chunks.length });
      break;
    }

    const applied = applyVectorSyncDelta(response, {
      excludedDocIds: options?.excludedDocIds ?? getEvictedVectorDocIds(),
      appendFullSyncPage: Boolean(cursor),
    });
    snapshot = applied.snapshot;
    // Persist the page before advancing the resumable cursor. A force-stop can
    // replay a page, but must never skip one that existed only in memory.
    await ensureLocalVectorStorePersisted();
    synced += response.returned_count ?? response.chunks.length;
    cursor = response.next_cursor || undefined;
    lastResponse = response;
    saveVectorSyncFromDelta(response, {
      syncedChunkCount: targeted ? 0 : synced,
      retainedChunkCount: snapshot.chunks.length,
      // A targeted refresh does not prove the rest of the server snapshot is
      // current. Force the next global sync to start a full paginated pass.
      isComplete: targeted ? false : !response.has_more,
      lastCursor: targeted ? null : cursor || null,
    });
    options?.onProgress?.({
      batch,
      synced,
      total: targeted ? synced + (response.has_more ? 1 : 0) : response.total_vectors,
      retained: snapshot.chunks.length,
    });
    if (!lastResponse.has_more || !cursor) {
      break;
    }
  }

  if (!lastResponse || !snapshot) {
    throw new Error('Vector sync returned no snapshot');
  }
  return {
    lastResponse,
    snapshot,
    syncedCount: synced,
    retainedCount: snapshot.chunks.length,
    batchCount: batch,
  };
};
