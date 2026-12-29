import assert from 'node:assert/strict';
import test from 'node:test';
import {
  computeInsightTreeLayout,
  computeWrappedOverviewLayout,
  estimateInsightNodeWidth,
  relayoutInsightRowPositions,
} from './insightTreeLayout';

test('computeInsightTreeLayout prevents horizontal overlap for long Chinese sibling titles', () => {
  const layout = computeInsightTreeLayout({
    nodes: [
      { id: 'root', label: '阅读认知网络', doc_ids: [] },
      { id: 't1', label: 'peft', doc_ids: ['d1', 'd2', 'd3'] },
      { id: 't2', label: 'lora', doc_ids: ['d1', 'd2'] },
      { id: 'd1', label: 'PEFT / LoRA 手写板书', doc_ids: ['d1'] },
      { id: 'd2', label: 'PEFT 讲义 | 从注意力到低秩适配', doc_ids: ['d2'] },
      { id: 'd3', label: 'Scanned field note', doc_ids: ['d3'] },
    ],
    edges: [
      { source: 'root', target: 't1', weight: 0.9 },
      { source: 'root', target: 't2', weight: 0.8 },
      { source: 't1', target: 'd1', weight: 0.7 },
      { source: 't1', target: 'd2', weight: 0.7 },
      { source: 't1', target: 'd3', weight: 0.6 },
    ],
  });

  const bottom = layout.filter((node) => node.depth === 2).sort((a, b) => a.x - b.x);
  assert.equal(bottom.length, 3);
  for (let i = 1; i < bottom.length; i += 1) {
    const prev = bottom[i - 1];
    const curr = bottom[i];
    assert.ok(
      curr.x >= prev.x + prev.width + 40,
      `Expected non-overlapping spacing between ${prev.label} and ${curr.label}`,
    );
  }
  assert.ok(
    estimateInsightNodeWidth('PEFT 讲义 | 从注意力到低秩适配', false) >
      estimateInsightNodeWidth('peft', true),
  );
});

test('relayoutInsightRowPositions prevents overlap after placeholder IDs resolve to real titles', () => {
  const relaid = relayoutInsightRowPositions([
    { id: 'd1', position: { x: 0, y: 380 }, data: { label: 'PEFT / LoRA 手写板书', hasChildren: false } },
    { id: 'd2', position: { x: 180, y: 380 }, data: { label: 'PEFT 讲义 | 从注意力到低秩适配', hasChildren: false } },
    { id: 'd3', position: { x: 360, y: 380 }, data: { label: 'Scanned field note', hasChildren: false } },
  ]).sort((a, b) => a.position.x - b.position.x);

  for (let i = 1; i < relaid.length; i += 1) {
    const prev = relaid[i - 1];
    const curr = relaid[i];
    const prevWidth = estimateInsightNodeWidth(prev.data.label, prev.data.hasChildren);
    assert.ok(curr.position.x >= prev.position.x + prevWidth + 40);
  }
});

test('computeWrappedOverviewLayout wraps dense L1 graphs into bounded rows for desktop and mobile', () => {
  const nodes = [
    { id: 'root', label: '阅读认知网络', doc_ids: [] },
    ...Array.from({ length: 40 }, (_, i) => ({
      id: `n-${i}`,
      label: `Concept ${i}`,
      doc_ids: ['d1'],
    })),
  ];
  const edges = nodes.slice(1, 25).map((n) => ({ source: 'root', target: n.id, weight: 0.7 }));
  const desktop = computeWrappedOverviewLayout({ nodes, edges }, { columnsPerRow: 6 });
  const mobile = computeWrappedOverviewLayout({ nodes, edges }, { columnsPerRow: 3 });

  const desktopRows = new Map<number, number>();
  for (const item of desktop) {
    desktopRows.set(item.y, (desktopRows.get(item.y) ?? 0) + 1);
  }
  const mobileRows = new Map<number, number>();
  for (const item of mobile) {
    mobileRows.set(item.y, (mobileRows.get(item.y) ?? 0) + 1);
  }
  assert.ok(Math.max(...desktopRows.values()) <= 6);
  assert.ok(desktopRows.size >= 7);
  assert.ok(Math.max(...mobileRows.values()) <= 3);
  assert.ok(mobileRows.size >= 14);
});
