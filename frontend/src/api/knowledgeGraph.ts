import { apiFetch } from './client';
import { buildByokHeaders, loadByokConfig } from '../lib/byokPreferences';
import type {
  KnowledgeEgoGraphResponse,
  KnowledgeGraphEnhanceResponse,
  KnowledgeGraphOverviewResponse,
  KnowledgeGraphSyncResponse,
  KnowledgeNodeEvidenceResponse,
  KnowledgeRelationType,
} from '../types/knowledgeGraph';

const buildQuery = (params: Record<string, string | number | undefined>): string => {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== '') {
      search.set(key, String(value));
    }
  }
  const qs = search.toString();
  return qs ? `?${qs}` : '';
};

export const fetchKnowledgeGraphOverview = (
  params: { maxNodes?: number; relationTypes?: KnowledgeRelationType[] } = {},
  signal?: AbortSignal,
): Promise<KnowledgeGraphOverviewResponse> =>
  apiFetch<KnowledgeGraphOverviewResponse>(
    `/api/v1/knowledge-graph/overview${buildQuery({
      max_nodes: params.maxNodes,
      relation_types: params.relationTypes?.length ? params.relationTypes.join(',') : undefined,
    })}`,
    { method: 'GET', signal, timeoutMs: 45_000 },
  );

export const syncKnowledgeGraph = (
  payload: { doc_ids?: string[]; force?: boolean } = {},
  signal?: AbortSignal,
): Promise<KnowledgeGraphSyncResponse> =>
  apiFetch<KnowledgeGraphSyncResponse>('/api/v1/knowledge-graph/sync', {
    method: 'POST',
    body: JSON.stringify(payload),
    signal,
    timeoutMs: 60_000,
  });

export const fetchKnowledgeEgoGraph = (
  nodeId: string,
  params: { maxNeighbors?: number; relationTypes?: KnowledgeRelationType[] } = {},
  signal?: AbortSignal,
): Promise<KnowledgeEgoGraphResponse> =>
  apiFetch<KnowledgeEgoGraphResponse>(
    `/api/v1/knowledge-graph/nodes/${encodeURIComponent(nodeId)}/ego${buildQuery({
      max_neighbors: params.maxNeighbors,
      relation_types: params.relationTypes?.length ? params.relationTypes.join(',') : undefined,
    })}`,
    { method: 'GET', signal },
  );

export const fetchKnowledgeNodeEvidence = (
  nodeId: string,
  edgeId?: string,
  signal?: AbortSignal,
): Promise<KnowledgeNodeEvidenceResponse> =>
  apiFetch<KnowledgeNodeEvidenceResponse>(
    `/api/v1/knowledge-graph/nodes/${encodeURIComponent(nodeId)}/evidence${buildQuery({
      edge_id: edgeId,
    })}`,
    { method: 'GET', signal },
  );

export const enhanceKnowledgeGraph = (
  payload: { doc_ids?: string[]; focus_node_id?: string; max_claims?: number } = {},
  signal?: AbortSignal,
): Promise<KnowledgeGraphEnhanceResponse> => {
  const headers = buildByokHeaders(loadByokConfig());
  return apiFetch<KnowledgeGraphEnhanceResponse>('/api/v1/knowledge-graph/enhance', {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
    signal,
    timeoutMs: 60_000,
  });
};
