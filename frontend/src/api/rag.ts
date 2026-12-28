import { apiFetch } from './client';
import type {
  RagInlineRequest,
  RagInlineResponse,
  VectorSyncDeltaRequest,
  VectorSyncDeltaResponse,
  VectorSyncStatusResponse,
} from '../types/rag';

export const fetchInlineRag = (
  payload: RagInlineRequest,
  options?: { signal?: AbortSignal },
) =>
  apiFetch<RagInlineResponse>('/api/v1/rag/inline', {
    method: 'POST',
    body: JSON.stringify(payload),
    signal: options?.signal,
  });

export const fetchVectorSyncStatus = () =>
  apiFetch<VectorSyncStatusResponse>('/api/v1/rag/vector-sync/status');

export const pullVectorSyncDelta = (payload: VectorSyncDeltaRequest) =>
  apiFetch<VectorSyncDeltaResponse>('/api/v1/rag/vector-sync/pull-delta', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
