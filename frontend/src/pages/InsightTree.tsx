import React, { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ReactFlow,
  ReactFlowProvider,
  useNodesState,
  useEdgesState,
  useReactFlow,
  Background,
  BackgroundVariant,
  Handle,
  Position,
  type NodeProps,
  type Edge,
  type Node,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { ArrowLeft, Maximize, RotateCw, Sparkles, ZoomIn, ZoomOut } from 'lucide-react';
import { EXPLORE_TABS, SectionSubNav } from '../components/SectionSubNav';
import { KnowledgeEvidenceInspector } from '../components/KnowledgeEvidenceInspector';
import { KnowledgeEgoGraphPanel } from '../components/KnowledgeEgoGraphPanel';
import {
  enhanceKnowledgeGraph,
  fetchKnowledgeEgoGraph,
  fetchKnowledgeGraphOverview,
  fetchKnowledgeNodeEvidence,
  syncKnowledgeGraph,
} from '../api/knowledgeGraph';
import { generateInsightTree } from '../api/insightTree';
import { fetchDocuments } from '../api/documents';
import { readCachedDocuments } from '../offline/documentRepository';
import {
  convertLegacyTreeToOverview,
  readGraphSnapshotV2,
  writeGraphSnapshotV2,
  writeInsightSnapshot,
} from '../offline/insightSnapshot';
import { NODE_TYPE_LABELS, type PodcastBridgeConfig } from '../lib/egoGraphLayout';
import { computeWrappedOverviewLayout } from '../lib/insightTreeLayout';
import { cn } from '../lib/utils';
import { useAppStore } from '../store/useAppStore';
import { evidenceRefToReaderTarget, type EvidenceRef } from '../types/evidence';
import type { AppView } from '../lib/navigation';
import type { DocumentItem } from '../types/document';
import type {
  KnowledgeEdgeItem,
  KnowledgeGraphOverviewResponse,
  KnowledgeNodeItem,
  RelationFilterGroup,
} from '../types/knowledgeGraph';
import { RELATION_FILTER_GROUPS } from '../types/knowledgeGraph';
import type { PodcastEpisodeItem } from '../types/podcastStudio';
import { episodeToTranscriptItems } from '../lib/podcastEpisodePlayback';

const PodcastQuickGenerateModal = lazy(() => import('../components/PodcastQuickGenerateModal'));

const FLOW_FIT_VIEW_OPTIONS = { padding: 0.2 };
const FLOW_PRO_OPTIONS = { hideAttribution: true };

const FILTER_OPTIONS: Array<{ key: RelationFilterGroup; label: string }> = [
  { key: 'all', label: '全部' },
  { key: 'conflict', label: '冲突对照' },
  { key: 'support', label: '支持依赖' },
  { key: 'memory', label: '笔记记忆' },
  { key: 'document', label: '文档关联' },
];

type ViewMode = 'overview' | 'ego';

function mapDocumentsById(docs: DocumentItem[]): Record<string, DocumentItem> {
  return docs.reduce<Record<string, DocumentItem>>((acc, item) => {
    acc[item.id] = item;
    return acc;
  }, {});
}

function buildOverviewLayout(
  overview: KnowledgeGraphOverviewResponse,
  viewportWidth = 1280,
): { nodes: Node[]; edges: Edge[] } {
  const nonDocNodes = overview.nodes.filter((n) => n.node_type !== 'document');
  const displayNodes = nonDocNodes.length >= 2 ? overview.nodes : overview.nodes;
  const layoutData = {
    nodes: [
      { id: 'root', label: '阅读认知网络', doc_ids: [] },
      ...displayNodes.map((n) => ({ id: n.id, label: n.label, doc_ids: n.doc_ids })),
    ],
    edges: [
      ...displayNodes
        .filter((n) => n.node_type !== 'document' || nonDocNodes.length === 0)
        .slice(0, 12)
        .map((n) => ({ source: 'root', target: n.id, weight: 0.7 })),
      ...overview.edges.map((e) => ({
        source: e.source,
        target: e.target,
        weight: e.weight,
      })),
    ],
  };

  const nodesById = new Map(displayNodes.map((n) => [n.id, n]));
  const positioned = computeWrappedOverviewLayout(layoutData, {
    columnsPerRow: viewportWidth < 640 ? 3 : 6,
  });
  const nodes: Node[] = positioned.map((item) => {
    const raw = nodesById.get(item.id);
    return {
      id: item.id,
      type: 'techZen',
      position: { x: item.x, y: item.y },
      data: {
        label: item.label,
        isRoot: item.isRoot,
        nodeType: raw?.node_type ?? null,
        hasConflict: Boolean(raw && raw.conflict_count > 0),
        rawNode: raw ?? null,
      },
    };
  });

  const edgeByPair = new Map<string, KnowledgeEdgeItem>();
  for (const e of overview.edges) {
    edgeByPair.set(`${e.source}::${e.target}`, e);
  }
  const visibleIds = new Set(nodes.map((n) => n.id));
  const edges: Edge[] = layoutData.edges
    .filter((edge) => visibleIds.has(edge.source) && visibleIds.has(edge.target))
    .map((edge, idx) => {
      const raw = edgeByPair.get(`${edge.source}::${edge.target}`);
      const isConflict = Boolean(raw?.is_conflict);
      return {
        id: raw?.id || `e-${edge.source}-${edge.target}-${idx}`,
        source: edge.source,
        target: edge.target,
        type: 'smoothstep',
        style: {
          stroke: isConflict ? 'var(--ps-warn)' : 'var(--ps-ink-muted)',
          strokeWidth: isConflict ? 2.4 : Math.max(1.2, Math.min(3.0, 0.9 + edge.weight * 1.8)),
          strokeDasharray: isConflict ? '6 4' : undefined,
          opacity: isConflict ? 0.92 : Math.max(0.38, Math.min(0.85, 0.28 + edge.weight * 0.62)),
        },
      };
    });

  return { nodes, edges };
}

const TechZenNode = ({ data }: NodeProps) => {
  const isRoot = Boolean(data.isRoot);
  const hasConflict = Boolean(data.hasConflict);
  const nodeType = data.nodeType as KnowledgeNodeItem['node_type'] | null;
  const label = String(data.label ?? '');

  return (
    <div
      className={cn(
        'relative flex min-h-11 cursor-pointer items-center gap-2 rounded-[var(--ps-radius-panel)] border px-4 py-2 transition-colors',
        isRoot
          ? 'border-[var(--ps-accent)] bg-[var(--ps-accent)] text-[color:var(--ps-accent-ink)]'
          : hasConflict
            ? 'border-[var(--ps-warn)] bg-[var(--ps-surface)] text-[color:var(--ps-ink)] hover:border-[var(--ps-accent)]'
            : 'border-[var(--ps-border-strong)] bg-[var(--ps-surface)] text-[color:var(--ps-ink)] hover:border-[var(--ps-accent)]',
      )}
    >
      <Handle type="target" position={Position.Top} className="opacity-0" />
      {!isRoot && nodeType && (
        <span className="shrink-0 text-[10.5px] text-[color:var(--ps-ink-muted)]">
          {NODE_TYPE_LABELS[nodeType]}
        </span>
      )}
      <span title={label} className="max-w-[220px] truncate text-[13px] font-medium">
        {label}
      </span>
      <Handle type="source" position={Position.Bottom} className="opacity-0" />
    </div>
  );
};

const nodeTypes = { techZen: TechZenNode };

const ControlsPanel = () => {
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
        onClick={() => fitView({ duration: 500 })}
        aria-label="适应画布"
        className="ps-btn-ghost flex min-h-11 min-w-11 items-center justify-center p-0 sm:min-h-9 sm:min-w-9"
      >
        <Maximize className="size-4" aria-hidden="true" />
      </button>
    </div>
  );
};

type InsightTreeProps = {
  onBack?: () => void;
  onNavigate?: (view: AppView) => void;
  onOpenDocument?: (document: DocumentItem) => void;
};

const InsightTreeFlow = ({ onBack, onNavigate, onOpenDocument }: InsightTreeProps) => {
  const ensureDocumentDetail = useAppStore((state) => state.ensureDocumentDetail);
  const setPendingWormholeTarget = useAppStore((state) => state.setPendingWormholeTarget);
  const setAudioData = useAppStore((state) => state.setAudioData);
  const seekTo = useAppStore((state) => state.seekTo);

  const [nodes, setNodes, onNodesChange] = useNodesState<Node>([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>([]);
  const [overview, setOverview] = useState<KnowledgeGraphOverviewResponse | null>(null);
  const [viewMode, setViewMode] = useState<ViewMode>('overview');
  const [relationFilter, setRelationFilter] = useState<RelationFilterGroup>('all');
  const [isLoading, setIsLoading] = useState(true);
  const [isEnhancing, setIsEnhancing] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [lastUpdatedAt, setLastUpdatedAt] = useState<Date | null>(null);
  const [isUsingSnapshot, setIsUsingSnapshot] = useState(false);
  const [documentsById, setDocumentsById] = useState<Record<string, DocumentItem>>(() =>
    mapDocumentsById(readCachedDocuments()),
  );
  const [viewportWidth, setViewportWidth] = useState<number>(() =>
    typeof window !== 'undefined' ? window.innerWidth : 1280,
  );

  // Selected node & L2 Ego-Graph state
  const [selectedNode, setSelectedNode] = useState<KnowledgeNodeItem | null>(null);
  const [egoTrail, setEgoTrail] = useState<KnowledgeNodeItem[]>([]);
  const [egoNodes, setEgoNodes] = useState<KnowledgeNodeItem[]>([]);
  const [egoEdges, setEgoEdges] = useState<KnowledgeEdgeItem[]>([]);
  const [egoTruncated, setEgoTruncated] = useState(0);
  const [egoLoading, setEgoLoading] = useState(false);

  // L3 Evidence state
  const [evidenceRefs, setEvidenceRefs] = useState<EvidenceRef[]>([]);
  const [evidenceLoading, setEvidenceLoading] = useState(false);
  const requestSeqRef = useRef(0);

  // Podcast studio bridge state
  const [bridgeConfig, setBridgeConfig] = useState<PodcastBridgeConfig | null>(null);
  const [bridgeOpen, setBridgeOpen] = useState(false);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onResize = () => setViewportWidth(window.innerWidth);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const isCompactViewport = viewportWidth < 640;

  const applyOverview = useCallback(
    (next: KnowledgeGraphOverviewResponse) => {
      setOverview(next);
      const layout = buildOverviewLayout(next, viewportWidth);
      setNodes(layout.nodes);
      setEdges(layout.edges);
    },
    [setEdges, setNodes, viewportWidth],
  );

  useEffect(() => {
    if (!overview) return;
    const layout = buildOverviewLayout(overview, isCompactViewport ? 390 : 1280);
    setNodes(layout.nodes);
    setEdges(layout.edges);
  }, [isCompactViewport, overview, setEdges, setNodes]);

  const loadGraph = useCallback(
    async (options: { sync?: boolean; filter?: RelationFilterGroup } = {}) => {
      const activeFilter = options.filter ?? relationFilter;
      const relationTypes = RELATION_FILTER_GROUPS[activeFilter] ?? undefined;
      setIsLoading(true);
      setLoadError(null);
      setNotice(null);
      try {
        const next = options.sync
          ? (await syncKnowledgeGraph({})).overview
          : await fetchKnowledgeGraphOverview({ maxNodes: 40, relationTypes });
        applyOverview(next);
        setLastUpdatedAt(new Date(next.updated_at || Date.now()));
        setIsUsingSnapshot(false);
        void writeGraphSnapshotV2(next);
      } catch {
        // Fallback 1: legacy /api/v1/insight-tree/generate
        try {
          const legacy = await generateInsightTree({ max_nodes: 20 });
          const converted = convertLegacyTreeToOverview(legacy);
          applyOverview(converted);
          setLastUpdatedAt(new Date(converted.updated_at));
          setIsUsingSnapshot(false);
          writeInsightSnapshot(legacy);
          void writeGraphSnapshotV2(converted);
        } catch (legacyError) {
          // Fallback 2: offline GraphSnapshotV2 (or V1 converted)
          const snapshot = await readGraphSnapshotV2();
          if (snapshot) {
            applyOverview(snapshot.overview);
            setLastUpdatedAt(new Date(snapshot.updatedAt));
            setIsUsingSnapshot(true);
            setLoadError(null);
          } else {
            setLoadError(legacyError instanceof Error ? legacyError.message : '图谱加载失败');
            setNodes([]);
            setEdges([]);
          }
        }
      } finally {
        setIsLoading(false);
      }
    },
    [applyOverview, relationFilter, setEdges, setNodes],
  );

  useEffect(() => {
    void loadGraph({ filter: 'all' });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    let active = true;
    fetchDocuments()
      .then((docs) => {
        if (active) setDocumentsById(mapDocumentsById(docs));
      })
      .catch(() => {
        if (active) setDocumentsById(mapDocumentsById(readCachedDocuments()));
      });
    return () => {
      active = false;
    };
  }, []);

  const loadLocalNeighborSubset = useCallback(
    (center: KnowledgeNodeItem, filter: RelationFilterGroup) => {
      if (!overview) return;
      const allowed = RELATION_FILTER_GROUPS[filter];
      const incident = overview.edges.filter((e) => {
        const touches = e.source === center.id || e.target === center.id;
        if (!touches) return false;
        return !allowed || allowed.includes(e.relation_type);
      });
      const neighborIds = new Set<string>([center.id]);
      for (const e of incident) {
        neighborIds.add(e.source);
        neighborIds.add(e.target);
      }
      setEgoNodes(overview.nodes.filter((n) => neighborIds.has(n.id)));
      setEgoEdges(incident);
      setEgoTruncated(0);
    },
    [overview],
  );

  const inspectNode = useCallback(
    (node: KnowledgeNodeItem, options: { openEgo?: boolean; pushTrail?: boolean } = {}) => {
      const seq = requestSeqRef.current + 1;
      requestSeqRef.current = seq;
      setSelectedNode(node);
      setEvidenceLoading(true);
      setEvidenceRefs([]);

      if (options.openEgo) {
        setViewMode('ego');
        setEgoTrail((prev) => {
          if (!options.pushTrail) return [node];
          const existingIdx = prev.findIndex((item) => item.id === node.id);
          if (existingIdx >= 0) return prev.slice(0, existingIdx + 1);
          return [...prev, node];
        });
      }

      loadLocalNeighborSubset(node, relationFilter);

      if (overview?.persisted) {
        setEgoLoading(Boolean(options.openEgo));
        const relationTypes = RELATION_FILTER_GROUPS[relationFilter] ?? undefined;
        Promise.allSettled([
          fetchKnowledgeNodeEvidence(node.id),
          options.openEgo ? fetchKnowledgeEgoGraph(node.id, { maxNeighbors: 20, relationTypes }) : Promise.resolve(null),
        ]).then(([evResult, egoResult]) => {
          if (requestSeqRef.current !== seq) return;
          if (evResult.status === 'fulfilled') {
            setEvidenceRefs(evResult.value.evidence_refs);
          }
          if (egoResult.status === 'fulfilled' && egoResult.value) {
            setEgoNodes(egoResult.value.nodes);
            setEgoEdges(egoResult.value.edges);
            setEgoTruncated(egoResult.value.truncated_neighbors);
            if (evResult.status !== 'fulfilled') {
              setEvidenceRefs(egoResult.value.evidence_refs);
            }
          }
          setEvidenceLoading(false);
          setEgoLoading(false);
        });
      } else {
        setEvidenceLoading(false);
        setEgoLoading(false);
      }
    },
    [loadLocalNeighborSubset, overview?.persisted, relationFilter],
  );

  const neighborEntries = useMemo(() => {
    if (!selectedNode) return [];
    const sourceNodes = viewMode === 'ego' && egoNodes.length > 0 ? egoNodes : overview?.nodes ?? [];
    const sourceEdges = viewMode === 'ego' && egoEdges.length > 0 ? egoEdges : overview?.edges ?? [];
    const nodesById = new Map(sourceNodes.map((n) => [n.id, n]));
    const allowed = RELATION_FILTER_GROUPS[relationFilter];
    return sourceEdges
      .filter((e) => {
        const touches = e.source === selectedNode.id || e.target === selectedNode.id;
        return touches && (!allowed || allowed.includes(e.relation_type));
      })
      .map((edge) => {
        const otherId = edge.source === selectedNode.id ? edge.target : edge.source;
        const other = nodesById.get(otherId);
        return other ? { node: other, edge } : null;
      })
      .filter((entry): entry is { node: KnowledgeNodeItem; edge: KnowledgeEdgeItem } => entry !== null);
  }, [egoEdges, egoNodes, overview, relationFilter, selectedNode, viewMode]);

  const handleFilterChange = (next: RelationFilterGroup) => {
    setRelationFilter(next);
    if (viewMode === 'ego' && selectedNode) {
      loadLocalNeighborSubset(selectedNode, next);
    } else {
      void loadGraph({ filter: next });
    }
  };

  const handleEnhance = async () => {
    setIsEnhancing(true);
    setNotice(null);
    try {
      const result = await enhanceKnowledgeGraph({ max_claims: 6 });
      applyOverview(result.overview);
      setLastUpdatedAt(new Date(result.overview.updated_at || Date.now()));
      void writeGraphSnapshotV2(result.overview);
      if (result.enhanced_by === 'llm_byok') {
        setNotice(
          `语义增强完成：新增 ${result.added_nodes} 个观点/方法节点、${result.added_edges} 条关系` +
            (result.dropped_ungrounded > 0 ? `（已过滤 ${result.dropped_ungrounded} 条无证据项）` : ''),
        );
      } else {
        setNotice(
          result.fallback_reason === 'byok_not_configured'
            ? '未配置 BYOK 模型密钥，已保持确定性知识图谱。'
            : 'BYOK 语义增强暂不可用，已自动回退到确定性图谱。',
        );
      }
    } catch {
      setNotice('语义增强失败，请稍后重试。');
    } finally {
      setIsEnhancing(false);
    }
  };

  const handleJumpToEvidence = useCallback(
    (ref: EvidenceRef) => {
      const target = evidenceRefToReaderTarget(ref);
      const doc = documentsById[target.docId];
      if (!doc) return;
      void ensureDocumentDetail(doc)
        .then((detailed) => {
          setPendingWormholeTarget({
            docId: target.docId,
            paragraphId: target.paragraphId,
            paragraphIndex: target.paragraphIndex ?? 0,
            paragraphPreview: target.snippet,
            triggeredAt: Date.now(),
          });
          onOpenDocument?.(detailed || doc);
        })
        .catch(() => {
          onOpenDocument?.(doc);
        });
    },
    [documentsById, ensureDocumentDetail, onOpenDocument, setPendingWormholeTarget],
  );

  const availableDocs = useMemo(
    () =>
      Object.values(documentsById).map((doc) => ({
        id: doc.id,
        title: doc.title || '未命名文档',
      })),
    [documentsById],
  );

  const stats = overview?.stats;

  return (
    <div className="grid min-h-dvh grid-rows-[auto_1fr] bg-[var(--ps-bg)] text-[color:var(--ps-ink)]">
      <SectionSubNav
        eyebrow="Explore"
        title="知识探索"
        description="从文档与学习记忆中沉淀概念关系网，支持局部聚焦与证据回跳。"
        tabs={EXPLORE_TABS}
        activeView="tree"
        onNavigate={onNavigate ?? (() => onBack?.())}
        actions={(
          <>
            {onBack && (
              <button
                type="button"
                onClick={onBack}
                className="ps-btn-ghost flex min-h-11 min-w-11 items-center justify-center p-0 md:hidden"
                aria-label="返回"
              >
                <ArrowLeft className="size-4" aria-hidden="true" />
              </button>
            )}
            <span className="text-xs tabular-nums text-[color:var(--ps-ink-muted)] hidden sm:inline">
              {lastUpdatedAt
                ? `更新于 ${lastUpdatedAt.toLocaleTimeString('zh-CN', { hour12: false })}`
                : '尚未生成'}
            </span>
            {isUsingSnapshot && (
              <span className="ps-tag bg-[var(--ps-warn-soft)] text-[color:var(--ps-warn)]">
                离线快照
              </span>
            )}
            <button
              type="button"
              onClick={() => void handleEnhance()}
              disabled={isEnhancing || isLoading}
              className="ps-btn-ghost min-h-11 px-3 text-sm disabled:opacity-60 sm:min-h-9"
            >
              <Sparkles className={cn('size-4', isEnhancing && 'animate-pulse')} aria-hidden="true" />
              <span>{isEnhancing ? '增强中…' : 'BYOK 增强'}</span>
            </button>
            <button
              type="button"
              onClick={() => void loadGraph({ sync: true })}
              disabled={isLoading}
              className="ps-btn-secondary min-h-11 px-3 text-sm disabled:opacity-60 sm:min-h-9"
            >
              <RotateCw className={cn('size-4', isLoading && 'animate-spin')} aria-hidden="true" />
              <span>同步图谱</span>
            </button>
          </>
        )}
      />

      <div className="mx-auto w-full max-w-[1160px] px-4 sm:px-6 lg:px-10 py-6 space-y-4">
        {notice && (
          <div className="ps-card-subtle px-4 py-2.5 text-[12.5px] text-[color:var(--ps-ink-secondary)]">
            {notice}
          </div>
        )}

        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div
            role="tablist"
            aria-label="图谱视图切换"
            className="inline-flex items-center gap-4 border-b border-[var(--ps-border)]"
          >
            <button
              type="button"
              role="tab"
              aria-selected={viewMode === 'overview'}
              onClick={() => setViewMode('overview')}
              className={cn(
                'relative min-h-11 px-1 text-[13.5px] font-medium transition-colors sm:min-h-10',
                viewMode === 'overview'
                  ? 'text-[color:var(--ps-accent)] after:absolute after:inset-x-0 after:bottom-0 after:border-b-2 after:border-[var(--ps-accent)]'
                  : 'text-[color:var(--ps-ink-muted)] hover:text-[color:var(--ps-ink)]',
              )}
            >
              L1 知识总览
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={viewMode === 'ego'}
              disabled={!selectedNode && !overview?.nodes.length}
              onClick={() => {
                const target =
                  selectedNode ||
                  overview?.nodes.find((n) => n.node_type !== 'document') ||
                  overview?.nodes[0];
                if (target) inspectNode(target, { openEgo: true, pushTrail: false });
              }}
              className={cn(
                'relative min-h-11 px-1 text-[13.5px] font-medium transition-colors disabled:opacity-50 sm:min-h-10',
                viewMode === 'ego'
                  ? 'text-[color:var(--ps-accent)] after:absolute after:inset-x-0 after:bottom-0 after:border-b-2 after:border-[var(--ps-accent)]'
                  : 'text-[color:var(--ps-ink-muted)] hover:text-[color:var(--ps-ink)]',
              )}
            >
              L2 局部聚焦
            </button>
          </div>

          <div
            role="group"
            aria-label="关系筛选"
            className="flex items-center gap-2 overflow-x-auto pb-1 sm:pb-0"
          >
            {FILTER_OPTIONS.map((item) => {
              const active = relationFilter === item.key;
              return (
                <button
                  key={item.key}
                  type="button"
                  aria-pressed={active}
                  onClick={() => handleFilterChange(item.key)}
                  className={cn(
                    'shrink-0 min-h-11 rounded-full border px-3.5 text-[12.5px] font-medium transition-colors sm:min-h-9',
                    active
                      ? 'border-[var(--ps-accent)] bg-[var(--ps-accent-soft)] text-[color:var(--ps-accent)]'
                      : 'border-[var(--ps-border)] bg-[var(--ps-surface)] text-[color:var(--ps-ink-secondary)] hover:border-[var(--ps-accent)]',
                  )}
                >
                  {item.label}
                </button>
              );
            })}
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
          <section className="lg:col-span-8 ps-card overflow-hidden">
            {viewMode === 'ego' && selectedNode ? (
              <KnowledgeEgoGraphPanel
                centerNode={selectedNode}
                nodes={egoNodes.length > 0 ? egoNodes : overview?.nodes ?? []}
                edges={egoEdges.length > 0 ? egoEdges : overview?.edges ?? []}
                trail={egoTrail}
                loading={egoLoading}
                truncatedNeighbors={egoTruncated}
                viewportWidth={viewportWidth}
                onSelectCenter={(node) => inspectNode(node, { openEgo: true, pushTrail: true })}
                onReturnOverview={() => setViewMode('overview')}
              />
            ) : (
              <>
                <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between px-4 py-2.5 sm:py-0 sm:min-h-11 border-b border-[var(--ps-border)] text-[12.5px] text-[var(--ps-ink-muted)]">
                  <span>概念、观点与文档关系网（点击节点查看证据与聚焦）</span>
                  <span className="tabular-nums shrink-0">
                    {stats
                      ? `${stats.total_nodes} 节点 · ${stats.total_edges} 关系`
                      : `${nodes.length} 节点 · ${edges.length} 连线`}
                  </span>
                </div>
                <div className="relative h-[500px] min-h-[500px] bg-[var(--ps-bg-subtle)]/60">
                  <div className="absolute inset-0">
                    <ReactFlow
                      nodes={nodes}
                      edges={edges}
                      onNodesChange={onNodesChange}
                      onEdgesChange={onEdgesChange}
                      onNodeClick={(_, flowNode) => {
                        const raw = flowNode.data?.rawNode as KnowledgeNodeItem | null | undefined;
                        if (!raw) return;
                        inspectNode(raw, { openEgo: false });
                      }}
                      nodeTypes={nodeTypes}
                      fitView
                      fitViewOptions={FLOW_FIT_VIEW_OPTIONS}
                      minZoom={0.2}
                      maxZoom={2}
                      nodesDraggable={false}
                      nodesConnectable={false}
                      elementsSelectable={false}
                      onlyRenderVisibleElements
                      proOptions={FLOW_PRO_OPTIONS}
                    >
                      <Background
                        color="var(--ps-border-strong)"
                        gap={24}
                        size={1.5}
                        variant={BackgroundVariant.Dots}
                      />
                      <ControlsPanel />
                    </ReactFlow>
                  </div>
                  {isLoading && (
                    <div className="absolute inset-0 z-20 grid place-items-center pointer-events-none">
                      <div className="ps-card px-4 py-3 text-sm text-[color:var(--ps-ink-secondary)]">
                        正在生成知识图谱...
                      </div>
                    </div>
                  )}
                  {!isLoading && loadError && !isUsingSnapshot && (
                    <div className="absolute inset-0 z-20 grid place-items-center p-6 pointer-events-none">
                      <div className="ps-card-elevated pointer-events-auto flex flex-col items-center gap-3 p-4 text-sm">
                        <div>图谱暂时不可用，请稍后重试</div>
                        <button
                          type="button"
                          onClick={() => void loadGraph({ sync: true })}
                          className="ps-btn-secondary min-h-11 px-4 text-xs"
                        >
                          重新生成
                        </button>
                      </div>
                    </div>
                  )}
                  {!isLoading && !loadError && (overview?.nodes.length ?? 0) === 0 && (
                    <div className="absolute inset-0 z-20 grid place-items-center p-6 pointer-events-none">
                      <div className="ps-card p-4 text-sm text-[color:var(--ps-ink-secondary)]">
                        暂无图谱数据，请先上传并阅读至少 1–2 篇文档后同步图谱
                      </div>
                    </div>
                  )}
                </div>
              </>
            )}
          </section>

          <aside className="lg:col-span-4 ps-card p-5 space-y-4">
            <KnowledgeEvidenceInspector
              selectedNode={selectedNode}
              neighborEntries={neighborEntries}
              evidenceRefs={evidenceRefs}
              evidenceLoading={evidenceLoading}
              onClose={() => {
                setSelectedNode(null);
                setEvidenceRefs([]);
                if (viewMode === 'ego') setViewMode('overview');
              }}
              onFocusNode={(node) => inspectNode(node, { openEgo: true, pushTrail: true })}
              onJumpToEvidence={handleJumpToEvidence}
              onOpenPodcastBridge={(cfg) => {
                setBridgeConfig(cfg);
                setBridgeOpen(true);
              }}
            />
          </aside>
        </div>

        {stats && stats.total_edges > 0 && (
          <div className="flex flex-wrap items-center gap-x-5 gap-y-1 text-[12px] text-[color:var(--ps-ink-muted)] tabular-nums">
            <span>观点 {stats.claim_nodes}</span>
            <span>方法 {stats.method_nodes}</span>
            <span>问题 {stats.question_nodes}</span>
            <span>冲突/对照边 {stats.conflict_edges}</span>
            <span>记忆关联边 {stats.memory_edges}</span>
            {stats.llm_enhanced_edges > 0 && <span>BYOK 增强边 {stats.llm_enhanced_edges}</span>}
          </div>
        )}
      </div>

      {bridgeConfig && (
        <Suspense fallback={null}>
          <PodcastQuickGenerateModal
            open={bridgeOpen}
            scope={bridgeConfig.sourceDocIds.length > 1 ? 'mind_sync' : 'single_doc'}
            sourceDocIds={bridgeConfig.sourceDocIds}
            availableDocs={availableDocs}
            initialMode={bridgeConfig.mode}
            initialFocusTopic={bridgeConfig.focusTopic}
            onClose={() => setBridgeOpen(false)}
            onNavigate={(view) => onNavigate?.(view)}
            onEpisodeStarted={(episode: PodcastEpisodeItem) => {
              setNotice(
                `已发起「${episode.preset_name || '伴读播客'}」后台生成，完成后可在「伴读与织锦音频」收听。`,
              );
            }}
            onEpisodeReady={(episode: PodcastEpisodeItem) => {
              if (!episode.stitched_audio_url) return;
              const items = episodeToTranscriptItems(episode, episode.source_doc_ids[0]);
              setAudioData(episode.stitched_audio_url, items, {
                archiveId: episode.scope === 'mind_sync' ? episode.episode_id : undefined,
                documentPodcastId: episode.scope === 'single_doc' ? episode.episode_id : undefined,
                theme: episode.theme,
                audioKind: episode.scope === 'mind_sync' ? 'mind_sync' : 'document',
                documentId: episode.scope === 'single_doc' ? episode.source_doc_ids[0] : undefined,
                sourceDocIds: episode.source_doc_ids,
              });
              setBridgeOpen(false);
              seekTo(0);
              onNavigate?.('player');
            }}
          />
        </Suspense>
      )}
    </div>
  );
};

export default function InsightTree(props: InsightTreeProps) {
  return (
    <ReactFlowProvider>
      <InsightTreeFlow {...props} />
    </ReactFlowProvider>
  );
}
