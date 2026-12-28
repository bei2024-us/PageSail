import assert from 'node:assert/strict';
import test from 'node:test';

import {
  computeEgoGraphLayout,
  getEgoNeighborBudget,
  selectPodcastBridgeConfig,
} from './egoGraphLayout';
import type { KnowledgeEdgeItem, KnowledgeNodeItem } from '../types/knowledgeGraph';

const makeNode = (id: string, label: string, overrides: Partial<KnowledgeNodeItem> = {}): KnowledgeNodeItem => ({
  id,
  canonical_key: `term:${label}`,
  label,
  node_type: 'concept',
  summary: '',
  source_origin: 'deterministic',
  confidence: 1,
  doc_count: 1,
  mention_count: 1,
  aliases: [],
  doc_ids: ['doc-1'],
  conflict_count: 0,
  neighbor_count: 0,
  ...overrides,
});

const makeEdge = (
  id: string,
  source: string,
  target: string,
  overrides: Partial<KnowledgeEdgeItem> = {},
): KnowledgeEdgeItem => ({
  id,
  source,
  target,
  relation_type: 'related',
  weight: 0.6,
  confidence: 1,
  source_origin: 'deterministic',
  rationale: '',
  is_conflict: false,
  evidence_refs: [],
  ...overrides,
});

test('egoGraphLayout enforces mobile 12-node neighbor cap and deterministic output', () => {
  const center = makeNode('c', '端云协同');
  const neighbors = Array.from({ length: 18 }, (_, i) => makeNode(`n-${i}`, `概念${i}`));
  const edges = neighbors.map((n, i) =>
    makeEdge(`e-${i}`, 'c', n.id, {
      relation_type: i === 0 ? 'contradiction' : i % 3 === 0 ? 'supports' : 'describes',
      is_conflict: i === 0,
      weight: 0.4 + (i % 5) * 0.1,
    }),
  );

  assert.equal(getEgoNeighborBudget(390), 12);
  assert.equal(getEgoNeighborBudget(1440), 20);

  const first = computeEgoGraphLayout(center, [center, ...neighbors], edges, { viewportWidth: 390 });
  const second = computeEgoGraphLayout(center, [center, ...neighbors], edges, { viewportWidth: 390 });

  assert.equal(first.visibleNeighborIds.length, 12);
  assert.equal(first.truncatedCount, 6);
  assert.ok(first.visibleNeighborIds.includes('n-0'), 'conflict neighbor must be prioritized');
  assert.deepEqual(
    first.positions.map((p) => [p.id, p.x, p.y]),
    second.positions.map((p) => [p.id, p.x, p.y]),
  );

  // Confirm no two nodes share the exact same coordinates.
  const coords = new Set(first.positions.map((p) => `${p.x}:${p.y}`));
  assert.equal(coords.size, first.positions.length);
});

test('selectPodcastBridgeConfig selects debate / compare / deep_dive accurately', () => {
  const conflictNode = makeNode('c1', '离线容灾', { doc_ids: ['d1', 'd2'], conflict_count: 1 });
  assert.equal(selectPodcastBridgeConfig(conflictNode, []).mode, 'debate');

  const compareNode = makeNode('c2', '混合检索', { doc_ids: ['d1', 'd2'] });
  const compareEdge = makeEdge('e1', 'c2', 'd2', { relation_type: 'describes' });
  assert.equal(selectPodcastBridgeConfig(compareNode, [compareEdge]).mode, 'compare');

  const singleNode = makeNode('c3', '段落锚点', { doc_ids: ['d1'] });
  assert.equal(selectPodcastBridgeConfig(singleNode, []).mode, 'deep_dive');
});
