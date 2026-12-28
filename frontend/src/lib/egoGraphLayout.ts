import {
  CONFLICT_RELATION_TYPES,
  type KnowledgeEdgeItem,
  type KnowledgeNodeItem,
  type KnowledgeRelationType,
} from '../types/knowledgeGraph';
import type { PodcastMode } from '../types/podcastStudio';

export const NODE_TYPE_LABELS: Record<KnowledgeNodeItem['node_type'], string> = {
  concept: '概念',
  method: '方法',
  claim: '观点',
  question: '问题',
  document: '文档',
};

export const RELATION_TYPE_LABELS: Record<KnowledgeRelationType, string> = {
  describes: '提及',
  depends_on: '依赖',
  supports: '支持',
  refutes: '反驳',
  contrasts: '对照',
  evolves: '演进',
  cites: '引用',
  answers: '回应',
  related: '关联',
  synonym: '同义',
  application: '应用',
  contradiction: '矛盾',
  prerequisite: '前置',
};

export type EgoLayoutQuadrant = 'conflict' | 'support' | 'memory' | 'document';

export interface EgoLayoutNodePosition {
  id: string;
  node: KnowledgeNodeItem;
  isCenter: boolean;
  quadrant: EgoLayoutQuadrant | 'center';
  relationType: KnowledgeRelationType | null;
  isConflict: boolean;
  x: number;
  y: number;
}

export interface EgoGraphLayoutResult {
  positions: EgoLayoutNodePosition[];
  visibleNeighborIds: string[];
  truncatedCount: number;
}

const MAX_MOBILE_NEIGHBORS = 12;
const MAX_DESKTOP_NEIGHBORS = 20;
const HARD_MAX_NEIGHBORS = 24;

export function getEgoNeighborBudget(viewportWidth: number): number {
  if (!Number.isFinite(viewportWidth) || viewportWidth < 768) {
    return MAX_MOBILE_NEIGHBORS;
  }
  return Math.min(HARD_MAX_NEIGHBORS, MAX_DESKTOP_NEIGHBORS);
}

export function classifyRelationQuadrant(relationType: KnowledgeRelationType): EgoLayoutQuadrant {
  if (CONFLICT_RELATION_TYPES.has(relationType)) return 'conflict';
  if (
    relationType === 'supports' ||
    relationType === 'depends_on' ||
    relationType === 'prerequisite' ||
    relationType === 'evolves' ||
    relationType === 'answers'
  ) {
    return 'support';
  }
  if (relationType === 'synonym' || relationType === 'application' || relationType === 'cites') {
    return 'memory';
  }
  return 'document';
}

const QUADRANT_ARC: Record<EgoLayoutQuadrant, { startDeg: number; endDeg: number }> = {
  // Arranged around center with clean separation so conflict/support/memory/doc stay scannable.
  conflict: { startDeg: -165, endDeg: -110 },
  support: { startDeg: -70, endDeg: -15 },
  memory: { startDeg: 15, endDeg: 70 },
  document: { startDeg: 110, endDeg: 165 },
};

function priorityScore(edge: KnowledgeEdgeItem): number {
  let score = edge.weight;
  if (edge.is_conflict || CONFLICT_RELATION_TYPES.has(edge.relation_type)) score += 2;
  if (edge.source_origin === 'memory') score += 1;
  if (edge.source_origin === 'llm_byok') score += 0.6;
  return score;
}

/**
 * Pure deterministic 1-hop radial/grouped Ego-Graph layout.
 * Produces identical coordinates across renders with zero force-simulation jitter.
 */
export function computeEgoGraphLayout(
  centerNode: KnowledgeNodeItem,
  allNodes: KnowledgeNodeItem[],
  edges: KnowledgeEdgeItem[],
  options: { viewportWidth?: number; maxNeighbors?: number } = {},
): EgoGraphLayoutResult {
  const nodesById = new Map(allNodes.map((n) => [n.id, n]));
  const budget = Math.min(
    HARD_MAX_NEIGHBORS,
    Math.max(1, options.maxNeighbors ?? getEgoNeighborBudget(options.viewportWidth ?? 1280)),
  );

  const bestEdgeByNeighbor = new Map<string, KnowledgeEdgeItem>();
  for (const edge of edges) {
    const neighborId =
      edge.source === centerNode.id
        ? edge.target
        : edge.target === centerNode.id
          ? edge.source
          : null;
    if (!neighborId || neighborId === centerNode.id || !nodesById.has(neighborId)) continue;
    const prev = bestEdgeByNeighbor.get(neighborId);
    if (!prev || priorityScore(edge) > priorityScore(prev)) {
      bestEdgeByNeighbor.set(neighborId, edge);
    }
  }

  const rankedNeighborIds = Array.from(bestEdgeByNeighbor.keys()).sort((a, b) => {
    const diff = priorityScore(bestEdgeByNeighbor.get(b)!) - priorityScore(bestEdgeByNeighbor.get(a)!);
    if (Math.abs(diff) > 1e-6) return diff;
    return nodesById.get(a)!.label.localeCompare(nodesById.get(b)!.label, 'zh-CN');
  });

  const visibleNeighborIds = rankedNeighborIds.slice(0, budget);
  const truncatedCount = Math.max(0, rankedNeighborIds.length - visibleNeighborIds.length);

  const buckets: Record<EgoLayoutQuadrant, string[]> = {
    conflict: [],
    support: [],
    memory: [],
    document: [],
  };
  for (const nid of visibleNeighborIds) {
    const edge = bestEdgeByNeighbor.get(nid)!;
    buckets[classifyRelationQuadrant(edge.relation_type)].push(nid);
  }

  const isMobile = (options.viewportWidth ?? 1280) < 768;
  const baseRadiusX = isMobile ? 220 : 300;
  const baseRadiusY = isMobile ? 175 : 220;

  const positions: EgoLayoutNodePosition[] = [
    {
      id: centerNode.id,
      node: centerNode,
      isCenter: true,
      quadrant: 'center',
      relationType: null,
      isConflict: false,
      x: 0,
      y: 0,
    },
  ];

  (Object.keys(buckets) as EgoLayoutQuadrant[]).forEach((quadrant) => {
    const ids = buckets[quadrant];
    if (ids.length === 0) return;
    const arc = QUADRANT_ARC[quadrant];
    ids.forEach((nid, index) => {
      const ring = Math.floor(index / 4);
      const posInRing = index % 4;
      const countInRing = Math.min(4, ids.length - ring * 4);
      const ratio = countInRing === 1 ? 0.5 : posInRing / (countInRing - 1);
      const angleDeg = arc.startDeg + ratio * (arc.endDeg - arc.startDeg);
      const rad = (angleDeg * Math.PI) / 180;
      const radiusX = baseRadiusX + ring * (isMobile ? 130 : 170);
      const radiusY = baseRadiusY + ring * (isMobile ? 115 : 145);
      const edge = bestEdgeByNeighbor.get(nid)!;
      positions.push({
        id: nid,
        node: nodesById.get(nid)!,
        isCenter: false,
        quadrant,
        relationType: edge.relation_type,
        isConflict: edge.is_conflict || CONFLICT_RELATION_TYPES.has(edge.relation_type),
        x: Math.round(Math.cos(rad) * radiusX),
        y: Math.round(Math.sin(rad) * radiusY),
      });
    });
  });

  return { positions, visibleNeighborIds, truncatedCount };
}

export interface PodcastBridgeConfig {
  mode: PodcastMode;
  focusTopic: string;
  sourceDocIds: string[];
  label: string;
}

export function selectPodcastBridgeConfig(
  node: KnowledgeNodeItem,
  incidentEdges: KnowledgeEdgeItem[],
): PodcastBridgeConfig {
  const docIdSet = new Set<string>(node.doc_ids.filter(Boolean));
  let hasConflict = node.conflict_count > 0;
  for (const edge of incidentEdges) {
    if (edge.is_conflict || CONFLICT_RELATION_TYPES.has(edge.relation_type)) {
      hasConflict = true;
    }
    for (const ref of edge.evidence_refs) {
      if (ref.doc_id && ref.doc_id !== '00000000-0000-0000-0000-000000000000') {
        docIdSet.add(ref.doc_id);
      }
    }
  }
  const sourceDocIds = Array.from(docIdSet).slice(0, 5);
  const mode: PodcastMode = hasConflict
    ? 'debate'
    : sourceDocIds.length >= 2
      ? 'compare'
      : 'deep_dive';
  const label = hasConflict
    ? '辩论播客编排'
    : sourceDocIds.length >= 2
      ? '对照播客编排'
      : '精讲播客编排';
  return {
    mode,
    focusTopic: node.label.slice(0, 120),
    sourceDocIds,
    label,
  };
}
