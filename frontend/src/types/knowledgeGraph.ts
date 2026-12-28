import type { EvidenceRef } from './evidence';

export type KnowledgeNodeType = 'concept' | 'method' | 'claim' | 'question' | 'document';

export type KnowledgeRelationType =
  | 'describes'
  | 'depends_on'
  | 'supports'
  | 'refutes'
  | 'contrasts'
  | 'evolves'
  | 'cites'
  | 'answers'
  | 'related'
  | 'synonym'
  | 'application'
  | 'contradiction'
  | 'prerequisite';

export type KnowledgeSourceOrigin = 'deterministic' | 'memory' | 'llm_byok' | 'user';

export const CONFLICT_RELATION_TYPES: ReadonlySet<KnowledgeRelationType> = new Set([
  'contradiction',
  'refutes',
  'contrasts',
]);

export type RelationFilterGroup = 'all' | 'conflict' | 'support' | 'memory' | 'document';

export const RELATION_FILTER_GROUPS: Record<RelationFilterGroup, KnowledgeRelationType[] | null> = {
  all: null,
  conflict: ['contradiction', 'refutes', 'contrasts'],
  support: ['supports', 'depends_on', 'prerequisite', 'evolves', 'answers'],
  memory: ['synonym', 'application', 'cites'],
  document: ['describes', 'related'],
};

export interface KnowledgeNodeItem {
  id: string;
  canonical_key: string;
  label: string;
  node_type: KnowledgeNodeType;
  summary: string;
  source_origin: KnowledgeSourceOrigin;
  confidence: number;
  doc_count: number;
  mention_count: number;
  aliases: string[];
  doc_ids: string[];
  conflict_count: number;
  neighbor_count: number;
}

export interface KnowledgeEdgeItem {
  id: string;
  source: string;
  target: string;
  relation_type: KnowledgeRelationType;
  weight: number;
  confidence: number;
  source_origin: KnowledgeSourceOrigin;
  rationale: string;
  is_conflict: boolean;
  evidence_refs: EvidenceRef[];
}

export interface KnowledgeGraphStats {
  total_nodes: number;
  total_edges: number;
  concept_nodes: number;
  method_nodes: number;
  claim_nodes: number;
  question_nodes: number;
  document_nodes: number;
  memory_edges: number;
  conflict_edges: number;
  llm_enhanced_edges: number;
}

export interface KnowledgeGraphOverviewResponse {
  nodes: KnowledgeNodeItem[];
  edges: KnowledgeEdgeItem[];
  stats: KnowledgeGraphStats;
  persisted: boolean;
  updated_at: string;
}

export interface KnowledgeEgoGraphResponse {
  center_node: KnowledgeNodeItem;
  nodes: KnowledgeNodeItem[];
  edges: KnowledgeEdgeItem[];
  evidence_refs: EvidenceRef[];
  relation_counts: Record<string, number>;
  has_conflicts: boolean;
  truncated_neighbors: number;
}

export interface KnowledgeNodeEvidenceResponse {
  node_id: string;
  label: string;
  node_type: KnowledgeNodeType;
  aliases: string[];
  summary: string;
  evidence_refs: EvidenceRef[];
  related_doc_ids: string[];
}

export interface KnowledgeGraphSyncResponse {
  synced_docs: number;
  synced_memories: number;
  synced_memory_links: number;
  persisted: boolean;
  overview: KnowledgeGraphOverviewResponse;
}

export interface KnowledgeGraphEnhanceResponse {
  enhanced_by: 'llm_byok' | 'deterministic_fallback';
  fallback_reason: string | null;
  added_nodes: number;
  added_edges: number;
  dropped_ungrounded: number;
  overview: KnowledgeGraphOverviewResponse;
}
