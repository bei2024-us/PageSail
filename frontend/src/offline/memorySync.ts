import {
  createMemory,
  listMemories,
  type LearningMemoryCreatePayload,
  type LearningMemoryItem,
} from '../api/memories';
import { isUnarchivedAnnotation, type ReaderAnnotation } from './readerAnnotations';
import {
  listConfirmedTerms,
  upsertConfirmedTerm,
  updateConfirmedTerm,
  type ConfirmedTermEntry,
} from './terminologyStore';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const isUuid = (value: string | null | undefined): value is string =>
  typeof value === 'string' && UUID_PATTERN.test(value.trim());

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
  const allowRag = entry.status === 'confirmed' && Boolean(options?.allowRagIndex);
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
  listMemoriesFn?: typeof listMemories;
};

export async function syncConfirmedTermToServer(
  entry: ConfirmedTermEntry,
  options?: {
    allowRagIndex?: boolean;
    archivedDocIds?: ReadonlySet<string>;
    deps?: SyncDependencies;
  },
): Promise<{ synced: boolean; item?: LearningMemoryItem; error?: string }> {
  const createFn = options?.deps?.createMemoryFn ?? createMemory;
  try {
    const payload = mapTermToMemoryPayload(entry, {
      allowRagIndex: options?.allowRagIndex,
      archivedDocIds: options?.archivedDocIds,
    });
    const item = await createFn(payload);
    return { synced: true, item };
  } catch (err) {
    return {
      synced: false,
      error: err instanceof Error ? err.message : '同步失败，已保留在本机',
    };
  }
}

export type BatchSyncResult = {
  attempted: number;
  synced: number;
  failed: number;
  skipped: number;
};

export async function syncPendingMemoriesToServer(input: {
  terms?: ConfirmedTermEntry[];
  annotations?: ReaderAnnotation[];
  archivedDocIds: ReadonlySet<string>;
  deviceUuid?: string;
  deps?: SyncDependencies;
}): Promise<BatchSyncResult> {
  const createFn = input.deps?.createMemoryFn ?? createMemory;
  const terms = input.terms ?? listConfirmedTerms({ status: 'all', deviceUuid: input.deviceUuid });
  const annotations = input.annotations ?? [];

  let attempted = 0;
  let synced = 0;
  let failed = 0;
  let skipped = 0;

  for (const term of terms) {
    attempted += 1;
    try {
      await createFn(mapTermToMemoryPayload(term, { archivedDocIds: input.archivedDocIds }));
      synced += 1;
    } catch {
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

  return { attempted, synced, failed, skipped };
}

export async function pullConfirmedTermsFromServer(options?: {
  deviceUuid?: string;
  deps?: SyncDependencies;
}): Promise<{ pulled: number; merged: number; error?: string }> {
  const listFn = options?.deps?.listMemoriesFn ?? listMemories;
  try {
    const remoteItems = await listFn({ memoryType: 'confirmed_term', limit: 200 });
    let merged = 0;
    const localAll = listConfirmedTerms({ status: 'all', deviceUuid: options?.deviceUuid });
    const localById = new Map(localAll.map((entry) => [entry.id, entry]));

    for (const remote of remoteItems) {
      const left = remote.term_left?.trim();
      const right = remote.term_right?.trim();
      if (!left || !right) continue;

      const localId = remote.client_local_id?.startsWith('term:')
        ? remote.client_local_id.slice('term:'.length)
        : null;
      const existing = localId ? localById.get(localId) : undefined;
      if (existing) {
        const remoteUpdated = remote.updated_at || '';
        if (remoteUpdated && remoteUpdated > existing.updatedAt) {
          updateConfirmedTerm(
            existing.id,
            {
              left,
              right,
              domain: remote.domain || undefined,
              sourceDocId: remote.source_doc_id ?? null,
              sourceAnchor: remote.source_anchor_id ?? null,
              status: remote.status === 'revoked' ? 'revoked' : 'confirmed',
            },
            options?.deviceUuid,
          );
          merged += 1;
        }
        continue;
      }

      if (remote.status === 'confirmed') {
        const saved = upsertConfirmedTerm(
          {
            left,
            right,
            domain: remote.domain || undefined,
            sourceDocId: remote.source_doc_id ?? null,
            sourceAnchor: remote.source_anchor_id ?? null,
          },
          options?.deviceUuid,
        );
        if (saved) merged += 1;
      }
    }

    return { pulled: remoteItems.length, merged };
  } catch (err) {
    return {
      pulled: 0,
      merged: 0,
      error: err instanceof Error ? err.message : '拉取失败，当前展示本机词条',
    };
  }
}
