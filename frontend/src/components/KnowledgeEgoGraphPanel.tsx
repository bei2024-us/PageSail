import React, { useMemo } from 'react';
import {
  Background,
  BackgroundVariant,
  Handle,
  Position,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  type Edge,
  type Node,
  type NodeProps,
} from '@xyflow/react';
import { ChevronRight, Maximize, ZoomIn, ZoomOut } from 'lucide-react';
import {
  computeEgoGraphLayout,
  NODE_TYPE_LABELS,
  RELATION_TYPE_LABELS,
} from '../lib/egoGraphLayout';
import { cn } from '../lib/utils';
import type {
  KnowledgeEdgeItem,
  KnowledgeNodeItem,
} from '../types/knowledgeGraph';

const FLOW_PRO_OPTIONS = { hideAttribution: true };
const FIT_OPTIONS = { padding: 0.24 };

function EgoNodeCard({ data }: NodeProps) {
  const isCenter = Boolean(data.isCenter);
  const isConflict = Boolean(data.isConflict);
  const nodeType = data.nodeType as KnowledgeNodeItem['node_type'];
  const relationLabel = data.relationLabel as string | null;

  return (
    <div
      className={cn(
        'relative flex min-h-11 max-w-[200px] cursor-pointer flex-col justify-center rounded-[var(--ps-radius-panel)] border px-3.5 py-2 transition-colors',
        isCenter
          ? 'border-[var(--ps-accent)] bg-[var(--ps-accent)] text-[color:var(--ps-accent-ink)] shadow-sm'
          : isConflict
            ? 'border-[var(--ps-warn)] bg-[var(--ps-surface)] text-[color:var(--ps-ink)]'
            : 'border-[var(--ps-border-strong)] bg-[var(--ps-surface)] text-[color:var(--ps-ink)] hover:border-[var(--ps-accent)]',
      )}
    >
      <Handle type="target" position={Position.Top} className="opacity-0" />
      <div className="flex items-center gap-1.5 text-[10.5px] opacity-80">
        <span>{NODE_TYPE_LABELS[nodeType] || '概念'}</span>
        {!isCenter && relationLabel && (
          <>
            <span aria-hidden="true">·</span>
            <span className={isConflict ? 'text-[color:var(--ps-warn)] font-medium' : ''}>
              {relationLabel}
            </span>
          </>
        )}
      </div>
      <span className="truncate text-[13px] font-medium" title={String(data.label ?? '')}>
        {String(data.label ?? '')}
      </span>
      <Handle type="source" position={Position.Bottom} className="opacity-0" />
    </div>
  );
}

const egoNodeTypes = { egoCard: EgoNodeCard };

function EgoControls() {
  const { zoomIn, zoomOut, fitView } = useReactFlow();
  return (
    <div className="ps-card-elevated absolute right-3 top-3 z-10 flex items-center p-1">
      <button
        type="button"
        onClick={() => zoomIn()}
        aria-label="放大"
        className="ps-btn-ghost flex min-h-11 min-w-11 items-center justify-center p-0 sm:min-h-9 sm:min-w-9"
      >
        <ZoomIn className="size-4" aria-hidden="true" />
      </button>
      <button
        type="button"
        onClick={() => zoomOut()}
        aria-label="缩小"
        className="ps-btn-ghost flex min-h-11 min-w-11 items-center justify-center p-0 sm:min-h-9 sm:min-w-9"
      >
        <ZoomOut className="size-4" aria-hidden="true" />
      </button>
      <div className="mx-1 h-4 w-px bg-[var(--ps-border)]" />
      <button
        type="button"
        onClick={() => fitView({ duration: 400, padding: 0.24 })}
        aria-label="适应画布"
        className="ps-btn-ghost flex min-h-11 min-w-11 items-center justify-center p-0 sm:min-h-9 sm:min-w-9"
      >
        <Maximize className="size-4" aria-hidden="true" />
      </button>
    </div>
  );
}

export interface KnowledgeEgoGraphPanelProps {
  centerNode: KnowledgeNodeItem;
  nodes: KnowledgeNodeItem[];
  edges: KnowledgeEdgeItem[];
  trail: KnowledgeNodeItem[];
  loading: boolean;
  truncatedNeighbors: number;
  viewportWidth: number;
  onSelectCenter: (node: KnowledgeNodeItem) => void;
  onReturnOverview: () => void;
}

function EgoGraphInner({
  centerNode,
  nodes,
  edges,
  trail,
  loading,
  truncatedNeighbors,
  viewportWidth,
  onSelectCenter,
  onReturnOverview,
}: KnowledgeEgoGraphPanelProps) {
  const layout = useMemo(
    () =>
      computeEgoGraphLayout(centerNode, nodes, edges, {
        viewportWidth,
      }),
    [centerNode, nodes, edges, viewportWidth],
  );

  const flowNodes: Node[] = useMemo(
    () =>
      layout.positions.map((pos) => ({
        id: pos.id,
        type: 'egoCard',
        position: { x: pos.x, y: pos.y },
        data: {
          label: pos.node.label,
          nodeType: pos.node.node_type,
          isCenter: pos.isCenter,
          isConflict: pos.isConflict,
          relationLabel: pos.relationType ? RELATION_TYPE_LABELS[pos.relationType] : null,
          rawNode: pos.node,
        },
      })),
    [layout.positions],
  );

  const flowEdges: Edge[] = useMemo(() => {
    const visible = new Set([centerNode.id, ...layout.visibleNeighborIds]);
    return edges
      .filter((edge) => visible.has(edge.source) && visible.has(edge.target))
      .map((edge) => ({
        id: edge.id,
        source: edge.source,
        target: edge.target,
        label: RELATION_TYPE_LABELS[edge.relation_type],
        labelStyle: {
          fontSize: 11,
          fill: edge.is_conflict ? 'var(--ps-warn)' : 'var(--ps-ink-muted)',
        },
        style: {
          stroke: edge.is_conflict ? 'var(--ps-warn)' : 'var(--ps-accent)',
          strokeWidth: edge.is_conflict ? 2.4 : Math.max(1.2, 0.9 + edge.weight * 1.4),
          strokeDasharray: edge.is_conflict ? '6 4' : undefined,
          opacity: edge.is_conflict ? 0.95 : 0.72,
        },
      }));
  }, [centerNode.id, edges, layout.visibleNeighborIds]);

  const totalTruncated = Math.max(truncatedNeighbors, layout.truncatedCount);

  return (
    <div className="flex flex-col">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--ps-border)] px-4 py-2 text-[12.5px]">
        <nav aria-label="聚焦路径" className="min-w-0">
          <ol className="flex flex-wrap items-center gap-1 list-none p-0 m-0">
            <li className="flex items-center">
              <button
                type="button"
                onClick={onReturnOverview}
                className="min-h-11 px-1.5 text-[color:var(--ps-accent)] hover:underline sm:min-h-8"
              >
                L1 总览
              </button>
            </li>
            {trail.slice(-3).map((item, idx, arr) => {
              const isCurrent = idx === arr.length - 1;
              return (
                <li key={item.id} className="flex items-center gap-1 min-w-0">
                  <ChevronRight className="size-3.5 shrink-0 text-[var(--ps-ink-muted)]" aria-hidden="true" />
                  <button
                    type="button"
                    aria-current={isCurrent ? 'page' : undefined}
                    onClick={() => onSelectCenter(item)}
                    className={cn(
                      'min-h-11 max-w-[140px] truncate px-1 sm:min-h-8',
                      isCurrent
                        ? 'font-semibold text-[var(--ps-ink)]'
                        : 'text-[color:var(--ps-ink-secondary)] hover:underline',
                    )}
                  >
                    {item.label}
                  </button>
                </li>
              );
            })}
          </ol>
        </nav>
        {totalTruncated > 0 && (
          <span className="text-[11.5px] text-[color:var(--ps-ink-muted)] tabular-nums shrink-0">
            已按权重折叠 {totalTruncated} 个弱关联节点
          </span>
        )}
      </div>

      <div className="relative h-[500px] min-h-[500px] bg-[var(--ps-bg-subtle)]/60">
        <ReactFlow
          key={centerNode.id}
          nodes={flowNodes}
          edges={flowEdges}
          nodeTypes={egoNodeTypes}
          onNodeClick={(_, flowNode) => {
            const target = flowNode.data?.rawNode as KnowledgeNodeItem | undefined;
            if (target && target.id !== centerNode.id) {
              onSelectCenter(target);
            }
          }}
          fitView
          fitViewOptions={FIT_OPTIONS}
          minZoom={0.3}
          maxZoom={2}
          nodesDraggable={false}
          nodesConnectable={false}
          elementsSelectable={false}
          onlyRenderVisibleElements
          proOptions={FLOW_PRO_OPTIONS}
        >
          <Background color="var(--ps-border-strong)" gap={24} size={1.5} variant={BackgroundVariant.Dots} />
          <EgoControls />
        </ReactFlow>
        {loading && (
          <div className="pointer-events-none absolute inset-0 z-20 grid place-items-center">
            <div className="ps-card px-4 py-2.5 text-sm text-[color:var(--ps-ink-secondary)]">
              正在加载 1 跳关系网...
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

export function KnowledgeEgoGraphPanel(props: KnowledgeEgoGraphPanelProps) {
  return (
    <ReactFlowProvider>
      <EgoGraphInner {...props} />
    </ReactFlowProvider>
  );
}
