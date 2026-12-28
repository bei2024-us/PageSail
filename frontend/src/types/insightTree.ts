import type { EvidenceRef } from './evidence';

export type InsightTreeNodeItem = {
  id: string;
  label: string;
  doc_ids: string[];
  node_type?: string | null;
};

export type InsightTreeEdgeItem = {
  source: string;
  target: string;
  weight: number;
  relation_type?: string | null;
};

export type InsightTreeGenerateResponse = {
  nodes: InsightTreeNodeItem[];
  edges: InsightTreeEdgeItem[];
};

export type InsightTreeGeneratePayload = {
  max_nodes?: number;
};

export type InsightTreeEvidenceItem = {
  doc_id: string;
  title: string;
  snippet: string;
  relevance: string;
  score: number;
  paragraph_id?: string | null;
  paragraph_index?: number | null;
  evidence_refs?: EvidenceRef[];
};

export type InsightTreeEvidencePayload = {
  label: string;
  doc_ids: string[];
};

export type InsightTreeEvidenceResponse = {
  label: string;
  evidence: InsightTreeEvidenceItem[];
};
