import type { SourceOrigin, VectorChunkItem, VectorSyncDeltaResponse } from '../types/rag';
import type { DocumentItem } from '../types/document';
import { getOrCreateDeviceUUID } from '../utils/device';
import { DOCUMENT_CACHE_KEY, findCachedDocumentById, readCachedDocuments } from './documentRepository';
import { evictVectorDocs } from './vectorRestoreCenter';
import { formatReadableVectorDocTitle } from '../lib/documentTitle';
import {
  canUseIndexedDbJsonStore,
  deleteIndexedDbJsonRecord,
  getIndexedDbJsonRecord,
  putIndexedDbJsonRecord,
} from './indexedDbJsonStore';

// Despite the historical "vector" name, this store primarily persists synced
// text chunks. Optional on-device embedding fields are local-only metadata and
// must not be mixed with cloud embeddings from the server collection.
const VECTOR_STORE_KEY = 'readverse.offline.vector-store.v1';
const VECTOR_DOC_ACCESS_WRITE_INTERVAL_MS = 60_000;
const LOCAL_VECTOR_STORE_MAX_CHUNKS = 2500;
const LOCAL_VECTOR_STORE_MAX_BYTES = 3_500_000;

export type LocalVectorChunk = {
  chunkId: string;
  docId: string;
  content: string;
  chunkIndex: number;
  sourceUrl?: string | null;
  sectionTitle?: string | null;
  contentType?: string | null;
  sourceOrigin?: SourceOrigin | null;
  stableParagraphId?: string | null;
  pageIndex?: number | null;
  parseStatus?: string | null;
  qualityStatus?: string | null;
  qualityReasonCode?: string | null;
  ragStatus?: string | null;
  docTitle?: string | null;
  lastAccessedAt?: string | null;
  embedding?: number[] | null;
  embeddingModel?: string | null;
  embeddingDim?: number | null;
  embeddingVersion?: string | null;
};

export type LocalVectorStoreSnapshot = {
  deviceUuid: string;
  version: string;
  collectionName: string;
  updatedAt: string;
  chunks: LocalVectorChunk[];
};

export type LocalVectorDocSummary = {
  docId: string;
  title: string;
  chunkCount: number;
  lastAccessedAt: string | null;
  sourceUrl?: string | null;
};

export type LocalVectorChunkEmbeddingUpdate = {
  chunkId: string;
  embedding: number[];
  embeddingModel: string;
  embeddingVersion: string;
};

type ApplyVectorSyncOptions = {
  excludedDocIds?: string[];
  /** Doc ids whose server-side chunks were rebuilt; local chunks missing from the delta are dropped. */
  replacedDocIds?: string[];
  /** Subsequent pages of one full sync append to the first page instead of replacing it. */
  appendFullSyncPage?: boolean;
};

type CachedDocumentMap = Map<string, DocumentItem>;

type VectorStoreReadCache = {
  storeKey: string;
  storeRaw: string;
  documentRaw: string | null;
  snapshot: LocalVectorStoreSnapshot;
};

type LocalVectorStoreManifest = Omit<LocalVectorStoreSnapshot, 'chunks'> & {
  storageBackend: 'indexedDB';
  writeState: 'pending' | 'ready';
  chunkCount: number;
  chunks: [];
};

let vectorStoreReadCache: VectorStoreReadCache | null = null;
let vectorStoreHydrationPromise: Promise<LocalVectorStoreSnapshot | null> | null = null;
let vectorStorePersistencePromise: Promise<void> = Promise.resolve();
const vectorDocAccessWriteCache = new Map<string, number>();
let vectorDocAccessWritePending = false;

const scheduleIdleWrite = (task: () => void): void => {
  if (typeof window !== 'undefined' && 'requestIdleCallback' in window) {
    window.requestIdleCallback(() => task(), { timeout: 5000 });
  } else {
    setTimeout(task, 0);
  }
};

export type LocalVectorAdmissionReason =
  | 'ready'
  | 'empty_content'
  | 'parse_not_ready'
  | 'quality_degraded'
  | 'rag_not_ready';

export type LocalVectorAdmissionDecision = {
  admitted: boolean;
  reason: LocalVectorAdmissionReason;
};

const buildScopedStoreKey = (deviceUuid?: string): string => {
  const resolved = deviceUuid || getOrCreateDeviceUUID();
  return `${VECTOR_STORE_KEY}:${resolved}`;
};

const buildIndexedDbStoreKey = (deviceUuid?: string): string => `${buildScopedStoreKey(deviceUuid)}:full`;

const readDocumentCacheRaw = (): string | null => {
  if (typeof window === 'undefined') {
    return null;
  }
  return window.localStorage.getItem(DOCUMENT_CACHE_KEY);
};

const clearVectorStoreReadCache = (): void => {
  vectorStoreReadCache = null;
};

const buildDocAccessCacheKey = (docId: string): string => `${buildScopedStoreKey()}:${docId}`;

const buildCachedDocumentMap = (): CachedDocumentMap =>
  new Map(readCachedDocuments().map((document) => [document.id, document]));

const resolveCachedDocument = (docId: string, cachedDocuments?: CachedDocumentMap): DocumentItem | null => {
  if (cachedDocuments) {
    return cachedDocuments.get(docId) || null;
  }
  return findCachedDocumentById(docId);
};

const resolveChunkDocTitle = (docId: string, cachedDocuments?: CachedDocumentMap): string | null => {
  const cached = resolveCachedDocument(docId, cachedDocuments);
  return cached?.title || null;
};

const normalizeStatus = (value: string | null | undefined): string => value?.trim().toLowerCase() || '';

const inspectAdmissionFields = ({
  content,
  parseStatus,
  qualityStatus,
  ragStatus,
}: {
  content: string;
  parseStatus?: string | null;
  qualityStatus?: string | null;
  ragStatus?: string | null;
}): LocalVectorAdmissionDecision => {
  if (content.trim().length === 0) {
    return { admitted: false, reason: 'empty_content' };
  }

  const normalizedParseStatus = normalizeStatus(parseStatus);
  if (normalizedParseStatus && normalizedParseStatus !== 'ready') {
    return { admitted: false, reason: 'parse_not_ready' };
  }

  const normalizedQualityStatus = normalizeStatus(qualityStatus);
  if (normalizedQualityStatus && normalizedQualityStatus !== 'ready') {
    return { admitted: false, reason: 'quality_degraded' };
  }

  const normalizedRagStatus = normalizeStatus(ragStatus);
  if (normalizedRagStatus && normalizedRagStatus !== 'ready') {
    return { admitted: false, reason: 'rag_not_ready' };
  }

  return { admitted: true, reason: 'ready' };
};

const inspectVectorChunkAdmissionWithCache = (
  item: VectorChunkItem,
  cachedDocuments?: CachedDocumentMap,
): LocalVectorAdmissionDecision => {
  const cached = resolveCachedDocument(item.doc_id, cachedDocuments);
  return inspectAdmissionFields({
    content: item.content,
    parseStatus: item.parse_status ?? cached?.parse_status,
    qualityStatus: item.quality_status ?? cached?.quality_status,
    ragStatus: item.rag_status ?? cached?.rag_status,
  });
};

export const inspectVectorChunkAdmission = (item: VectorChunkItem): LocalVectorAdmissionDecision =>
  inspectVectorChunkAdmissionWithCache(item);

const inspectLocalChunkAdmission = (
  chunk: LocalVectorChunk,
  cachedDocuments?: CachedDocumentMap,
): LocalVectorAdmissionDecision => {
  const cached = resolveCachedDocument(chunk.docId, cachedDocuments);
  return inspectAdmissionFields({
    content: chunk.content,
    parseStatus: chunk.parseStatus ?? cached?.parse_status,
    qualityStatus: chunk.qualityStatus ?? cached?.quality_status,
    ragStatus: chunk.ragStatus ?? cached?.rag_status,
  });
};

const hasLocalAdmissionStatusHints = (chunk: LocalVectorChunk): boolean =>
  Boolean(normalizeStatus(chunk.parseStatus) || normalizeStatus(chunk.qualityStatus) || normalizeStatus(chunk.ragStatus));

const normalizeOptionalStatus = (value: string | null | undefined): string | undefined => {
  const normalized = value?.trim();
  return normalized ? normalized : undefined;
};

const withAdmissionMetadata = (
  chunk: LocalVectorChunk,
  fields: {
    parseStatus?: string | null;
    qualityStatus?: string | null;
    qualityReasonCode?: string | null;
    ragStatus?: string | null;
  },
): LocalVectorChunk => {
  const parseStatus = normalizeOptionalStatus(fields.parseStatus);
  const qualityStatus = normalizeOptionalStatus(fields.qualityStatus);
  const qualityReasonCode = normalizeOptionalStatus(fields.qualityReasonCode);
  const ragStatus = normalizeOptionalStatus(fields.ragStatus);
  if (!parseStatus && !qualityStatus && !qualityReasonCode && !ragStatus) {
    return chunk;
  }
  return {
    ...chunk,
    ...(parseStatus ? { parseStatus } : {}),
    ...(qualityStatus ? { qualityStatus } : {}),
    ...(qualityReasonCode ? { qualityReasonCode } : {}),
    ...(ragStatus ? { ragStatus } : {}),
  };
};

const withAnchorMetadata = (
  chunk: LocalVectorChunk,
  fields: {
    stableParagraphId?: string | null;
    pageIndex?: number | null;
  },
): LocalVectorChunk => {
  const stableParagraphId = normalizeOptionalStatus(fields.stableParagraphId);
  const pageIndex =
    typeof fields.pageIndex === 'number' && Number.isFinite(fields.pageIndex) && fields.pageIndex >= 0
      ? Math.floor(fields.pageIndex)
      : undefined;
  if (stableParagraphId === undefined && pageIndex === undefined) {
    return chunk;
  }
  return {
    ...chunk,
    ...(stableParagraphId !== undefined ? { stableParagraphId } : {}),
    ...(pageIndex !== undefined ? { pageIndex } : {}),
  };
};

const normalizeSourceOrigin = (value: unknown): SourceOrigin | null => {
  if (value === 'original_doc' || value === 'user_note' || value === 'ai_verified_note') {
    return value;
  }
  return null;
};

const toLocalChunk = (item: VectorChunkItem, cachedDocuments?: CachedDocumentMap): LocalVectorChunk =>
  withAnchorMetadata(
    withAdmissionMetadata(
      {
        chunkId: item.chunk_id,
        docId: item.doc_id,
        content: item.content,
        chunkIndex: item.chunk_index,
        sourceUrl: item.source_url || null,
        sectionTitle: item.section_title || null,
        contentType: item.content_type || null,
        sourceOrigin: normalizeSourceOrigin(item.source_origin),
        docTitle: resolveChunkDocTitle(item.doc_id, cachedDocuments),
        lastAccessedAt: null,
        embedding: null,
        embeddingModel: null,
        embeddingDim: null,
        embeddingVersion: null,
      },
      {
        parseStatus: item.parse_status,
        qualityStatus: item.quality_status,
        qualityReasonCode: item.quality_reason_code,
        ragStatus: item.rag_status,
      },
    ),
    {
      stableParagraphId: item.stable_paragraph_id,
      pageIndex: item.page_index,
    },
  );

const emptyEmbeddingFields = (): Pick<
  LocalVectorChunk,
  'embedding' | 'embeddingModel' | 'embeddingDim' | 'embeddingVersion'
> => ({
  embedding: null,
  embeddingModel: null,
  embeddingDim: null,
  embeddingVersion: null,
});

const normalizeEmbeddingFields = (
  chunk: Partial<LocalVectorChunk>,
): Pick<LocalVectorChunk, 'embedding' | 'embeddingModel' | 'embeddingDim' | 'embeddingVersion'> => {
  if (
    !Array.isArray(chunk.embedding) ||
    chunk.embedding.length === 0 ||
    typeof chunk.embeddingModel !== 'string' ||
    chunk.embeddingModel.trim().length === 0 ||
    typeof chunk.embeddingVersion !== 'string' ||
    chunk.embeddingVersion.trim().length === 0
  ) {
    return emptyEmbeddingFields();
  }

  const embedding = chunk.embedding.filter((value) => Number.isFinite(value));
  const embeddingDim = typeof chunk.embeddingDim === 'number' ? chunk.embeddingDim : embedding.length;
  if (embedding.length !== chunk.embedding.length || embeddingDim !== embedding.length) {
    return emptyEmbeddingFields();
  }

  return {
    embedding: [...embedding],
    embeddingModel: chunk.embeddingModel,
    embeddingDim,
    embeddingVersion: chunk.embeddingVersion,
  };
};

const normalizeChunk = (value: unknown, cachedDocuments?: CachedDocumentMap): LocalVectorChunk | null => {
  if (!value || typeof value !== 'object') {
    return null;
  }
  const chunk = value as Partial<LocalVectorChunk>;
  if (
    typeof chunk.chunkId !== 'string' ||
    typeof chunk.docId !== 'string' ||
    typeof chunk.content !== 'string' ||
    typeof chunk.chunkIndex !== 'number'
  ) {
    return null;
  }
  return withAnchorMetadata(
    withAdmissionMetadata(
      {
        chunkId: chunk.chunkId,
        docId: chunk.docId,
        content: chunk.content,
        chunkIndex: chunk.chunkIndex,
        sourceUrl: chunk.sourceUrl || null,
        sectionTitle: chunk.sectionTitle || null,
        contentType: chunk.contentType || null,
        sourceOrigin: normalizeSourceOrigin(chunk.sourceOrigin),
        docTitle: chunk.docTitle || resolveChunkDocTitle(chunk.docId, cachedDocuments),
        lastAccessedAt: chunk.lastAccessedAt || null,
        ...normalizeEmbeddingFields(chunk),
      },
      {
        parseStatus: chunk.parseStatus,
        qualityStatus: chunk.qualityStatus,
        qualityReasonCode: chunk.qualityReasonCode,
        ragStatus: chunk.ragStatus,
      },
    ),
    {
      stableParagraphId: chunk.stableParagraphId,
      pageIndex: chunk.pageIndex,
    },
  );
};

const canReuseLocalEmbedding = (previous: LocalVectorChunk, next: LocalVectorChunk): boolean =>
  previous.content === next.content &&
  (previous.sectionTitle || null) === (next.sectionTitle || null) &&
  (previous.contentType || null) === (next.contentType || null) &&
  (previous.sourceOrigin || null) === (next.sourceOrigin || null);

const getReusableEmbeddingFields = (
  previous: LocalVectorChunk,
  next: LocalVectorChunk,
): Pick<LocalVectorChunk, 'embedding' | 'embeddingModel' | 'embeddingDim' | 'embeddingVersion'> =>
  canReuseLocalEmbedding(previous, next) ? normalizeEmbeddingFields(previous) : emptyEmbeddingFields();

const sortChunks = (chunks: LocalVectorChunk[]): LocalVectorChunk[] =>
  [...chunks].sort((a, b) => {
    if (a.docId !== b.docId) {
      return a.docId.localeCompare(b.docId);
    }
    return a.chunkIndex - b.chunkIndex;
  });

const measureStorageBytes = (value: string): number => new TextEncoder().encode(value).length;

const hasEmbeddingFields = (chunk: LocalVectorChunk): boolean =>
  Array.isArray(chunk.embedding) && chunk.embedding.length > 0;

const withoutEmbeddingFields = (chunk: LocalVectorChunk): LocalVectorChunk => ({
  ...chunk,
  ...emptyEmbeddingFields(),
});

const getChunkAccessSortKey = (chunk: LocalVectorChunk): number => {
  const accessMs = Date.parse(chunk.lastAccessedAt || '');
  return Number.isFinite(accessMs) ? accessMs : 0;
};

const getDocAccessSortKey = (chunks: LocalVectorChunk[]): number =>
  chunks.reduce((latest, chunk) => Math.max(latest, getChunkAccessSortKey(chunk)), 0);

const summarizeChunksByDoc = (chunks: LocalVectorChunk[]): LocalVectorDocSummary[] => {
  const grouped = new Map<string, LocalVectorDocSummary>();
  for (const chunk of chunks) {
    const title = formatReadableVectorDocTitle(
      chunk.docTitle || resolveChunkDocTitle(chunk.docId),
      chunk.sourceUrl,
    );
    const current = grouped.get(chunk.docId);
    if (!current) {
      grouped.set(chunk.docId, {
        docId: chunk.docId,
        title,
        chunkCount: 1,
        lastAccessedAt: chunk.lastAccessedAt || null,
        sourceUrl: chunk.sourceUrl || null,
      });
      continue;
    }
    grouped.set(chunk.docId, {
      ...current,
      chunkCount: current.chunkCount + 1,
      sourceUrl: current.sourceUrl || chunk.sourceUrl || null,
      lastAccessedAt:
        !current.lastAccessedAt || (chunk.lastAccessedAt && chunk.lastAccessedAt > current.lastAccessedAt)
          ? chunk.lastAccessedAt || current.lastAccessedAt
          : current.lastAccessedAt,
    });
  }
  return [...grouped.values()];
};

const pruneChunksToMaxCount = (
  chunks: LocalVectorChunk[],
  maxChunks = LOCAL_VECTOR_STORE_MAX_CHUNKS,
): { chunks: LocalVectorChunk[]; droppedChunks: LocalVectorChunk[] } => {
  if (chunks.length <= maxChunks) {
    return { chunks, droppedChunks: [] };
  }

  const grouped = new Map<string, LocalVectorChunk[]>();
  for (const chunk of chunks) {
    const group = grouped.get(chunk.docId) || [];
    group.push(chunk);
    grouped.set(chunk.docId, group);
  }

  const groups = [...grouped.values()].sort((a, b) => {
    const accessDelta = getDocAccessSortKey(b) - getDocAccessSortKey(a);
    if (accessDelta !== 0) {
      return accessDelta;
    }
    return a[0]?.docId.localeCompare(b[0]?.docId || '') || 0;
  });
  const kept: LocalVectorChunk[] = [];
  const dropped: LocalVectorChunk[] = [];

  for (const group of groups) {
    const sortedGroup = sortChunks(group);
    if (kept.length >= maxChunks) {
      dropped.push(...sortedGroup);
      continue;
    }
    const remaining = maxChunks - kept.length;
    if (sortedGroup.length <= remaining) {
      kept.push(...sortedGroup);
    } else {
      kept.push(...sortedGroup.slice(0, remaining));
      dropped.push(...sortedGroup.slice(remaining));
    }
  }

  return { chunks: sortChunks(kept), droppedChunks: dropped };
};

const serializeSnapshot = (snapshot: LocalVectorStoreSnapshot): string => JSON.stringify(snapshot);

const serializeIndexedDbManifest = (
  snapshot: LocalVectorStoreSnapshot,
  writeState: LocalVectorStoreManifest['writeState'] = 'ready',
): string =>
  JSON.stringify({
    deviceUuid: snapshot.deviceUuid,
    version: snapshot.version,
    collectionName: snapshot.collectionName,
    updatedAt: snapshot.updatedAt,
    storageBackend: 'indexedDB',
    writeState,
    chunkCount: snapshot.chunks.length,
    chunks: [],
  } satisfies LocalVectorStoreManifest);

const normalizeSnapshotPayload = (
  parsed: Partial<LocalVectorStoreSnapshot>,
  cachedDocuments: CachedDocumentMap,
): LocalVectorStoreSnapshot | null => {
  if (
    typeof parsed.deviceUuid !== 'string' ||
    typeof parsed.version !== 'string' ||
    typeof parsed.collectionName !== 'string' ||
    typeof parsed.updatedAt !== 'string' ||
    !Array.isArray(parsed.chunks)
  ) {
    return null;
  }

  const chunks = parsed.chunks
    .map((chunk) => normalizeChunk(chunk, cachedDocuments))
    .filter((chunk): chunk is LocalVectorChunk => Boolean(chunk));
  const shouldUseCachedAdmission = cachedDocuments.size > 0;
  const admittedChunks = chunks.filter((chunk) => {
    if (!shouldUseCachedAdmission && !hasLocalAdmissionStatusHints(chunk)) {
      return true;
    }
    return inspectLocalChunkAdmission(chunk, cachedDocuments).admitted;
  });

  return {
    deviceUuid: parsed.deviceUuid,
    version: parsed.version,
    collectionName: parsed.collectionName,
    updatedAt: parsed.updatedAt,
    chunks: admittedChunks,
  };
};

const pruneSnapshotToByteBudget = (
  snapshot: LocalVectorStoreSnapshot,
  maxBytes = LOCAL_VECTOR_STORE_MAX_BYTES,
): { snapshot: LocalVectorStoreSnapshot; droppedChunks: LocalVectorChunk[] } => {
  let candidate: LocalVectorStoreSnapshot = {
    ...snapshot,
    chunks: sortChunks(snapshot.chunks),
  };
  let raw = serializeSnapshot(candidate);
  if (measureStorageBytes(raw) <= maxBytes) {
    return { snapshot: candidate, droppedChunks: [] };
  }

  if (candidate.chunks.some(hasEmbeddingFields)) {
    candidate = {
      ...candidate,
      chunks: candidate.chunks.map(withoutEmbeddingFields),
    };
    raw = serializeSnapshot(candidate);
    if (measureStorageBytes(raw) <= maxBytes) {
      return { snapshot: candidate, droppedChunks: [] };
    }
  }

  const droppedChunks: LocalVectorChunk[] = [];
  while (candidate.chunks.length > 0 && measureStorageBytes(raw) > maxBytes) {
    const grouped = new Map<string, LocalVectorChunk[]>();
    for (const chunk of candidate.chunks) {
      const group = grouped.get(chunk.docId) || [];
      group.push(chunk);
      grouped.set(chunk.docId, group);
    }
    const [leastRecentDocId, leastRecentChunks] = [...grouped.entries()].sort((a, b) => {
      const accessDelta = getDocAccessSortKey(a[1]) - getDocAccessSortKey(b[1]);
      if (accessDelta !== 0) {
        return accessDelta;
      }
      return a[0].localeCompare(b[0]);
    })[0];
    droppedChunks.push(...leastRecentChunks);
    candidate = {
      ...candidate,
      chunks: candidate.chunks.filter((chunk) => chunk.docId !== leastRecentDocId),
    };
    raw = serializeSnapshot(candidate);
  }

  return { snapshot: candidate, droppedChunks };
};

const prepareSnapshotForStorage = (
  snapshot: LocalVectorStoreSnapshot,
): { snapshot: LocalVectorStoreSnapshot; droppedChunks: LocalVectorChunk[] } => {
  const countPruned = pruneChunksToMaxCount(sortChunks(snapshot.chunks));
  const bytePruned = pruneSnapshotToByteBudget({
    ...snapshot,
    chunks: countPruned.chunks,
  });
  return {
    snapshot: bytePruned.snapshot,
    droppedChunks: [...countPruned.droppedChunks, ...bytePruned.droppedChunks],
  };
};

const rememberAutoEvictedDocs = (chunks: LocalVectorChunk[], keptChunks: LocalVectorChunk[]): void => {
  if (chunks.length === 0) {
    return;
  }
  const keptDocIds = new Set(keptChunks.map((chunk) => chunk.docId));
  const fullyEvictedChunks = chunks.filter((chunk) => !keptDocIds.has(chunk.docId));
  if (fullyEvictedChunks.length === 0) {
    return;
  }
  try {
    evictVectorDocs(summarizeChunksByDoc(fullyEvictedChunks));
  } catch {
    // Restore-center bookkeeping is best effort; the vector-store write must stay non-fatal.
  }
};

export type VectorPersistResult = {
  ok: boolean;
  backend: 'indexedDB' | 'localStorage' | 'failed';
  version?: string;
};

let lastVectorPersistResult: VectorPersistResult = { ok: true, backend: 'indexedDB' };

const writeIndexedDbVectorStore = (snapshot: LocalVectorStoreSnapshot): LocalVectorStoreSnapshot => {
  const frozenDeviceUuid = snapshot.deviceUuid || getOrCreateDeviceUUID();
  const storeKey = buildScopedStoreKey(frozenDeviceUuid);
  const frozenIdbKey = buildIndexedDbStoreKey(frozenDeviceUuid);
  const prepared = pruneChunksToMaxCount(sortChunks(snapshot.chunks));
  const snapshotToWrite: LocalVectorStoreSnapshot = {
    ...snapshot,
    deviceUuid: frozenDeviceUuid,
    chunks: prepared.chunks,
  };
  const storeRaw = serializeIndexedDbManifest(snapshotToWrite, 'pending');
  try {
    window.localStorage.setItem(storeKey, storeRaw);
  } catch {
    window.localStorage.removeItem(storeKey);
  }
  vectorStorePersistencePromise = vectorStorePersistencePromise
    .catch(() => undefined)
    .then(() => putIndexedDbJsonRecord(frozenIdbKey, snapshotToWrite))
    .then(() => {
      const readyRaw = serializeIndexedDbManifest(snapshotToWrite, 'ready');
      window.localStorage.setItem(storeKey, readyRaw);
      if (vectorStoreReadCache?.storeKey === storeKey) {
        vectorStoreReadCache = { ...vectorStoreReadCache, storeRaw: readyRaw };
      }
      lastVectorPersistResult = { ok: true, backend: 'indexedDB', version: snapshotToWrite.version };
    })
    .catch(() => {
      // Keep a real localStorage snapshot rather than a manifest that points at
      // a missing IndexedDB record. Embeddings may be pruned by the fallback.
      const fallback = prepareSnapshotForStorage(snapshotToWrite).snapshot;
      const fallbackRaw = serializeSnapshot(fallback);
      try {
        window.localStorage.setItem(storeKey, fallbackRaw);
        vectorStoreReadCache = {
          storeKey,
          storeRaw: fallbackRaw,
          documentRaw: readDocumentCacheRaw(),
          snapshot: fallback,
        };
        lastVectorPersistResult = { ok: false, backend: 'localStorage', version: fallback.version };
      } catch {
        window.localStorage.removeItem(storeKey);
        lastVectorPersistResult = { ok: false, backend: 'failed', version: snapshotToWrite.version };
      }
      window.dispatchEvent(new CustomEvent('readverse:vector-store-error'));
    });
  rememberAutoEvictedDocs(prepared.droppedChunks, snapshotToWrite.chunks);
  vectorStoreReadCache = {
    storeKey,
    storeRaw,
    documentRaw: readDocumentCacheRaw(),
    snapshot: snapshotToWrite,
  };
  return snapshotToWrite;
};

const migrateLegacyVectorStoreToIndexedDb = (
  snapshot: LocalVectorStoreSnapshot,
  storeKey: string,
  legacyRaw: string,
  documentRaw: string | null,
): LocalVectorStoreSnapshot => {
  const prepared = pruneChunksToMaxCount(sortChunks(snapshot.chunks));
  const snapshotToWrite: LocalVectorStoreSnapshot = {
    ...snapshot,
    chunks: prepared.chunks,
  };
  vectorStoreReadCache = {
    storeKey,
    storeRaw: legacyRaw,
    documentRaw,
    snapshot: snapshotToWrite,
  };
  void putIndexedDbJsonRecord(buildIndexedDbStoreKey(), snapshotToWrite)
    .then(() => {
      const storeRaw = serializeIndexedDbManifest(snapshotToWrite);
      try {
        window.localStorage.setItem(storeKey, storeRaw);
      } catch {
        window.localStorage.removeItem(storeKey);
      }
      rememberAutoEvictedDocs(prepared.droppedChunks, snapshotToWrite.chunks);
      vectorStoreReadCache = {
        storeKey,
        storeRaw,
        documentRaw: readDocumentCacheRaw(),
        snapshot: snapshotToWrite,
      };
    })
    .catch(() => {
      // Keep the legacy localStorage snapshot until a later read can retry migration.
    });
  return snapshotToWrite;
};

const writeLocalVectorStore = (snapshot: LocalVectorStoreSnapshot): LocalVectorStoreSnapshot => {
  if (typeof window === 'undefined') {
    return snapshot;
  }
  if (canUseIndexedDbJsonStore()) {
    return writeIndexedDbVectorStore(snapshot);
  }
  const storeKey = buildScopedStoreKey();
  const prepared = prepareSnapshotForStorage(snapshot);
  let snapshotToWrite = prepared.snapshot;
  let storeRaw = serializeSnapshot(snapshotToWrite);
  try {
    window.localStorage.setItem(storeKey, storeRaw);
    rememberAutoEvictedDocs(prepared.droppedChunks, snapshotToWrite.chunks);
  } catch {
    const embeddingFreeSnapshot = {
      ...snapshot,
      chunks: sortChunks(snapshot.chunks).map(withoutEmbeddingFields),
    };
    const fallbackBudgets = [
      Math.floor(LOCAL_VECTOR_STORE_MAX_BYTES * 0.7),
      1_000_000,
      500_000,
      200_000,
      100_000,
      50_000,
    ];
    for (const budget of fallbackBudgets) {
      const emergency = pruneSnapshotToByteBudget(embeddingFreeSnapshot, budget);
      snapshotToWrite = emergency.snapshot;
      storeRaw = serializeSnapshot(snapshotToWrite);
      try {
        window.localStorage.setItem(storeKey, storeRaw);
        rememberAutoEvictedDocs([...prepared.droppedChunks, ...emergency.droppedChunks], snapshotToWrite.chunks);
        vectorStoreReadCache = {
          storeKey,
          storeRaw,
          documentRaw: readDocumentCacheRaw(),
          snapshot: snapshotToWrite,
        };
        return snapshotToWrite;
      } catch {
        // Try the next, smaller budget.
      }
    }
    snapshotToWrite = { ...snapshot, chunks: [] };
    window.localStorage.removeItem(storeKey);
    clearVectorStoreReadCache();
    return snapshotToWrite;
  }
  vectorStoreReadCache = {
    storeKey,
    storeRaw,
    documentRaw: readDocumentCacheRaw(),
    snapshot: snapshotToWrite,
  };
  return snapshotToWrite;
};

const filterExcludedDocs = (chunks: LocalVectorChunk[], excludedDocIds?: string[]): LocalVectorChunk[] => {
  if (!excludedDocIds || excludedDocIds.length === 0) {
    return chunks;
  }
  const excluded = new Set(excludedDocIds);
  return chunks.filter((chunk) => !excluded.has(chunk.docId));
};

export const readLocalVectorStore = (): LocalVectorStoreSnapshot | null => {
  if (typeof window === 'undefined') {
    return null;
  }
  try {
    const storeKey = buildScopedStoreKey();
    const documentRaw = readDocumentCacheRaw();
    const raw = window.localStorage.getItem(storeKey);
    if (!raw) {
      clearVectorStoreReadCache();
      return null;
    }
    if (
      vectorStoreReadCache &&
      vectorStoreReadCache.storeKey === storeKey &&
      vectorStoreReadCache.storeRaw === raw &&
      vectorStoreReadCache.documentRaw === documentRaw
    ) {
      return vectorStoreReadCache.snapshot;
    }

    const parsed = JSON.parse(raw) as Partial<LocalVectorStoreSnapshot> & Partial<LocalVectorStoreManifest>;
    if (parsed.storageBackend === 'indexedDB') {
      // A manifest is metadata, never a valid empty vector snapshot. Preserve
      // the last in-memory snapshot while async hydration runs; on cold start
      // return null so no mutation can overwrite IndexedDB with an empty store.
      void ensureLocalVectorStoreHydrated();
      return vectorStoreReadCache?.storeKey === storeKey ? vectorStoreReadCache.snapshot : null;
    }

    const cachedDocuments = buildCachedDocumentMap();
    const snapshot = normalizeSnapshotPayload(parsed, cachedDocuments);
    if (!snapshot) {
      return null;
    }

    if (canUseIndexedDbJsonStore()) {
      return migrateLegacyVectorStoreToIndexedDb(snapshot, storeKey, raw, documentRaw);
    }

    vectorStoreReadCache = {
      storeKey,
      storeRaw: raw,
      documentRaw,
      snapshot,
    };
    return snapshot;
  } catch {
    clearVectorStoreReadCache();
    return null;
  }
};

export const hydrateLocalVectorStoreFromIndexedDb = async (): Promise<LocalVectorStoreSnapshot | null> => {
  if (typeof window === 'undefined' || !canUseIndexedDbJsonStore()) {
    return null;
  }

  try {
    const activeDeviceUuid = getOrCreateDeviceUUID();
    const payload = await getIndexedDbJsonRecord<Partial<LocalVectorStoreSnapshot>>(
      buildIndexedDbStoreKey(activeDeviceUuid),
    );
    if (!payload) {
      return null;
    }
    if (payload.deviceUuid && payload.deviceUuid !== activeDeviceUuid) {
      return null;
    }
    const snapshot = normalizeSnapshotPayload(payload, buildCachedDocumentMap());
    if (!snapshot) {
      return null;
    }

    const storeKey = buildScopedStoreKey(activeDeviceUuid);
    const storeRaw = serializeIndexedDbManifest(snapshot);
    try {
      window.localStorage.setItem(storeKey, storeRaw);
    } catch {
      window.localStorage.removeItem(storeKey);
    }
    vectorStoreReadCache = {
      storeKey,
      storeRaw,
      documentRaw: readDocumentCacheRaw(),
      snapshot,
    };
    return snapshot;
  } catch {
    clearVectorStoreReadCache();
    return null;
  }
};

export const ensureLocalVectorStoreHydrated = (): Promise<LocalVectorStoreSnapshot | null> => {
  if (!vectorStoreHydrationPromise) {
    vectorStoreHydrationPromise = hydrateLocalVectorStoreFromIndexedDb().finally(() => {
      vectorStoreHydrationPromise = null;
    });
  }
  return vectorStoreHydrationPromise;
};

export const ensureLocalVectorStorePersisted = async (): Promise<VectorPersistResult> => {
  await vectorStorePersistencePromise;
  return lastVectorPersistResult;
};

export const getLocalVectorChunkCount = (): number => {
  const snapshot = readLocalVectorStore();
  return snapshot?.chunks.length || 0;
};

export const getLocalVectorDocSummaries = (): LocalVectorDocSummary[] => {
  const snapshot = readLocalVectorStore();
  if (!snapshot) {
    return [];
  }

  const grouped = new Map<string, LocalVectorDocSummary>();
  for (const chunk of snapshot.chunks) {
    const current = grouped.get(chunk.docId);
    const title = chunk.docTitle || resolveChunkDocTitle(chunk.docId) || chunk.docId;
    if (!current) {
      grouped.set(chunk.docId, {
        docId: chunk.docId,
        title,
        chunkCount: 1,
        lastAccessedAt: chunk.lastAccessedAt || null,
        sourceUrl: chunk.sourceUrl || null,
      });
      continue;
    }

    grouped.set(chunk.docId, {
      ...current,
      title: current.title || title,
      chunkCount: current.chunkCount + 1,
      sourceUrl: current.sourceUrl || chunk.sourceUrl || null,
      lastAccessedAt:
        !current.lastAccessedAt || (chunk.lastAccessedAt && chunk.lastAccessedAt > current.lastAccessedAt)
          ? chunk.lastAccessedAt || current.lastAccessedAt
          : current.lastAccessedAt,
    });
  }

  return [...grouped.values()].sort((a, b) => {
    const aAccess = a.lastAccessedAt || '';
    const bAccess = b.lastAccessedAt || '';
    if (aAccess !== bAccess) {
      return bAccess.localeCompare(aAccess);
    }
    return a.title.localeCompare(b.title);
  });
};

export const markVectorDocAccessed = (docId: string, accessedAt = new Date().toISOString()): void => {
  const accessCacheKey = buildDocAccessCacheKey(docId);
  const nextAccessMs = Date.parse(accessedAt);
  const cachedAccessMs = vectorDocAccessWriteCache.get(accessCacheKey);
  if (
    Number.isFinite(cachedAccessMs) &&
    Number.isFinite(nextAccessMs) &&
    nextAccessMs >= cachedAccessMs &&
    nextAccessMs - cachedAccessMs < VECTOR_DOC_ACCESS_WRITE_INTERVAL_MS
  ) {
    return;
  }

  const snapshot = readLocalVectorStore();
  if (!snapshot) {
    return;
  }

  let currentAccess = '';
  let chunkCount = 0;
  for (const chunk of snapshot.chunks) {
    if (chunk.docId === docId) {
      chunkCount += 1;
      if (chunk.lastAccessedAt && chunk.lastAccessedAt > currentAccess) {
        currentAccess = chunk.lastAccessedAt;
      }
    }
  }
  const currentAccessMs = Date.parse(currentAccess || '');
  if (
    Number.isFinite(currentAccessMs) &&
    Number.isFinite(nextAccessMs) &&
    nextAccessMs >= currentAccessMs &&
    nextAccessMs - currentAccessMs < VECTOR_DOC_ACCESS_WRITE_INTERVAL_MS
  ) {
    vectorDocAccessWriteCache.set(accessCacheKey, currentAccessMs);
    return;
  }

  // Update in-memory chunks directly to avoid O(N) object spread via .map().
  // The snapshot.chunks array is held by vectorStoreReadCache; mutating in place
  // keeps reads consistent while avoiding allocation of N new chunk objects.
  for (const chunk of snapshot.chunks) {
    if (chunk.docId === docId) {
      chunk.docTitle = chunk.docTitle || resolveChunkDocTitle(docId);
      chunk.lastAccessedAt = accessedAt;
    }
  }
  snapshot.updatedAt = accessedAt;

  if (Number.isFinite(nextAccessMs)) {
    vectorDocAccessWriteCache.set(accessCacheKey, nextAccessMs);
  }

  // Defer the heavy JSON serialization + sort + IndexedDB write to idle time
  // so RAG/scroll interactions are not blocked by 50-200ms of main-thread work
  // when the snapshot nears the 2500-chunk / 3.5 MB budget.
  if (!vectorDocAccessWritePending) {
    vectorDocAccessWritePending = true;
    scheduleIdleWrite(() => {
      vectorDocAccessWritePending = false;
      const latest = readLocalVectorStore();
      if (latest && latest.version === snapshot.version) {
        writeLocalVectorStore(latest);
      }
    });
  }
};

export const pickLeastRecentlyAccessedDocs = (count = 3): LocalVectorDocSummary[] =>
  getLocalVectorDocSummaries()
    .sort((a, b) => {
      const aAccess = a.lastAccessedAt || '';
      const bAccess = b.lastAccessedAt || '';
      if (aAccess !== bAccess) {
        return aAccess.localeCompare(bAccess);
      }
      return a.title.localeCompare(b.title);
    })
    .slice(0, Math.max(0, count));

export const removeVectorDocsByIds = (docIds: string[]): LocalVectorStoreSnapshot | null => {
  const snapshot = readLocalVectorStore();
  if (!snapshot) {
    return null;
  }

  const excluded = new Set(docIds);
  const nextSnapshot: LocalVectorStoreSnapshot = {
    ...snapshot,
    updatedAt: new Date().toISOString(),
    chunks: snapshot.chunks.filter((chunk) => !excluded.has(chunk.docId)),
  };
  return writeLocalVectorStore(nextSnapshot);
};

export const updateLocalVectorChunkEmbeddings = (
  updates: LocalVectorChunkEmbeddingUpdate[],
): LocalVectorStoreSnapshot | null => {
  const snapshot = readLocalVectorStore();
  if (!snapshot || updates.length === 0) {
    return snapshot;
  }

  const normalizedUpdates = new Map<
    string,
    Pick<LocalVectorChunk, 'embedding' | 'embeddingModel' | 'embeddingDim' | 'embeddingVersion'>
  >();
  for (const update of updates) {
    const normalized = normalizeEmbeddingFields({
      embedding: update.embedding,
      embeddingModel: update.embeddingModel,
      embeddingDim: update.embedding.length,
      embeddingVersion: update.embeddingVersion,
    });
    if (normalized.embedding) {
      normalizedUpdates.set(update.chunkId, normalized);
    }
  }

  if (normalizedUpdates.size === 0) {
    return snapshot;
  }

  const nextSnapshot: LocalVectorStoreSnapshot = {
    ...snapshot,
    updatedAt: new Date().toISOString(),
    chunks: snapshot.chunks.map((chunk) => {
      const embeddingFields = normalizedUpdates.get(chunk.chunkId);
      return embeddingFields
        ? {
            ...chunk,
            ...embeddingFields,
          }
        : chunk;
    }),
  };
  return writeLocalVectorStore(nextSnapshot);
};

export const applyVectorSyncDelta = (
  payload: VectorSyncDeltaResponse,
  options?: ApplyVectorSyncOptions,
): { snapshot: LocalVectorStoreSnapshot; upsertedCount: number; rejectedCount: number } => {
  const deviceUuid = getOrCreateDeviceUUID();
  const existing = readLocalVectorStore();
  const cachedDocuments = buildCachedDocumentMap();
  const rejectedDocIds = new Set<string>();
  const admittedItems = payload.chunks.filter((item) => {
    const decision = inspectVectorChunkAdmissionWithCache(item, cachedDocuments);
    if (!decision.admitted) {
      rejectedDocIds.add(item.doc_id);
      return false;
    }
    return true;
  });
  // WE-Q2：先把已有 chunk 建成 Map 做 O(1) 查找，消除 incoming 映射里的 O(N×M) 线性 find
  // （千级 chunk 全量同步时避免主线程卡顿；下方合并本就用 Map，这里对齐）。
  const existingByChunkId = new Map<string, LocalVectorChunk>(
    (existing?.chunks ?? []).map((chunk) => [chunk.chunkId, chunk]),
  );
  const incoming = admittedItems.map((item) => {
    const nextChunk = toLocalChunk(item, cachedDocuments);
    const previous = existingByChunkId.get(nextChunk.chunkId);
    return previous
      ? {
          ...nextChunk,
          docTitle: nextChunk.docTitle || previous.docTitle,
          lastAccessedAt: previous.lastAccessedAt || null,
          ...getReusableEmbeddingFields(previous, nextChunk),
        }
      : nextChunk;
  });

  let nextChunks: LocalVectorChunk[];
  if ((payload.is_full_sync && !options?.appendFullSyncPage) || !existing) {
    nextChunks = incoming;
  } else {
    const map = new Map<string, LocalVectorChunk>();
    for (const chunk of existing.chunks) {
      map.set(chunk.chunkId, chunk);
    }
    for (const chunk of incoming) {
      map.set(chunk.chunkId, chunk);
    }
    nextChunks = Array.from(map.values());
  }

  const replacedDocIds = new Set(options?.replacedDocIds || []);
  if (replacedDocIds.size > 0) {
    const incomingChunkIds = new Set(incoming.map((chunk) => chunk.chunkId));
    nextChunks = nextChunks.filter(
      (chunk) => !replacedDocIds.has(chunk.docId) || incomingChunkIds.has(chunk.chunkId),
    );
  }

  nextChunks = sortChunks(
    filterExcludedDocs(
      nextChunks.filter((chunk) => !rejectedDocIds.has(chunk.docId)),
      options?.excludedDocIds,
    ),
  );

  const snapshot: LocalVectorStoreSnapshot = {
    deviceUuid,
    version: payload.server_version,
    collectionName: payload.collection_name,
    updatedAt: new Date().toISOString(),
    chunks: nextChunks,
  };
  const storedSnapshot = writeLocalVectorStore(snapshot);

  return {
    snapshot: storedSnapshot,
    upsertedCount: incoming.length,
    rejectedCount: payload.chunks.length - incoming.length,
  };
};

export const __clearVectorStoreMemoryForTests = (): void => {
  clearVectorStoreReadCache();
  vectorStoreHydrationPromise = null;
  vectorStorePersistencePromise = Promise.resolve();
  vectorDocAccessWriteCache.clear();
  vectorDocAccessWritePending = false;
};

export const __resetVectorStoreForTests = (): void => {
  if (typeof window === 'undefined') {
    return;
  }
  window.localStorage.removeItem(buildScopedStoreKey());
  void deleteIndexedDbJsonRecord(buildIndexedDbStoreKey()).catch(() => undefined);
  clearVectorStoreReadCache();
  vectorStoreHydrationPromise = null;
  vectorStorePersistencePromise = Promise.resolve();
  vectorDocAccessWriteCache.clear();
  vectorDocAccessWritePending = false;
};
