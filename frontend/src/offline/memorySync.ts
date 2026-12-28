import {
  createMemory,
  listMemories,
  updateMemory,
  type LearningMemoryCreatePayload,
  type LearningMemoryItem,
} from '../api/memories';
import { isUnarchivedAnnotation, type ReaderAnnotation } from './readerAnnotations';
import {
  clearTerminologyTombstone,
  listConfirmedTerms,
  listTerminologyTombstones,
  setConfirmedTermSyncMeta,
  upsertConfirmedTerm,
  updateConfirmedTerm,
  type ConfirmedTermEntry,
  type TerminologyTombstone,
} from './terminologyStore';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const isUuid = (value: string | null | undefined): value is string =>
  typeof value === 'string' && UUID_PATTERN.test(value.trim());

const parseTimestampMs = (value: string | null | undefined): number => {
  if (!value) return Number.NaN;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : Number.NaN;
};

const tombstoneMatchesRemote = (
  tombstone: TerminologyTombstone,
  remote: LearningMemoryItem,
): boolean => {
  if (tombstone.remoteId && tombstone.remoteId === remote.id) {
    return true;
  }
  if (remote.client_local_id === `term:${tombstone.localId}`) {
    return true;
  }
  return false;
};

/**
 * Only standalone unarchived excerpts or annotations attached to archived library docs
 * may sync to the server. Unsaved temp_view / read_later docs are strictly excluded.
 */
export function isSyncableAnnotation(
  annotation: ReaderAnnotation,
  archivedDocIds: ReadonlySet<string>,
): boolean {
  if (isUnarchivedAnnotation(annotation)) {
    return true;
  }
  const docId = annotation.docId?.trim();
  if (!docId) return false;
  return archivedDocIds.has(docId);
}

export function mapTermToMemoryPayload(
  entry: ConfirmedTermEntry,
  options?: { allowRagIndex?: boolean; archivedDocIds?: ReadonlySet<string> },
): LearningMemoryCreatePayload {
  const canAttachDoc =
    isUuid(entry.sourceDocId) &&
    (!options?.archivedDocIds || options.archivedDocIds.has(entry.sourceDocId.trim()));
  // P1-07: preserve the persisted allowRagIndex flag unless caller explicitly overrides it.
  const effectiveAllowRag =
    options?.allowRagIndex !== undefined ? options.allowRagIndex : Boolean(entry.allowRagIndex);
  const allowRag = entry.status === 'confirmed' && effectiveAllowRag;
  return {
    memory_type: 'confirmed_term',
    source_origin: 'user_note',
    source_doc_id: canAttachDoc ? entry.sourceDocId!.trim() : null,
    source_anchor_id: entry.sourceAnchor?.trim() || null,
    source_unarchived: !canAttachDoc,
    source_provenance: {},
    content: '',
    term_left: entry.left,
    term_right: entry.right,
    domain: entry.domain?.trim() || null,
    status: entry.status,
    allow_rag_index: allowRag,
    client_local_id: `term:${entry.id}`,
    ...(entry.remoteUpdatedAt ? { expected_updated_at: entry.remoteUpdatedAt } : {}),
  };
}

export function mapTombstoneToMemoryPayload(
  tombstone: TerminologyTombstone,
): LearningMemoryCreatePayload {
  return {
    memory_type: 'confirmed_term',
    source_origin: 'user_note',
    source_doc_id: null,
    source_anchor_id: null,
    source_unarchived: true,
    source_provenance: {},
    content: '',
    term_left: tombstone.left,
    term_right: tombstone.right,
    domain: tombstone.domain?.trim() || null,
    status: 'revoked',
    allow_rag_index: false,
    client_local_id: `term:${tombstone.localId}`,
  };
}

export function mapAnnotationToMemoryPayload(
  annotation: ReaderAnnotation,
): LearningMemoryCreatePayload {
  const unarchived = isUnarchivedAnnotation(annotation);
  const canAttachDoc = !unarchived && isUuid(annotation.docId);
  const contentParts = [
    annotation.question?.trim(),
    annotation.selectedText?.trim() ? `「${annotation.selectedText.trim()}」` : '',
    annotation.note?.trim(),
  ].filter(Boolean);
  const content = contentParts.join('\n').slice(0, 10000) || annotation.paragraphPreview || '阅读摘录';

  let memoryType: LearningMemoryCreatePayload['memory_type'] = 'annotation';
  if (annotation.kind === 'note') memoryType = 'note';
  else if (annotation.kind === 'qa_excerpt') memoryType = 'excerpt';
  else if (annotation.kind === 'recall') memoryType = 'association';

  const sourceOrigin: LearningMemoryCreatePayload['source_origin'] =
    annotation.kind === 'recall' && annotation.via?.includes('AI')
      ? 'ai_verified_note'
      : 'user_note';

  return {
    memory_type: memoryType,
    source_origin: sourceOrigin,
    source_doc_id: canAttachDoc ? annotation.docId.trim() : null,
    source_anchor_id: annotation.paragraphId?.trim() || null,
    source_unarchived: unarchived || !canAttachDoc,
    source_provenance: annotation.sourceProvenance ? { ...annotation.sourceProvenance } : {},
    content,
    status: 'confirmed',
    allow_rag_index: false,
    client_local_id: `ann:${annotation.id}`,
  };
}

export type SyncDependencies = {
  createMemoryFn?: (payload: LearningMemoryCreatePayload) => Promise<LearningMemoryItem>;
  updateMemoryFn?: typeof updateMemory;
  listMemoriesFn?: typeof listMemories;
};

export async function syncConfirmedTermToServer(
  entry: ConfirmedTermEntry,
  options?: {
    allowRagIndex?: boolean;
    archivedDocIds?: ReadonlySet<string>;
    deviceUuid?: string;
    deps?: SyncDependencies;
  },
): Promise<{ synced: boolean; item?: LearningMemoryItem; conflict?: boolean; error?: string }> {
  const createFn = options?.deps?.createMemoryFn ?? createMemory;
  const sentLocalRevision = entry.localRevision ?? 0;
  try {
    const payload = mapTermToMemoryPayload(entry, {
      allowRagIndex: options?.allowRagIndex,
      archivedDocIds: options?.archivedDocIds,
    });
    const item = await createFn(payload);
    setConfirmedTermSyncMeta(
      entry.id,
      {
        remoteId: item.id,
        remoteUpdatedAt: item.updated_at ?? null,
        allowRagIndex: item.allow_rag_index,
        expectedLocalRevision: sentLocalRevision,
      },
      options?.deviceUuid,
    );
    return { synced: true, item };
  } catch (err) {
    const message = err instanceof Error ? err.message : '同步失败，已保留在本机';
    if (message.includes('409')) {
      setConfirmedTermSyncMeta(
        entry.id,
        {
          remoteUpdatedAt: entry.remoteUpdatedAt ?? null,
          hasConflict: true,
          expectedLocalRevision: sentLocalRevision,
        },
        options?.deviceUuid,
      );
    }
    return {
      synced: false,
      conflict: message.includes('409'),
      error: message,
    };
  }
}

export async function flushTerminologyTombstones(options?: {
  deviceUuid?: string;
  deps?: SyncDependencies;
}): Promise<{ attempted: number; cleared: number; failed: number }> {
  const createFn = options?.deps?.createMemoryFn ?? createMemory;
  const updateFn = options?.deps?.updateMemoryFn ?? updateMemory;
  const tombstones = listTerminologyTombstones(options?.deviceUuid);
  let attempted = 0;
  let cleared = 0;
  let failed = 0;

  for (const tombstone of tombstones) {
    attempted += 1;
    try {
      if (tombstone.remoteId) {
        const updated = await updateFn(tombstone.remoteId, { status: 'revoked', allow_rag_index: false });
        if (updated.status !== 'revoked' || updated.allow_rag_index !== false) throw new Error('Server did not confirm terminology revocation');
      } else {
        await createFn(mapTombstoneToMemoryPayload(tombstone));
      }
      clearTerminologyTombstone(tombstone.localId, options?.deviceUuid);
      cleared += 1;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (tombstone.remoteId && /\b404\b/.test(message)) {
        clearTerminologyTombstone(tombstone.localId, options?.deviceUuid);
        cleared += 1;
        continue;
      }
      failed += 1;
    }
  }
  return { attempted, cleared, failed };
}

export type BatchSyncResult = {
  attempted: number;
  synced: number;
  failed: number;
  skipped: number;
  conflicts: number;
  tombstonesCleared: number;
};

export async function syncPendingMemoriesToServer(input: {
  terms?: ConfirmedTermEntry[];
  annotations?: ReaderAnnotation[];
  archivedDocIds: ReadonlySet<string>;
  deviceUuid?: string;
  deps?: SyncDependencies;
}): Promise<BatchSyncResult> {
  const createFn = input.deps?.createMemoryFn ?? createMemory;

  // P1-08: always flush deletion tombstones before pushing or pulling terms.
  const tombstoneRes = await flushTerminologyTombstones({
    deviceUuid: input.deviceUuid,
    deps: input.deps,
  });

  const terms = input.terms ?? listConfirmedTerms({ status: 'all', deviceUuid: input.deviceUuid });
  const annotations = input.annotations ?? [];

  let attempted = tombstoneRes.attempted;
  let synced = tombstoneRes.cleared;
  let failed = tombstoneRes.failed;
  let skipped = 0;
  let conflicts = 0;

  for (const term of terms) {
    attempted += 1;
    const res = await syncConfirmedTermToServer(term, {
      archivedDocIds: input.archivedDocIds,
      deviceUuid: input.deviceUuid,
      deps: input.deps,
    });
    if (res.synced) {
      synced += 1;
    } else if (res.conflict) {
      conflicts += 1;
      failed += 1;
    } else {
      failed += 1;
    }
  }

  for (const annotation of annotations) {
    if (!isSyncableAnnotation(annotation, input.archivedDocIds)) {
      skipped += 1;
      continue;
    }
    attempted += 1;
    try {
      await createFn(mapAnnotationToMemoryPayload(annotation));
      synced += 1;
    } catch {
      failed += 1;
    }
  }

  return {
    attempted,
    synced,
    failed,
    skipped,
    conflicts,
    tombstonesCleared: tombstoneRes.cleared,
  };
}

export async function pullConfirmedTermsFromServer(options?: {
  deviceUuid?: string;
  deps?: SyncDependencies;
}): Promise<{ pulled: number; merged: number; skippedConflicts: number; truncated?: boolean; error?: string }> {
  const listFn = options?.deps?.listMemoriesFn ?? listMemories;
  try {
    const remoteItems = await listFn({ memoryType: 'confirmed_term', limit: 200 });
    let merged = 0;
    let skippedConflicts = 0;
    const tombstones = listTerminologyTombstones(options?.deviceUuid);
    const localAll = listConfirmedTerms({ status: 'all', deviceUuid: options?.deviceUuid });
    const localById = new Map(localAll.map((entry) => [entry.id, entry]));
    const localByRemoteId = new Map(
      localAll.filter((entry) => entry.remoteId).map((entry) => [entry.remoteId!, entry]),
    );

    for (const remote of remoteItems) {
      const left = remote.term_left?.trim();
      const right = remote.term_right?.trim();
      if (!left || !right) continue;

      // P2-10: never import unconfirmed remote drafts into local terminology expansion.
      if (remote.status === 'draft') continue;

      // P1-08: never resurrect a term that has a pending local deletion tombstone.
      if (tombstones.some((t) => tombstoneMatchesRemote(t, remote))) {
        continue;
      }

      const localId = remote.client_local_id?.startsWith('term:')
        ? remote.client_local_id.slice('term:'.length)
        : null;
      const existing =
        localByRemoteId.get(remote.id) ?? (localId ? localById.get(localId) : undefined);

      if (existing) {
        const localUpdatedMs = parseTimestampMs(existing.updatedAt);
        const remoteBaselineMs = parseTimestampMs(existing.remoteUpdatedAt);
        const hasUnsyncedLocalEdit =
          Boolean((existing as ConfirmedTermEntry & { hasConflict?: boolean }).hasConflict) ||
          (Number.isFinite(remoteBaselineMs) &&
            Number.isFinite(localUpdatedMs) &&
            localUpdatedMs > remoteBaselineMs);
        if (hasUnsyncedLocalEdit) {
          skippedConflicts += 1;
          continue;
        }
        const remoteMs = parseTimestampMs(remote.updated_at);
        const baselineMs = parseTimestampMs(existing.remoteUpdatedAt ?? existing.updatedAt);
        const shouldApply =
          Number.isFinite(remoteMs) && (!Number.isFinite(baselineMs) || remoteMs > baselineMs);
        if (shouldApply) {
          updateConfirmedTerm(
            existing.id,
            {
              left,
              right,
              domain: remote.domain || undefined,
              sourceDocId: remote.source_doc_id ?? null,
              sourceAnchor: remote.source_anchor_id ?? null,
              status: remote.status === 'revoked' ? 'revoked' : 'confirmed',
              allowRagIndex: remote.status === 'confirmed' ? Boolean(remote.allow_rag_index) : false,
              remoteId: remote.id,
              remoteUpdatedAt: remote.updated_at ?? null,
              hasConflict: false,
            },
            options?.deviceUuid,
          );
          if (remote.updated_at) {
            setConfirmedTermSyncMeta(
              existing.id,
              { remoteId: remote.id, remoteUpdatedAt: remote.updated_at, hasConflict: false },
              options?.deviceUuid,
            );
          }
          merged += 1;
        } else if (!existing.remoteId) {
          setConfirmedTermSyncMeta(
            existing.id,
            { remoteId: remote.id, remoteUpdatedAt: remote.updated_at ?? null },
            options?.deviceUuid,
          );
        }
        continue;
      }

      if (remote.status === 'confirmed') {
        const saved = upsertConfirmedTerm(
          {
            id: localId || undefined,
            left,
            right,
            domain: remote.domain || undefined,
            sourceDocId: remote.source_doc_id ?? null,
            sourceAnchor: remote.source_anchor_id ?? null,
            allowRagIndex: Boolean(remote.allow_rag_index),
            remoteId: remote.id,
            remoteUpdatedAt: remote.updated_at ?? null,
          },
          options?.deviceUuid,
        );
        if (saved) {
          if (remote.updated_at) {
            setConfirmedTermSyncMeta(
              saved.id,
              { remoteId: remote.id, remoteUpdatedAt: remote.updated_at, hasConflict: false },
              options?.deviceUuid,
            );
          }
          merged += 1;
        }
      }
    }

    return {
      pulled: remoteItems.length,
      merged,
      skippedConflicts,
      truncated: remoteItems.length >= 200,
    };
  } catch (err) {
    return {
      pulled: 0,
      merged: 0,
      skippedConflicts: 0,
      error: err instanceof Error ? err.message : '拉取失败，当前展示本机词条',
    };
  }
}
