import { apiFetch } from './client';
import type { SourceOrigin } from '../types/rag';

export type MemoryType =
  | 'annotation'
  | 'note'
  | 'excerpt'
  | 'confirmed_term'
  | 'association';

export type MemoryStatus = 'draft' | 'confirmed' | 'revoked';

export type MemoryRelationType =
  | 'related'
  | 'synonym'
  | 'application'
  | 'contradiction'
  | 'prerequisite';

export type MemoryLinkStatus = 'confirmed' | 'revoked';

export type LearningMemoryItem = {
  id: string;
  device_uuid: string;
  memory_type: MemoryType;
  source_origin: SourceOrigin;
  source_doc_id?: string | null;
  source_anchor_id?: string | null;
  source_unarchived: boolean;
  source_provenance: Record<string, unknown>;
  content: string;
  term_left?: string | null;
  term_right?: string | null;
  domain?: string | null;
  status: MemoryStatus;
  allow_rag_index: boolean;
  client_local_id?: string | null;
  created_at?: string | null;
  updated_at?: string | null;
};

export type LearningMemoryCreatePayload = {
  memory_type: MemoryType;
  source_origin?: SourceOrigin;
  source_doc_id?: string | null;
  source_anchor_id?: string | null;
  source_unarchived?: boolean;
  source_provenance?: Record<string, unknown>;
  content?: string;
  term_left?: string | null;
  term_right?: string | null;
  domain?: string | null;
  status?: MemoryStatus;
  allow_rag_index?: boolean;
  client_local_id?: string | null;
  expected_updated_at?: string | null;
};

export type LearningMemoryUpdatePayload = Partial<
  Omit<LearningMemoryCreatePayload, 'memory_type' | 'client_local_id'>
> & {
  clear_source_doc_id?: boolean;
};

export type MemoryLinkItem = {
  id: string;
  device_uuid: string;
  from_memory_id: string;
  to_memory_id: string;
  relation_type: MemoryRelationType;
  note?: string | null;
  status: MemoryLinkStatus;
  created_at?: string | null;
  updated_at?: string | null;
};

export type MemoryLinkCreatePayload = {
  from_memory_id: string;
  to_memory_id: string;
  relation_type?: MemoryRelationType;
  note?: string | null;
  status?: MemoryLinkStatus;
};

const buildQuery = (params: Record<string, string | number | boolean | undefined>): string => {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== '') {
      search.set(key, String(value));
    }
  }
  const qs = search.toString();
  return qs ? `?${qs}` : '';
};

export const listMemories = async (options?: {
  memoryType?: MemoryType;
  status?: MemoryStatus;
  sourceDocId?: string;
  domain?: string;
  allowRagIndex?: boolean;
  limit?: number;
}): Promise<LearningMemoryItem[]> =>
  apiFetch<LearningMemoryItem[]>(
    `/api/v1/memories${buildQuery({
      memory_type: options?.memoryType,
      status: options?.status,
      source_doc_id: options?.sourceDocId,
      domain: options?.domain,
      allow_rag_index: options?.allowRagIndex,
      limit: options?.limit,
    })}`,
    { method: 'GET' },
  );

export const createMemory = async (
  payload: LearningMemoryCreatePayload,
): Promise<LearningMemoryItem> =>
  apiFetch<LearningMemoryItem>('/api/v1/memories', {
    method: 'POST',
    body: JSON.stringify(payload),
  });

export const updateMemory = async (
  memoryId: string,
  payload: LearningMemoryUpdatePayload,
): Promise<LearningMemoryItem> =>
  apiFetch<LearningMemoryItem>(`/api/v1/memories/${encodeURIComponent(memoryId)}`, {
    method: 'PATCH',
    body: JSON.stringify(payload),
  });

export const deleteMemory = async (
  memoryId: string,
): Promise<{ memory_id: string; deleted: boolean }> =>
  apiFetch<{ memory_id: string; deleted: boolean }>(
    `/api/v1/memories/${encodeURIComponent(memoryId)}`,
    { method: 'DELETE' },
  );

export const listMemoryLinks = async (options?: {
  memoryId?: string;
  status?: MemoryLinkStatus;
}): Promise<MemoryLinkItem[]> =>
  apiFetch<MemoryLinkItem[]>(
    `/api/v1/memories/links${buildQuery({
      memory_id: options?.memoryId,
      status: options?.status,
    })}`,
    { method: 'GET' },
  );

export const createMemoryLink = async (
  payload: MemoryLinkCreatePayload,
): Promise<MemoryLinkItem> =>
  apiFetch<MemoryLinkItem>('/api/v1/memories/links', {
    method: 'POST',
    body: JSON.stringify(payload),
  });

export const deleteMemoryLink = async (
  linkId: string,
): Promise<{ link_id: string; deleted: boolean }> =>
  apiFetch<{ link_id: string; deleted: boolean }>(
    `/api/v1/memories/links/${encodeURIComponent(linkId)}`,
    { method: 'DELETE' },
  );
