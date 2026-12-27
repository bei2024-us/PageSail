// npm install @xyflow/react
import React, { useCallback, useEffect } from 'react';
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
  NodeProps,
  Edge,
  Node,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { useAppStore } from '../store/useAppStore';
import { Plus, Minus, Maximize, ZoomIn, ZoomOut, ArrowLeft, X, RotateCw } from 'lucide-react';
import { EXPLORE_TABS, SectionSubNav } from '../components/SectionSubNav';
import type { AppView } from '../lib/navigation';
import { fetchInsightTreeEvidence, generateInsightTree } from '../api/insightTree';
import type { InsightTreeGenerateResponse } from '../types/insightTree';
import { cn } from '../lib/utils';
import { fetchDocuments } from '../api/documents';
import type { DocumentItem } from '../types/document';
import { buildImageEvidence } from '../lib/image-evidence';
import { readInsightSnapshot, writeInsightSnapshot } from '../offline/insightSnapshot';
import { readCachedDocuments } from '../offline/documentRepository';
import { computeInsightTreeLayout, relayoutInsightRowPositions } from '../lib/insightTreeLayout';
import { MathRichText } from '../components/MathRichText';

type GraphEdgeData = {
  weight: number;
};

type NodeEvidenceItem = {
  docId: string;
  title: string;
  snippet: string;
  relevance: string;
  score: number;
  paragraphId?: string | null;
  paragraphIndex?: number | null;
};

const edgeStrokeWidth = (weight: number): number =>
  Math.max(1.2, Math.min(3.4, 0.9 + weight * 2.4));

const edgeStrokeOpacity = (weight: number): number =>
  Math.max(0.38, Math.min(0.92, 0.28 + weight * 0.72));

const EVIDENCE_SCAN_CHAR_LIMIT = 12_000;
const FLOW_FIT_VIEW_OPTIONS = { padding: 0.2 };
const FLOW_PRO_OPTIONS = { hideAttribution: true };

const buildEvidenceCacheKey = (label: string, docIds: string[]): string =>
  `${normalizeNodeLabel(label)}::${docIds.join('|')}`;

const buildGraphLayout = (data: InsightTreeGenerateResponse): { nodes: Node[]; edges: Edge[] } => {
  const nodes: Node[] = computeInsightTreeLayout(data).map((item) => ({
    id: item.id,
    type: 'techZen',
    position: { x: item.x, y: item.y },
    data: {
      label: item.label,
      docIds: item.docIds,
      isRoot: item.isRoot,
      hasChildren: item.hasChildren,
      isExpanded: true,
    },
  }));

  const edges: Edge[] = data.edges.map((edge, index) => ({
    id: `e-${edge.source}-${edge.target}-${index}`,
    source: edge.source,
    target: edge.target,
    type: 'smoothstep',
    data: { weight: edge.weight } satisfies GraphEdgeData,
    style: {
      stroke: 'var(--ps-ink-muted)',
      strokeWidth: edgeStrokeWidth(edge.weight),
      opacity: edgeStrokeOpacity(edge.weight),
    },
  }));
  return { nodes, edges };
};

const normalizeNodeLabel = (label: string): string =>
  label.replace(/\s+/g, ' ').trim();

const normalizeSearchText = (text: string): string =>
  text
    .replace(/\s+/g, '')
    .replace(/[“”"'`]/g, '')
    .toLowerCase();

const buildSearchVariants = (label: string): string[] => {
  const base = normalizeNodeLabel(label);
  const compact = base.replace(/\s+/g, '');
  const lower = compact.toLowerCase();
  const variants = new Set<string>([
    base,
    compact,
    lower,
    compact.replace(/\//g, ''),
    lower.replace(/\//g, ''),
  ]);
  if (base === 'A/B测试') {
    variants.add('AB测试');
    variants.add('ab测试');
  }
  if (base === 'RAG') {
    variants.add('rag');
  }
  return Array.from(variants).filter(Boolean);
};

const countVariantHits = (text: string, variants: string[]): number => {
  const normalized = normalizeSearchText(text);
  if (!normalized) {
    return 0;
  }
  return variants.reduce((total, variant) => {
    const normalizedVariant = normalizeSearchText(variant);
    if (!normalizedVariant) {
      return total;
    }
    let startIndex = 0;
    let count = 0;
    while (true) {
      const index = normalized.indexOf(normalizedVariant, startIndex);
      if (index < 0) {
        break;
      }
      count += 1;
      startIndex = index + normalizedVariant.length;
    }
    return total + count;
  }, 0);
};

const summarizeDocument = (raw: string): string => {
  const cleaned = raw.replace(/\s+/g, ' ').trim();
  if (!cleaned) {
    return '暂无摘要';
  }
  return cleaned.length > 56 ? `${cleaned.slice(0, 56)}...` : cleaned;
};

const extractEvidenceSnippet = (raw: string, variants: string[]): string => {
  const candidates = raw
    .replace(/\r\n/g, '\n')
    .split(/\n{2,}|(?<=[。！？!?])/)
    .map((item) => item.replace(/\s+/g, ' ').trim())
    .filter(Boolean);

  let best = '';
  let bestScore = -1;
  for (const candidate of candidates) {
    const score = countVariantHits(candidate, variants);
    if (score > bestScore || (score === bestScore && candidate.length < best.length)) {
      best = candidate;
      bestScore = score;
    }
  }

  if (!best) {
    return summarizeDocument(raw);
  }
  return best.length > 84 ? `${best.slice(0, 84)}...` : best;
};

const buildNodeEvidence = (label: string, docs: DocumentItem[]): NodeEvidenceItem[] => {
  const variants = buildSearchVariants(label);
  return docs
    .map((doc) => {
      const searchableContent = doc.raw_content.slice(0, EVIDENCE_SCAN_CHAR_LIMIT);
      const titleHits = countVariantHits(doc.title, variants);
      const bodyHits = countVariantHits(searchableContent, variants);
      const snippet = extractEvidenceSnippet(searchableContent, variants);
      return {
        docId: doc.id,
        title: normalizeNodeLabel(doc.title),
        snippet,
        relevance: titleHits > 0 ? '标题命中' : bodyHits > 0 ? '正文命中' : '关联证据',
        score: titleHits * 4 + Math.min(4, bodyHits) * 1.5,
      } satisfies NodeEvidenceItem;
    })
    .sort((a, b) => b.score - a.score || a.title.localeCompare(b.title, 'zh-CN'))
    .slice(0, 3);
};

const buildServerEvidence = async (label: string, docIds: string[]): Promise<NodeEvidenceItem[]> => {
  const uniqueDocIds = Array.from(new Set(docIds.filter(Boolean)));
  if (uniqueDocIds.length === 0) {
    return [];
  }
  const chunkSize = 20;
  const chunks: string[][] = [];
  for (let i = 0; i < uniqueDocIds.length; i += chunkSize) {
    chunks.push(uniqueDocIds.slice(i, i + chunkSize));
  }
  const responses = await Promise.all(
    chunks.map((chunk) =>
      fetchInsightTreeEvidence({
        label,
        doc_ids: chunk,
      }),
    ),
  );
  const seen = new Set<string>();
  const merged: NodeEvidenceItem[] = [];
  for (const response of responses) {
    for (const item of response.evidence) {
      const key = `${item.doc_id}::${item.paragraph_id ?? ''}::${item.snippet}`;
      if (seen.has(key)) continue;
      seen.add(key);
      merged.push({
        docId: item.doc_id,
        title: normalizeNodeLabel(item.title),
        snippet: item.snippet,
        relevance: item.relevance,
        score: item.score,
        paragraphId: item.paragraph_id ?? null,
        paragraphIndex: item.paragraph_index ?? null,
      });
    }
  }
  return merged.sort((a, b) => b.score - a.score || a.title.localeCompare(b.title, 'zh-CN')).slice(0, 3);
};

const buildNodeInsight = (
  label: string,
  docs: DocumentItem[],
  evidence: NodeEvidenceItem[],
): string => {
  const totalDocs = docs.length;
  if (totalDocs === 0) {
    return `“${label}”目前还缺少可解释证据，建议继续补充阅读材料。`;
  }

  const anchorTitles = evidence
    .slice(0, 2)
    .map((item) => `《${item.title}》`)
    .join('、');

  if (!anchorTitles) {
    return `“${label}”关联到 ${totalDocs} 篇文档，正在补充可回跳的来源证据。`;
  }

  if (totalDocs === 1) {
    return `“${label}”当前主要落在 ${anchorTitles} 这一篇文档中，建议先从该文回看上下文证据。`;
  }

  const titleMatchCount = evidence.filter((item) => item.relevance === '标题命中').length;
  const explanationTail =
    titleMatchCount >= 1
      ? '标题与正文证据能够互相印证，说明这个主题聚合较稳定。'
      : '目前主要依赖正文证据聚合，建议结合关联文档交叉验证。';

  return `“${label}”在 ${totalDocs} 篇文档中重复出现，当前最强证据集中在 ${anchorTitles}。${explanationTail}`;
};

const mapDocumentsById = (docs: DocumentItem[]): Record<string, DocumentItem> =>
  docs.reduce<Record<string, DocumentItem>>((acc, item) => {
    acc[item.id] = item;
    return acc;
  }, {});

// 2. Custom Node Component
const TechZenNode = ({ id, data }: NodeProps) => {
  const isRoot = data.isRoot as boolean;
  const hasChildren = data.hasChildren as boolean;
  const isExpanded = data.isExpanded as boolean;

  return (
    <div className={cn(
      'relative flex cursor-pointer items-center gap-3 rounded-[var(--ps-radius-panel)] border px-5 py-2.5 transition-colors',
      isRoot
        ? 'border-[var(--ps-accent)] bg-[var(--ps-accent)] text-[color:var(--ps-accent-ink)]'
        : 'border-[var(--ps-border-strong)] bg-[var(--ps-surface)] text-[color:var(--ps-ink)] hover:border-[var(--ps-accent)]',
    )}>
      <Handle type="target" position={Position.Top} className="opacity-0" />
      
      <span
        title={data.label as string}
        className="max-w-[260px] truncate text-[13px] font-medium"
      >
        {data.label as string}
      </span>
      
      {hasChildren && (
        <button type="button" aria-expanded={isExpanded} aria-label={`${isExpanded ? '收起' : '展开'}${data.label}`}
          onClick={event => { event.stopPropagation(); (data.onToggle as (id: string) => void)(id); }}
          className="nodrag nopan flex size-8 items-center justify-center rounded-[var(--ps-radius-control)] bg-[var(--ps-accent-soft)] text-[color:var(--ps-accent)]">
          {isExpanded ? <Minus className="w-3 h-3" /> : <Plus className="w-3 h-3" />}
        </button>
      )}

      <Handle type="source" position={Position.Bottom} className="opacity-0" />
    </div>
  );
};

const nodeTypes = { techZen: TechZenNode };

// 3. Custom Controls Panel
const ControlsPanel = () => {
  const { zoomIn, zoomOut, fitView } = useReactFlow();

  return (
    <div className="ps-card-elevated absolute right-4 top-4 z-10 flex items-center p-1">
      <button onClick={() => zoomIn()} aria-label="放大" className="ps-btn-ghost p-3">
        <ZoomIn className="w-4 h-4" />
      </button>
      <button onClick={() => zoomOut()} aria-label="缩小" className="ps-btn-ghost p-3">
        <ZoomOut className="w-4 h-4" />
      </button>
      <div className="mx-1 h-4 w-px bg-[var(--ps-border)]" />
      <button onClick={() => fitView({ duration: 800 })} aria-label="适应画布" className="ps-btn-ghost p-3">
        <Maximize className="w-4 h-4" />
      </button>
    </div>
  );
};

// 4. Main Flow Component
type InsightTreeProps = {
  onBack?: () => void;
  onNavigate?: (view: AppView) => void;
  onOpenDocument?: (document: DocumentItem) => void;
};

const InsightTreeFlow = ({ onBack, onNavigate, onOpenDocument }: InsightTreeProps) => {
  const ensureDocumentDetail = useAppStore((state) => state.ensureDocumentDetail);
  const setPendingWormholeTarget = useAppStore((state) => state.setPendingWormholeTarget);

  const [nodes, setNodes, onNodesChange] = useNodesState<Node>([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>([]);
  const [isLoading, setIsLoading] = React.useState(true);
  const [loadError, setLoadError] = React.useState<string | null>(null);
  const [lastUpdatedAt, setLastUpdatedAt] = React.useState<Date | null>(null);
  const [isUsingSnapshot, setIsUsingSnapshot] = React.useState(false);
  const [documentsById, setDocumentsById] = React.useState<Record<string, DocumentItem>>(() => mapDocumentsById(readCachedDocuments()));
  const [selectedNodeLabel, setSelectedNodeLabel] = React.useState<string>('');
  const [selectedNodeDocs, setSelectedNodeDocs] = React.useState<DocumentItem[]>([]);
  const [selectedNodeInsight, setSelectedNodeInsight] = React.useState<string>('');
  const [selectedNodeEvidence, setSelectedNodeEvidence] = React.useState<NodeEvidenceItem[]>([]);
  const [selectedNodeEvidenceLoading, setSelectedNodeEvidenceLoading] = React.useState(false);
  const nodeClickRequestSeqRef = React.useRef(0);
  const evidenceCacheRef = React.useRef<Map<string, NodeEvidenceItem[]>>(new Map());

  const loadTree = useCallback(async () => {
    setIsLoading(true);
    setLoadError(null);
    try {
      const response = await generateInsightTree({ max_nodes: 20 });
      const graph = buildGraphLayout(response);
      setNodes(graph.nodes);
      setEdges(graph.edges);
      const snapshot = writeInsightSnapshot(response);
      setLastUpdatedAt(new Date(snapshot.updatedAt));
      setIsUsingSnapshot(false);
    } catch (error) {
      const message = error instanceof Error ? error.message : '图谱加载失败';
      const snapshot = readInsightSnapshot();
      if (snapshot) {
        const graph = buildGraphLayout(snapshot.data);
        setNodes(graph.nodes);
        setEdges(graph.edges);
        setLastUpdatedAt(new Date(snapshot.updatedAt));
        setIsUsingSnapshot(true);
          setLoadError(null);
      } else {
        setLoadError(message);
        setNodes([]);
        setEdges([]);
      }
    } finally {
      setIsLoading(false);
    }
  }, [setNodes, setEdges]);

  useEffect(() => {
    let active = true;
    const guardedLoad = async () => {
      setIsLoading(true);
      setLoadError(null);
      try {
        const response = await generateInsightTree({ max_nodes: 20 });
        if (!active) {
          return;
        }
        const graph = buildGraphLayout(response);
        setNodes(graph.nodes);
        setEdges(graph.edges);
        const snapshot = writeInsightSnapshot(response);
        setLastUpdatedAt(new Date(snapshot.updatedAt));
        setIsUsingSnapshot(false);
      } catch (error) {
        if (!active) {
          return;
        }
        const message = error instanceof Error ? error.message : '图谱加载失败';
        const snapshot = readInsightSnapshot();
        if (snapshot) {
          const graph = buildGraphLayout(snapshot.data);
          setNodes(graph.nodes);
          setEdges(graph.edges);
          setLastUpdatedAt(new Date(snapshot.updatedAt));
          setIsUsingSnapshot(true);
          setLoadError(null);
        } else {
          setLoadError(message);
          setNodes([]);
          setEdges([]);
        }
      } finally {
        if (active) {
          setIsLoading(false);
        }
      }
    };
    guardedLoad();
    return () => {
      active = false;
    };
  }, [setNodes, setEdges]);

  useEffect(() => {
    let active = true;
    const loadDocs = async () => {
      try {
        const docs = await fetchDocuments();
        if (!active) {
          return;
        }
        setDocumentsById(mapDocumentsById(docs));
      } catch {
        if (active) {
          const cachedDocs = readCachedDocuments();
          setDocumentsById(mapDocumentsById(cachedDocs));
        }
      }
    };
    loadDocs();
    return () => {
      active = false;
    };
  }, []);


  const toggleNode = useCallback((id: string) => {
    setNodes(previous => previous.map(node => node.id === id
      ? { ...node, data: { ...node.data, isExpanded: !node.data.isExpanded } }
      : node));
  }, [setNodes]);

  // A shared document remains reachable through any other expanded topic.
  const graph = React.useMemo(() => {
    const children = new Map<string, string[]>();
    const targets = new Set<string>();
    for (const edge of edges) {
      const list = children.get(edge.source) ?? [];
      list.push(edge.target);
      children.set(edge.source, list);
      targets.add(edge.target);
    }
    const byId = new Map(nodes.map(node => [node.id, node]));
    const pending = nodes.filter(node => node.data.isRoot || !targets.has(node.id)).map(node => node.id);
    const visible = new Set<string>();
    while (pending.length) {
      const id = pending.pop()!;
      if (visible.has(id)) continue;
      visible.add(id);
      if (byId.get(id)?.data.isExpanded) pending.push(...(children.get(id) ?? []));
    }
    const resolvedNodes = nodes.map(node => {
      const ids = node.data.docIds as string[];
      const doc = !node.data.hasChildren && ids.length === 1 ? documentsById[ids[0]] : undefined;
      const rawLabel = String(node.data.label);
      const label = doc?.title?.trim() || doc?.source_file_name?.trim()
        || (/^文档\s+[0-9a-f-]{6,}$/i.test(rawLabel) ? '未命名文档' : rawLabel);
      return { ...node, hidden: !visible.has(node.id), data: { ...node.data, label, onToggle: toggleNode } };
    });
    return {
      nodes: relayoutInsightRowPositions(resolvedNodes),
      edges: edges.filter(edge => visible.has(edge.source) && visible.has(edge.target) && byId.get(edge.source)?.data.isExpanded),
    };
  }, [nodes, edges, documentsById, toggleNode]);

  const closeInspector = () => {
    nodeClickRequestSeqRef.current += 1;
    setSelectedNodeDocs([]);
    setSelectedNodeInsight('');
    setSelectedNodeEvidence([]);
    setSelectedNodeEvidenceLoading(false);
  };

  const onNodeClick = useCallback((_: React.MouseEvent, node: Node) => {
    const requestSeq = nodeClickRequestSeqRef.current + 1;
    nodeClickRequestSeqRef.current = requestSeq;
    const isRoot = Boolean(node.data?.isRoot);
    const hasChildren = Boolean(node.data?.hasChildren);
    const docIds: string[] = Array.isArray(node.data?.docIds) ? node.data.docIds : [];
    const isLeafDocNode = !hasChildren && docIds.length === 1;

    if (isLeafDocNode) {
      const target = documentsById[docIds[0]];
      if (target) {
        void ensureDocumentDetail(target).then((detailedDocument) => {
          if (nodeClickRequestSeqRef.current !== requestSeq) {
            return;
          }
          onOpenDocument?.(detailedDocument || target);
        }).catch((error) => {
          console.warn('[InsightTree] ensureDocumentDetail failed', error);
        });
        return;
      }
    }


    if (!isRoot && !isLeafDocNode && docIds.length > 0) {
      const label = String(node.data.label || '关联文档');
      const knownDocs = docIds.map((docId) => documentsById[docId]).filter((doc): doc is DocumentItem => Boolean(doc));
      if (knownDocs.length === 0) {
        return;
      }
      const cacheKey = buildEvidenceCacheKey(label, docIds);
      const cachedEvidence = evidenceCacheRef.current.get(cacheKey);
      const applyEvidence = (evidence: NodeEvidenceItem[]) => {
        const evidenceScoreByDocId = new Map(evidence.map((item) => [item.docId, item.score]));
        const sortedDocs = [...knownDocs].sort((a, b) => {
          const scoreA = evidenceScoreByDocId.get(a.id) || 0;
          const scoreB = evidenceScoreByDocId.get(b.id) || 0;
          return scoreB - scoreA || normalizeNodeLabel(a.title).localeCompare(normalizeNodeLabel(b.title), 'zh-CN');
        });
        setSelectedNodeLabel(label);
        setSelectedNodeInsight(buildNodeInsight(label, sortedDocs, evidence));
        setSelectedNodeDocs(sortedDocs);
        setSelectedNodeEvidence(evidence);
        setSelectedNodeEvidenceLoading(false);
      };

      if (cachedEvidence) {
        applyEvidence(cachedEvidence);
        return;
      }

      setSelectedNodeLabel(label);
      setSelectedNodeDocs(knownDocs);
      setSelectedNodeInsight(buildNodeInsight(label, knownDocs, []));
      setSelectedNodeEvidence([]);
      setSelectedNodeEvidenceLoading(true);

      void buildServerEvidence(label, docIds).then((serverEvidence) => {
        if (nodeClickRequestSeqRef.current !== requestSeq) {
          return;
        }
        const evidence = serverEvidence.length > 0 ? serverEvidence : buildNodeEvidence(label, knownDocs);
        evidenceCacheRef.current.set(cacheKey, evidence);
        applyEvidence(evidence);
      }).catch((error) => {
        if (nodeClickRequestSeqRef.current !== requestSeq) {
          return;
        }
        console.warn('[InsightTree] buildServerEvidence failed', error);
        const evidence = buildNodeEvidence(label, knownDocs);
        evidenceCacheRef.current.set(cacheKey, evidence);
        applyEvidence(evidence);
      });
    }
  }, [documentsById, ensureDocumentDetail, onOpenDocument]);

  const openEvidenceDocument = useCallback((item: NodeEvidenceItem) => {
    const target =
      selectedNodeDocs.find((doc) => doc.id === item.docId) ||
      documentsById[item.docId];
    if (!target) {
      return;
    }
    const paragraphIndex =
      typeof item.paragraphIndex === 'number' && Number.isFinite(item.paragraphIndex)
        ? Math.max(0, Math.floor(item.paragraphIndex))
        : 0;
    setPendingWormholeTarget({
      docId: item.docId,
      paragraphId: item.paragraphId || null,
      paragraphIndex,
      paragraphPreview: item.snippet,
      triggeredAt: Date.now(),
    });
    setSelectedNodeDocs([]);
    setSelectedNodeInsight('');
    setSelectedNodeEvidence([]);
    setSelectedNodeEvidenceLoading(false);
    onOpenDocument?.(target);
  }, [
    documentsById,
    onOpenDocument,
    selectedNodeDocs,
    setPendingWormholeTarget,
  ]);

  return (
    <div className="grid min-h-dvh grid-rows-[auto_minmax(520px,1fr)] bg-[var(--ps-bg)] text-[color:var(--ps-ink)]">
      <SectionSubNav
        eyebrow="Explore"
        title="知识探索"
        description="从已阅读文档中提炼主题脉络与周期复盘。"
        tabs={EXPLORE_TABS}
        activeView="tree"
        onNavigate={onNavigate ?? (() => onBack?.())}
        actions={(
          <>
            {onBack && (
              <button onClick={onBack} className="ps-btn-ghost p-2 md:hidden" aria-label="返回">
                <ArrowLeft className="size-4" />
              </button>
            )}
            <span className="text-xs tabular-nums text-[color:var(--ps-ink-muted)]">
              {lastUpdatedAt
                ? `最近更新 ${lastUpdatedAt.toLocaleTimeString('zh-CN', { hour12: false })}`
                : '尚未生成'}
            </span>
            {isUsingSnapshot && (
              <span className="ps-tag bg-[var(--ps-warn-soft)] text-[color:var(--ps-warn)]">
                离线快照
              </span>
            )}
            <button
              onClick={() => void loadTree()}
              disabled={isLoading}
              className="ps-btn-secondary px-3 py-2 text-sm disabled:opacity-60"
            >
              <RotateCw className={cn("w-4 h-4", isLoading && "animate-spin")} />
              重新生成
            </button>
          </>
        )}
      />
      <div className="relative min-h-[520px] bg-[var(--ps-bg-subtle)]">
        <div className="absolute inset-0">
          <ReactFlow
            nodes={graph.nodes}
            edges={graph.edges}
            onNodesChange={onNodesChange}
            onEdgesChange={onEdgesChange}
            onNodeClick={onNodeClick}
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
                onClick={() => void loadTree()}
                className="ps-btn-secondary px-3 py-2 text-xs"
              >
                重新生成
              </button>
            </div>
          </div>
        )}
        {!isLoading && !loadError && nodes.length === 0 && (
          <div className="absolute inset-0 z-20 grid place-items-center p-6 pointer-events-none">
            <div className="ps-card p-4 text-sm text-[color:var(--ps-ink-secondary)]">
              文档数量不足，先上传并阅读至少 2 篇文档
            </div>
          </div>
        )}
        {selectedNodeDocs.length > 0 && (
          <div className="graph-overlay absolute inset-0 z-30">
            <div
              onClick={closeInspector}
              className="absolute inset-0 bg-[var(--ps-ink)] opacity-20"
            />
            <div className="ps-card-elevated absolute inset-x-2 bottom-2 mx-auto max-h-[min(90%,75dvh)] max-w-[480px] overflow-y-auto overscroll-contain p-5 md:inset-x-auto md:right-4 md:top-4 md:bottom-auto md:w-[380px]">
              <button className="ps-btn-ghost absolute right-2 top-2 p-2.5" onClick={closeInspector} aria-label="关闭关联文档">
                <X className="size-4" />
              </button>
              <div className="mb-2 text-xs tracking-widest text-[color:var(--ps-ink-muted)]">
                关联文档
              </div>
              <div className="font-display mb-3 text-lg font-semibold">
                {selectedNodeLabel}
              </div>
              <div className="mb-3 text-sm leading-6 text-[color:var(--ps-ink-secondary)]">
                <MathRichText text={selectedNodeInsight} compact />
              </div>
              {selectedNodeEvidenceLoading && (
                <div className="ps-card-subtle mb-4 p-3 text-xs text-[color:var(--ps-ink-secondary)]">
                  正在整理来源证据...
                </div>
              )}
              {!selectedNodeEvidenceLoading && selectedNodeEvidence.length > 0 && (
                <div className="mb-4">
                  <div className="mb-2 text-xs text-[color:var(--ps-ink-muted)]">
                    来源证据
                  </div>
                  <div className="space-y-2">
                    {selectedNodeEvidence.map((item) => (
                      <button
                        type="button"
                        key={`${item.docId}-${item.relevance}`}
                        onClick={() => openEvidenceDocument(item)}
                        className="ps-card w-full px-3 py-2.5 text-left transition-colors hover:border-[var(--ps-accent)]!"
                      >
                        <div className="flex items-center justify-between gap-3">
                          <div className="text-xs font-medium line-clamp-1">{item.title}</div>
                          <span className="ps-tag shrink-0 bg-[var(--ps-accent-soft)] text-[color:var(--ps-accent)]">
                            {item.relevance}
                          </span>
                        </div>
                        <span className="mt-1 block text-xs leading-5 text-[color:var(--ps-ink-secondary)]">
                          <MathRichText text={item.snippet} inline compact />
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
              {!selectedNodeEvidenceLoading && selectedNodeEvidence.length === 0 && (
                <div className="space-y-2">
                  {selectedNodeDocs.map((doc) => (
                    (() => {
                      const imageEvidence = buildImageEvidence(doc);
                      return (
                        <button
                          key={doc.id}
                          onClick={() => {
                              setSelectedNodeDocs([]);
                              setSelectedNodeInsight('');
                              setSelectedNodeEvidence([]);
                              onOpenDocument?.(doc);
                          }}
                          className="ps-card w-full px-3 py-2.5 text-left transition-colors hover:border-[var(--ps-accent)]!"
                        >
                          <div className="text-sm font-medium line-clamp-1">{doc.title}</div>
                          <span className="mt-1 line-clamp-2 text-xs text-[color:var(--ps-ink-secondary)]">
                            <MathRichText text={summarizeDocument(doc.raw_content)} inline compact />
                          </span>
                          {imageEvidence.totalCount > 0 && (
                            <div className="mt-2 rounded-xl border border-dashed border-[var(--ps-border)] px-2.5 py-2">
                              <div className="mb-1 text-xs text-[color:var(--ps-ink-muted)]">
                                图像线索 · {imageEvidence.totalCount} 张
                              </div>
                              <div className="space-y-1.5">
                                {imageEvidence.items.map((item) => (
                                  <a
                                    key={`${doc.id}-${item.url}`}
                                    href={item.url}
                                    target="_blank"
                                    rel="noreferrer"
                                    onClick={(event) => event.stopPropagation()}
                                    className="block text-xs leading-5 text-[color:var(--ps-accent)] underline-offset-2 hover:underline"
                                  >
                                    {item.label}
                                  </a>
                                ))}
                              </div>
                            </div>
                          )}
                        </button>
                      );
                    })()
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

// 5. Exported Wrapper with Provider
export default function InsightTree(props: InsightTreeProps) {
  return (
    <ReactFlowProvider>
      <InsightTreeFlow {...props} />
    </ReactFlowProvider>
  );
}
