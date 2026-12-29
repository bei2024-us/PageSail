import type { InsightTreeGenerateResponse } from '../types/insightTree';

export type LayoutNodePosition = {
  id: string;
  label: string;
  docIds: string[];
  isRoot: boolean;
  hasChildren: boolean;
  depth: number;
  width: number;
  x: number;
  y: number;
};

const HORIZONTAL_GAP = 40;
const VERTICAL_GAP = 160;
const CENTER_X = 250;
const TOP_Y = 60;
const MIN_NODE_WIDTH = 140;
const MAX_NODE_WIDTH = 312;

export function estimateInsightNodeWidth(label: string, hasChildren: boolean): number {
  let textWidth = 0;
  for (const ch of label) {
    const code = ch.codePointAt(0) ?? 0;
    // CJK / fullwidth glyphs are roughly 14px wide at 13px font size; ASCII ~8px.
    textWidth += code > 0x7f ? 14 : 8;
  }
  const paddingAndExtras = 40 + (hasChildren ? 44 : 0);
  return Math.max(MIN_NODE_WIDTH, Math.min(MAX_NODE_WIDTH, Math.ceil(textWidth + paddingAndExtras)));
}

export function computeInsightTreeLayout(data: InsightTreeGenerateResponse): LayoutNodePosition[] {
  const incomingCount = new Map<string, number>();
  const outgoing = new Map<string, string[]>();
  for (const edge of data.edges) {
    incomingCount.set(edge.target, (incomingCount.get(edge.target) || 0) + 1);
    const next = outgoing.get(edge.source) || [];
    next.push(edge.target);
    outgoing.set(edge.source, next);
  }

  const rootId = data.nodes.find((n) => n.id === 'root')?.id || data.nodes[0]?.id || 'root';
  const depthMap = new Map<string, number>([[rootId, 0]]);
  const queue = [rootId];
  while (queue.length > 0) {
    const current = queue.shift()!;
    const nextDepth = (depthMap.get(current) || 0) + 1;
    for (const nextId of outgoing.get(current) || []) {
      if (!depthMap.has(nextId)) {
        depthMap.set(nextId, nextDepth);
        queue.push(nextId);
      }
    }
  }

  const depthBuckets = new Map<number, typeof data.nodes>();
  for (const node of data.nodes) {
    const depth = depthMap.get(node.id) ?? (incomingCount.get(node.id) ? 2 : 1);
    const bucket = depthBuckets.get(depth) || [];
    bucket.push(node);
    depthBuckets.set(depth, bucket);
  }

  const positions: LayoutNodePosition[] = [];
  for (const [depth, siblings] of depthBuckets.entries()) {
    const widths = siblings.map((node) =>
      estimateInsightNodeWidth(node.label, (outgoing.get(node.id) || []).length > 0),
    );
    const totalWidth =
      widths.reduce((sum, w) => sum + w, 0) + Math.max(0, siblings.length - 1) * HORIZONTAL_GAP;
    let cursorX = CENTER_X - totalWidth / 2;
    siblings.forEach((node, index) => {
      const width = widths[index];
      const childrenCount = (outgoing.get(node.id) || []).length;
      positions.push({
        id: node.id,
        label: node.label,
        docIds: node.doc_ids || [],
        isRoot: node.id === rootId,
        hasChildren: childrenCount > 0,
        depth,
        width,
        x: Math.round(cursorX),
        y: TOP_Y + depth * VERTICAL_GAP,
      });
      cursorX += width + HORIZONTAL_GAP;
    });
  }

  return positions;
}

export function relayoutInsightRowPositions<
  T extends { id: string; position: { x: number; y: number }; hidden?: boolean; data: { label?: unknown; hasChildren?: unknown } },
>(nodes: T[]): T[] {
  const byY = new Map<number, T[]>();
  for (const node of nodes) {
    if (node.hidden) continue;
    const row = byY.get(node.position.y) ?? [];
    row.push(node);
    byY.set(node.position.y, row);
  }
  const nextXById = new Map<string, number>();
  for (const row of byY.values()) {
    const sorted = [...row].sort((a, b) => a.position.x - b.position.x);
    const widths = sorted.map((node) =>
      estimateInsightNodeWidth(String(node.data.label ?? ''), Boolean(node.data.hasChildren)),
    );
    const totalWidth =
      widths.reduce((sum, w) => sum + w, 0) + Math.max(0, sorted.length - 1) * HORIZONTAL_GAP;
    let cursorX = CENTER_X - totalWidth / 2;
    sorted.forEach((node, index) => {
      nextXById.set(node.id, Math.round(cursorX));
      cursorX += widths[index] + HORIZONTAL_GAP;
    });
  }
  return nodes.map((node) => {
    const nextX = nextXById.get(node.id);
    if (nextX === undefined || nextX === node.position.x) return node;
    return { ...node, position: { ...node.position, x: nextX } };
  });
}

export function computeWrappedOverviewLayout(
  data: InsightTreeGenerateResponse,
  options: { columnsPerRow?: number; horizontalGap?: number; verticalGap?: number; tierGap?: number } = {},
): LayoutNodePosition[] {
  const columnsPerRow = Math.max(1, Math.floor(options.columnsPerRow ?? 6));
  const hGap = options.horizontalGap ?? 28;
  const rowGap = options.verticalGap ?? 96;
  const tierGap = options.tierGap ?? 124;

  const incomingCount = new Map<string, number>();
  const outgoing = new Map<string, string[]>();
  for (const edge of data.edges) {
    incomingCount.set(edge.target, (incomingCount.get(edge.target) || 0) + 1);
    const next = outgoing.get(edge.source) || [];
    next.push(edge.target);
    outgoing.set(edge.source, next);
  }

  const rootId = data.nodes.find((n) => n.id === 'root')?.id || data.nodes[0]?.id || 'root';
  const depthMap = new Map<string, number>([[rootId, 0]]);
  const queue = [rootId];
  while (queue.length > 0) {
    const current = queue.shift()!;
    const nextDepth = (depthMap.get(current) || 0) + 1;
    for (const nextId of outgoing.get(current) || []) {
      if (!depthMap.has(nextId)) {
        depthMap.set(nextId, nextDepth);
        queue.push(nextId);
      }
    }
  }

  const depthBuckets = new Map<number, typeof data.nodes>();
  for (const node of data.nodes) {
    const depth = depthMap.get(node.id) ?? (incomingCount.get(node.id) ? 2 : 1);
    const bucket = depthBuckets.get(depth) || [];
    bucket.push(node);
    depthBuckets.set(depth, bucket);
  }

  const positions: LayoutNodePosition[] = [];
  let cursorY = TOP_Y;
  const sortedDepths = [...depthBuckets.keys()].sort((a, b) => a - b);
  for (let dIdx = 0; dIdx < sortedDepths.length; dIdx += 1) {
    const depth = sortedDepths[dIdx];
    const siblings = depthBuckets.get(depth) || [];
    for (let start = 0; start < siblings.length; start += columnsPerRow) {
      const rowNodes = siblings.slice(start, start + columnsPerRow);
      const widths = rowNodes.map((node) =>
        estimateInsightNodeWidth(node.label, (outgoing.get(node.id) || []).length > 0),
      );
      const totalWidth = widths.reduce((sum, w) => sum + w, 0) + Math.max(0, rowNodes.length - 1) * hGap;
      let cursorX = CENTER_X - totalWidth / 2;
      rowNodes.forEach((node, index) => {
        const width = widths[index];
        const childrenCount = (outgoing.get(node.id) || []).length;
        positions.push({
          id: node.id,
          label: node.label,
          docIds: node.doc_ids || [],
          isRoot: node.id === rootId,
          hasChildren: childrenCount > 0,
          depth,
          width,
          x: Math.round(cursorX),
          y: Math.round(cursorY),
        });
        cursorX += width + hGap;
      });
      const isLastRowInDepth = start + columnsPerRow >= siblings.length;
      cursorY += isLastRowInDepth ? tierGap : rowGap;
    }
  }

  return positions;
}
