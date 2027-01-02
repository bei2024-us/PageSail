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

let activeVectorSyncGeneration = 0;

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
  const startedGeneration = activeVectorSyncGeneration;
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
  let stagedChunks: VectorSyncDeltaResponse['chunks'] = [];
  let stagingFullSync = false;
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
      stagedChunks = [];
      stagingFullSync = false;
      activePageVersion = undefined;
      if (previousMeta) previousMeta.isComplete = false;
      if (++versionRestarts > 3) {
        throw new Error('索引同步期间云端内容有更新，请稍后再试');
      }
      continue;
    }
    activePageVersion = response.server_version;

    const isUnchangedCompleteSnapshot =
      !cursor &&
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
      if (!snapshot || (snapshot.version && snapshot.version !== response.server_version)) {
        // Metadata claimed completion but the local payload is absent or stale.
        // Restart without last_version so the server returns a real full snapshot.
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

    if (!targeted && !cursor && response.is_full_sync && response.has_more) {
      stagingFullSync = true;
    }
    if (targeted || stagingFullSync) {
      stagedChunks.push(...response.chunks);
      synced += response.returned_count ?? response.chunks.length;
      cursor = response.next_cursor || undefined;
      if (response.has_more) {
        if (!cursor) throw new Error('索引同步响应不完整，请稍后再试');
        options?.onProgress?.({
          batch,
          synced,
          total: targeted ? synced + 1 : response.total_vectors,
          retained: localSnapshot?.chunks.length ?? 0,
        });
        continue;
      }
      const completeResponse = {
        ...response,
        chunks: stagedChunks,
        returned_count: stagedChunks.length,
        has_more: false,
        next_cursor: null,
        is_full_sync: !targeted,
      };
      if (!targeted && activeVectorSyncGeneration !== startedGeneration) {
        // A newer targeted sync already committed while this full sync was in flight.
        snapshot = readLocalVectorStore() ?? localSnapshot;
        lastResponse = completeResponse;
        break;
      }
      snapshot = applyVectorSyncDelta(completeResponse, {
        excludedDocIds: options?.excludedDocIds ?? getEvictedVectorDocIds(),
        replacedDocIds: options?.docIds,
      }).snapshot;
      const persistResult = await ensureLocalVectorStorePersisted();
      if (targeted && persistResult.ok) {
        activeVectorSyncGeneration += 1;
      }
      lastResponse = completeResponse;
      saveVectorSyncFromDelta(completeResponse, {
        syncedChunkCount: targeted ? 0 : synced,
        retainedChunkCount: snapshot.chunks.length,
        isComplete: !targeted && persistResult.ok,
        lastCursor: null,
      });
      options?.onProgress?.({ batch, synced, total: synced, retained: snapshot.chunks.length });
      break;
    }

    if (!targeted && activeVectorSyncGeneration !== startedGeneration) {
      snapshot = readLocalVectorStore() ?? localSnapshot;
      lastResponse = response;
      break;
    }
    const applied = applyVectorSyncDelta(response, {
      excludedDocIds: options?.excludedDocIds ?? getEvictedVectorDocIds(),
      appendFullSyncPage: Boolean(cursor),
    });
    snapshot = applied.snapshot;
    // Persist the page before advancing the resumable cursor. A force-stop can
    // replay a page, but must never skip one that existed only in memory.
    const persistResult = await ensureLocalVectorStorePersisted();
    synced += response.returned_count ?? response.chunks.length;
    cursor = response.next_cursor || undefined;
    lastResponse = response;
    saveVectorSyncFromDelta(response, {
      syncedChunkCount: synced,
      retainedChunkCount: snapshot.chunks.length,
      isComplete: !response.has_more && persistResult.ok,
      lastCursor: persistResult.ok ? (cursor || null) : (previousMeta?.lastCursor || null),
    });
    options?.onProgress?.({
      batch,
      synced,
      total: response.total_vectors,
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
