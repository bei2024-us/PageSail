import { getOrCreateDeviceUUID } from '../utils/device';
import {
  getIndexedDbJsonRecord,
  putIndexedDbJsonRecord,
} from './indexedDbJsonStore';
import type { InsightTreeGenerateResponse } from '../types/insightTree';
import type {
  KnowledgeEdgeItem,
  KnowledgeGraphOverviewResponse,
  KnowledgeNodeItem,
  KnowledgeNodeType,
  KnowledgeRelationType,
} from '../types/knowledgeGraph';

const INSIGHT_SNAPSHOT_KEY = 'readverse.offline.insight-snapshot.v1';
const GRAPH_SNAPSHOT_V2_KEY = 'readverse.offline.knowledge-graph.v2';

export type InsightSnapshot = {
  deviceUuid: string;
  updatedAt: string;
  data: InsightTreeGenerateResponse;
};

export type GraphSnapshotV2 = {
  schemaVersion: 2;
  deviceUuid: string;
  updatedAt: string;
  overview: KnowledgeGraphOverviewResponse;
};

const buildScopedKey = (): string => `${INSIGHT_SNAPSHOT_KEY}:${getOrCreateDeviceUUID()}`;
const buildScopedV2Key = (): string => `${GRAPH_SNAPSHOT_V2_KEY}:${getOrCreateDeviceUUID()}`;

export const readInsightSnapshot = (): InsightSnapshot | null => {
  if (typeof window === 'undefined') {
    return null;
  }
  try {
    const raw = window.localStorage.getItem(buildScopedKey());
    if (!raw) {
      return null;
    }
    const parsed = JSON.parse(raw) as Partial<InsightSnapshot>;
    if (
      typeof parsed.deviceUuid !== 'string' ||
      typeof parsed.updatedAt !== 'string' ||
      !parsed.data ||
      typeof parsed.data !== 'object' ||
      !Array.isArray((parsed.data as InsightTreeGenerateResponse).nodes) ||
      !Array.isArray((parsed.data as InsightTreeGenerateResponse).edges)
    ) {
      return null;
    }
    return parsed as InsightSnapshot;
  } catch {
    return null;
  }
};

export const writeInsightSnapshot = (data: InsightTreeGenerateResponse): InsightSnapshot => {
  const snapshot: InsightSnapshot = {
    deviceUuid: getOrCreateDeviceUUID(),
    updatedAt: new Date().toISOString(),
    data,
  };
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(buildScopedKey(), JSON.stringify(snapshot));
    } catch {
      // A failed offline backup must not discard a successful server response.
    }
  }
  return snapshot;
};

const VALID_NODE_TYPES = new Set<KnowledgeNodeType>([
  'concept',
  'method',
  'claim',
  'question',
  'document',
]);

export function convertLegacyTreeToOverview(
  data: InsightTreeGenerateResponse,
  updatedAt: string = new Date().toISOString(),
): KnowledgeGraphOverviewResponse {
  const nodes: KnowledgeNodeItem[] = data.nodes
    .filter((node) => node.id !== 'root')
    .map((node) => {
      const isDocNode = node.id.startsWith('d-');
      const rawType = typeof node.node_type === 'string' ? node.node_type : '';
      const nodeType: KnowledgeNodeType = VALID_NODE_TYPES.has(rawType as KnowledgeNodeType)
        ? (rawType as KnowledgeNodeType)
        : isDocNode
          ? 'document'
          : 'concept';
      return {
        id: node.id,
        canonical_key: isDocNode ? `document:${node.doc_ids[0] ?? node.id}` : `term:${node.label}`,
        label: node.label,
        node_type: nodeType,
        summary: '',
        source_origin: 'deterministic',
        confidence: 0.9,
        doc_count: node.doc_ids.length,
        mention_count: node.doc_ids.length,
        aliases: [],
        doc_ids: [...node.doc_ids],
        conflict_count: 0,
        neighbor_count: 0,
      };
    });

  const nodeIds = new Set(nodes.map((n) => n.id));
  const edges: KnowledgeEdgeItem[] = data.edges
    .filter((edge) => edge.source !== 'root' && nodeIds.has(edge.source) && nodeIds.has(edge.target))
    .map((edge, idx) => {
      const rel = (edge.relation_type || 'describes') as KnowledgeRelationType;
      return {
        id: `legacy-e-${edge.source}-${edge.target}-${idx}`,
        source: edge.source,
        target: edge.target,
        relation_type: rel,
        weight: Math.max(0, Math.min(1, edge.weight)),
        confidence: 0.9,
        source_origin: 'deterministic',
        rationale: '',
        is_conflict: rel === 'contradiction' || rel === 'refutes' || rel === 'contrasts',
        evidence_refs: [],
      };
    });

  const neighborSets = new Map<string, Set<string>>();
  for (const edge of edges) {
    if (!neighborSets.has(edge.source)) neighborSets.set(edge.source, new Set());
    if (!neighborSets.has(edge.target)) neighborSets.set(edge.target, new Set());
    neighborSets.get(edge.source)!.add(edge.target);
    neighborSets.get(edge.target)!.add(edge.source);
  }
  for (const node of nodes) {
    node.neighbor_count = neighborSets.get(node.id)?.size ?? 0;
  }

  return {
    nodes,
    edges,
    stats: {
      total_nodes: nodes.length,
      total_edges: edges.length,
      concept_nodes: nodes.filter((n) => n.node_type === 'concept').length,
      method_nodes: nodes.filter((n) => n.node_type === 'method').length,
      claim_nodes: nodes.filter((n) => n.node_type === 'claim').length,
      question_nodes: nodes.filter((n) => n.node_type === 'question').length,
      document_nodes: nodes.filter((n) => n.node_type === 'document').length,
      memory_edges: 0,
      conflict_edges: edges.filter((e) => e.is_conflict).length,
      llm_enhanced_edges: 0,
    },
    persisted: false,
    updated_at: updatedAt,
  };
}

export const writeGraphSnapshotV2 = async (
  overview: KnowledgeGraphOverviewResponse,
): Promise<GraphSnapshotV2> => {
  const snapshot: GraphSnapshotV2 = {
    schemaVersion: 2,
    deviceUuid: getOrCreateDeviceUUID(),
    updatedAt: overview.updated_at || new Date().toISOString(),
    overview,
  };
  try {
    await putIndexedDbJsonRecord(buildScopedV2Key(), snapshot);
  } catch {
    // Offline persistence failures must never discard a successful response.
  }
  return snapshot;
};

export const readGraphSnapshotV2 = async (): Promise<GraphSnapshotV2 | null> => {
  const deviceUuid = getOrCreateDeviceUUID();
  try {
    const stored = await getIndexedDbJsonRecord<Partial<GraphSnapshotV2>>(buildScopedV2Key());
    if (
      stored &&
      stored.schemaVersion === 2 &&
      stored.deviceUuid === deviceUuid &&
      typeof stored.updatedAt === 'string' &&
      stored.overview &&
      Array.isArray(stored.overview.nodes) &&
      Array.isArray(stored.overview.edges)
    ) {
      return stored as GraphSnapshotV2;
    }
  } catch {
    // Fall back to V1 snapshot below.
  }

  const legacy = readInsightSnapshot();
  if (!legacy || legacy.deviceUuid !== deviceUuid) {
    return null;
  }
  return {
    schemaVersion: 2,
    deviceUuid: legacy.deviceUuid,
    updatedAt: legacy.updatedAt,
    overview: convertLegacyTreeToOverview(legacy.data, legacy.updatedAt),
  };
};
