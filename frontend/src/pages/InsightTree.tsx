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
import { Plus, Minus, Maximize, ZoomIn, ZoomOut, ArrowLeft, RotateCw } from 'lucide-react';
import { fetchInsightTreeEvidence, generateInsightTree } from '../api/insightTree';
import type { InsightTreeGenerateResponse } from '../types/insightTree';
import { cn } from '../lib/utils';
import { fetchDocuments } from '../api/documents';
import type { DocumentItem } from '../types/document';
import { buildImageEvidence } from '../lib/image-evidence';
import { readInsightSnapshot, writeInsightSnapshot } from '../offline/insightSnapshot';
import { readCachedDocuments } from '../offline/documentRepository';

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

  const depthBuckets = new Map<number, string[]>();
  for (const node of data.nodes) {
    const depth = depthMap.get(node.id) ?? (incomingCount.get(node.id) ? 2 : 1);
    const bucket = depthBuckets.get(depth) || [];
    bucket.push(node.id);
    depthBuckets.set(depth, bucket);
  }

  const nodes: Node[] = data.nodes.map((node) => {
    const depth = depthMap.get(node.id) ?? (incomingCount.get(node.id) ? 2 : 1);
    const siblings = depthBuckets.get(depth) || [node.id];
    const index = Math.max(0, siblings.indexOf(node.id));
    const spread = 220;
    const x = 250 + (index - (siblings.length - 1) / 2) * spread;
    const y = 60 + depth * 160;
    const childrenCount = (outgoing.get(node.id) || []).length;
    return {
      id: node.id,
      type: 'techZen',
      position: { x, y },
      data: {
        label: node.label,
        docIds: node.doc_ids || [],
        isRoot: node.id === rootId,
        hasChildren: childrenCount > 0,
        isExpanded: true,
      },
    };
  });

  const edges: Edge[] = data.edges.map((edge, index) => ({
    id: `e-${edge.source}-${edge.target}-${index}`,
    source: edge.source,
    target: edge.target,
    type: 'smoothstep',
    data: { weight: edge.weight } satisfies GraphEdgeData,
    style: {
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
  if (docIds.length === 0) {
    return [];
  }
  const response = await fetchInsightTreeEvidence({
    label,
    doc_ids: docIds,
  });
  return response.evidence.map((item) => ({
    docId: item.doc_id,
    title: normalizeNodeLabel(item.title),
    snippet: item.snippet,
    relevance: item.relevance,
    score: item.score,
    paragraphId: item.paragraph_id ?? null,
    paragraphIndex: item.paragraph_index ?? null,
  }));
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

// 2. Custom Node Component (Tech-Zen Style)
const TechZenNode = ({ id, data }: NodeProps) => {
  const theme = useAppStore((state) => state.theme);
  const isDarkMode = theme === 'dark';
  const isRoot = data.isRoot as boolean;
  const hasChildren = data.hasChildren as boolean;
  const isExpanded = data.isExpanded as boolean;

  return (
    <div 
      className={`relative px-5 py-2.5 rounded-full shadow-sm transition-colors duration-150 flex items-center gap-3 cursor-pointer
        ${isRoot ? '' : isDarkMode ? 'bg-[#2C2C2E] border border-gray-700 text-gray-200 hover:border-gray-500' : 'bg-white border border-gray-200 text-gray-800 hover:border-gray-400'}
      `}
    >
      {isRoot && (
        <div className="absolute inset-0 rounded-full bg-gradient-ai p-[1.5px] -z-10">
          <div className={`w-full h-full rounded-full ${isDarkMode ? 'bg-[#1C1C1E]' : 'bg-white'}`} />
        </div>
      )}
      
      <Handle type="target" position={Position.Top} className="opacity-0" />
      
      <span className={`text-[13px] font-medium whitespace-nowrap ${isRoot && !isDarkMode ? 'text-gray-900' : ''} ${isRoot && isDarkMode ? 'text-gray-100' : ''}`}>
        {data.label as string}
      </span>
      
      {hasChildren && (
        <button type="button" aria-expanded={isExpanded} aria-label={`${isExpanded ? '收起' : '展开'}${data.label}`}
          onClick={event => { event.stopPropagation(); (data.onToggle as (id: string) => void)(id); }}
          className={`nodrag nopan flex items-center justify-center w-8 h-8 rounded-full transition-colors ${isDarkMode ? 'bg-gray-700 text-gray-300' : 'bg-gray-100 text-gray-600'}`}>
          {isExpanded ? <Minus className="w-3 h-3" /> : <Plus className="w-3 h-3" />}
        </button>
      )}

      <Handle type="source" position={Position.Bottom} className="opacity-0" />
    </div>
  );
};

const nodeTypes = { techZen: TechZenNode };

// 3. Custom Controls Panel (Glassmorphism)
const ControlsPanel = () => {
  const { zoomIn, zoomOut, fitView } = useReactFlow();
  const theme = useAppStore((state) => state.theme);
  const isDarkMode = theme === 'dark';

  return (
    <div className={`absolute bottom-6 right-6 z-10 flex gap-2 p-1.5 rounded-2xl border shadow-sm transition-colors duration-150 ${isDarkMode ? 'bg-[#1C1C1E]/92 border-gray-800' : 'bg-white/92 border-gray-200'}`}>
      <button onClick={() => zoomIn()} className={`p-2 rounded-xl transition-colors ${isDarkMode ? 'hover:bg-gray-800 text-gray-300' : 'hover:bg-gray-100 text-gray-600'}`}>
        <ZoomIn className="w-4 h-4" />
      </button>
      <button onClick={() => zoomOut()} className={`p-2 rounded-xl transition-colors ${isDarkMode ? 'hover:bg-gray-800 text-gray-300' : 'hover:bg-gray-100 text-gray-600'}`}>
        <ZoomOut className="w-4 h-4" />
      </button>
      <div className={`w-[1px] h-4 self-center mx-1 ${isDarkMode ? 'bg-gray-700' : 'bg-gray-300'}`} />
      <button onClick={() => fitView({ duration: 800 })} className={`p-2 rounded-xl transition-colors ${isDarkMode ? 'hover:bg-gray-800 text-gray-300' : 'hover:bg-gray-100 text-gray-600'}`}>
        <Maximize className="w-4 h-4" />
      </button>
    </div>
  );
};

// 4. Main Flow Component
const InsightTreeFlow = ({
  onBack,
  onOpenDocument,
}: {
  onBack?: () => void;
  onOpenDocument?: (document: DocumentItem) => void;
}) => {
  const theme = useAppStore((state) => state.theme);
  const ensureDocumentDetail = useAppStore((state) => state.ensureDocumentDetail);
  const setPendingWormholeTarget = useAppStore((state) => state.setPendingWormholeTarget);
  const isDarkMode = theme === 'dark';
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

  // Update edge colors dynamically on theme change
  useEffect(() => {
    setEdges((eds) => eds.map(e => ({
      ...e,
      style: {
        ...e.style,
        stroke: isDarkMode ? '#4B5563' : '#CBD5E1',
        strokeWidth: edgeStrokeWidth((e.data as GraphEdgeData | undefined)?.weight || 0.5),
        opacity: edgeStrokeOpacity((e.data as GraphEdgeData | undefined)?.weight || 0.5),
      }
    })));
  }, [isDarkMode, setEdges]);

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
    return {
      nodes: nodes.map(node => {
        const ids = node.data.docIds as string[];
        const doc = !node.data.hasChildren && ids.length === 1 ? documentsById[ids[0]] : undefined;
        const rawLabel = String(node.data.label);
        const label = doc?.title?.trim() || doc?.source_file_name?.trim()
          || (/^文档\s+[0-9a-f-]{6,}$/i.test(rawLabel) ? '未命名文档' : rawLabel);
        return { ...node, hidden: !visible.has(node.id), data: { ...node.data, label, onToggle: toggleNode } };
      }),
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
    <div className="w-full h-full relative">
      {/* Header */}
      <div className="absolute top-0 left-0 right-0 z-10 p-6 flex items-center gap-4 pointer-events-none">
        {onBack && (
          <button 
            onClick={onBack}
            className={`pointer-events-auto p-2.5 rounded-full border shadow-sm transition-colors duration-150 ${isDarkMode ? 'bg-[#1C1C1E]/92 border-gray-800 hover:bg-gray-800' : 'bg-white/92 border-gray-200 hover:bg-gray-100'}`}
          >
            <ArrowLeft className={`w-5 h-5 ${isDarkMode ? 'text-gray-300' : 'text-gray-600'}`} />
          </button>
        )}
        <h2 className={`font-medium tracking-widest text-[13px] uppercase ${isDarkMode ? 'text-gray-400' : 'text-gray-500'}`}>
          AI 智能图谱
        </h2>
        <div className="ml-auto pointer-events-auto flex items-center gap-2">
          <span className={cn(
            "text-[11px] px-2.5 py-1 rounded-full border",
            isDarkMode ? "text-gray-400 border-gray-700 bg-[#1C1C1E]/92" : "text-gray-500 border-gray-200 bg-white/92",
          )}>
            {lastUpdatedAt
              ? `最近更新 ${lastUpdatedAt.toLocaleTimeString('zh-CN', { hour12: false })}`
              : '尚未生成'}
          </span>
          {isUsingSnapshot && (
            <span className={cn(
              "text-[11px] px-2.5 py-1 rounded-full border",
              isDarkMode ? "text-amber-300 border-amber-400/30 bg-amber-500/10" : "text-amber-700 border-amber-300 bg-amber-50",
            )}>
              离线快照
            </span>
          )}
          <button
            onClick={() => void loadTree()}
            disabled={isLoading}
            className={cn(
              "p-2.5 rounded-full border shadow-sm transition-colors duration-150",
              isDarkMode
                ? "bg-[#1C1C1E]/80 border-gray-800 hover:bg-gray-800 text-gray-300"
                : "bg-white/80 border-gray-200 hover:bg-gray-100 text-gray-600",
              isLoading && "opacity-70 cursor-not-allowed",
            )}
          >
            <RotateCw className={cn("w-4 h-4", isLoading && "animate-spin")} />
          </button>
        </div>
      </div>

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
          color={isDarkMode ? '#3f3f46' : '#d4d4d8'} 
          gap={24} 
          size={1.5} 
          variant={BackgroundVariant.Dots} 
        />
        <ControlsPanel />
      </ReactFlow>
      {isLoading && (
        <div className="absolute inset-0 z-20 grid place-items-center pointer-events-none">
          <div className={isDarkMode ? 'text-gray-400 text-sm' : 'text-gray-500 text-sm'}>
            正在生成知识图谱...
          </div>
        </div>
      )}
      {!isLoading && loadError && !isUsingSnapshot && (
        <div className="absolute inset-0 z-20 grid place-items-center p-6 pointer-events-none">
          <div className={cn(
            "pointer-events-auto rounded-2xl border px-4 py-3 text-sm flex flex-col items-center gap-3",
            isDarkMode ? "bg-[#1C1C1E]/94 border-gray-700 text-gray-300" : "bg-white/94 border-gray-200 text-gray-600",
          )}>
            <div>图谱暂时不可用，请稍后重试</div>
            <button
              onClick={() => void loadTree()}
              className={cn(
                "px-3 py-1.5 rounded-full text-xs border transition-colors",
                isDarkMode
                  ? "border-gray-600 text-gray-200 hover:bg-[#2C2C2E]"
                  : "border-gray-300 text-gray-700 hover:bg-gray-100",
              )}
            >
              重新生成
            </button>
          </div>
        </div>
      )}
      {!isLoading && !loadError && nodes.length === 0 && (
        <div className="absolute inset-0 z-20 grid place-items-center p-6 pointer-events-none">
          <div className={cn(
            "rounded-2xl border px-4 py-3 text-sm",
            isDarkMode ? "bg-[#1C1C1E]/94 border-gray-700 text-gray-300" : "bg-white/94 border-gray-200 text-gray-600",
          )}>
            文档数量不足，先上传并阅读至少 2 篇文档
          </div>
        </div>
      )}
      {selectedNodeDocs.length > 0 && (
        <div className="graph-overlay absolute inset-0 z-30">
          <div
            onClick={closeInspector}
            className="absolute inset-0 bg-black/25"
          />
          <div className={cn(
            "graph-inspector absolute left-0 right-0 bottom-0 mx-auto max-w-[480px] rounded-t-[28px] border p-5 shadow-[0_-12px_36px_rgba(0,0,0,0.16)]",
            isDarkMode ? "bg-[#1C1C1E] border-gray-700" : "bg-white border-gray-200",
          )}>
            <button className="graph-close" onClick={closeInspector} aria-label="关闭关联文档">×</button>
            <div className={cn("text-xs tracking-[0.2em] uppercase mb-2", isDarkMode ? "text-gray-400" : "text-gray-500")}>
              关联文档
            </div>
            <div className={cn("text-sm font-semibold mb-3", isDarkMode ? "text-gray-100" : "text-gray-900")}>
              {selectedNodeLabel}
            </div>
            <p className={cn("text-[13px] leading-6 mb-3", isDarkMode ? "text-gray-300" : "text-gray-600")}>
              {selectedNodeInsight}
            </p>
            {selectedNodeEvidenceLoading && (
              <div className={cn(
                "mb-4 rounded-2xl border px-3 py-2.5 text-xs leading-5",
                isDarkMode
                  ? "border-gray-700 bg-[#2C2C2E]/45 text-gray-400"
                  : "border-gray-200 bg-[#F9F8F6] text-gray-500",
              )}>
                正在整理来源证据...
              </div>
            )}
            {!selectedNodeEvidenceLoading && selectedNodeEvidence.length > 0 && (
              <div className="mb-4">
                <div className={cn("text-[11px] tracking-[0.18em] uppercase mb-2", isDarkMode ? "text-gray-400" : "text-gray-500")}>
                  来源证据
                </div>
                <div className="space-y-2">
                  {selectedNodeEvidence.map((item) => (
                    <button
                      type="button"
                      key={`${item.docId}-${item.relevance}`}
                      onClick={() => openEvidenceDocument(item)}
                      className={cn(
                        "w-full rounded-2xl border px-3 py-2.5 text-left transition-colors",
                        isDarkMode
                          ? "bg-[#2C2C2E]/55 border-gray-700 text-gray-200 hover:bg-[#2C2C2E]"
                          : "bg-[#F9F8F6] border-gray-200 text-gray-700 hover:bg-white",
                      )}
                    >
                      <div className="flex items-center justify-between gap-3">
                        <div className="text-xs font-medium line-clamp-1">{item.title}</div>
                        <span className={cn(
                          "shrink-0 rounded-full px-2 py-0.5 text-[10px] tracking-[0.12em] uppercase",
                          isDarkMode ? "bg-[#2D1B4E]/45 text-[#C4B5FD]" : "bg-[#F4F0FF] text-[#6B46C1]",
                        )}>
                          {item.relevance}
                        </span>
                      </div>
                      <p className={cn("mt-1 text-xs leading-5", isDarkMode ? "text-gray-400" : "text-gray-500")}>
                        {item.snippet}
                      </p>
                    </button>
                  ))}
                </div>
              </div>
            )}
            {!selectedNodeEvidenceLoading && selectedNodeEvidence.length === 0 && (
              <div className="max-h-60 overflow-y-auto space-y-2">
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
                        className={cn(
                          "w-full text-left rounded-2xl border px-3 py-2.5 transition-colors",
                          isDarkMode
                            ? "bg-[#2C2C2E]/70 border-gray-700 text-gray-200 hover:bg-[#2C2C2E]"
                            : "bg-white border-gray-200 text-gray-700 hover:bg-gray-50",
                        )}
                      >
                        <div className="text-sm font-medium line-clamp-1">{doc.title}</div>
                        <div className={cn("text-xs mt-1 line-clamp-2", isDarkMode ? "text-gray-400" : "text-gray-500")}>
                          {summarizeDocument(doc.raw_content)}
                        </div>
                        {imageEvidence.totalCount > 0 && (
                          <div className="mt-2 rounded-xl border border-dashed px-2.5 py-2">
                            <div className={cn("text-[10px] tracking-[0.16em] uppercase mb-1", isDarkMode ? "text-gray-400" : "text-gray-500")}>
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
                                  className={cn(
                                    "block text-[11px] leading-5 underline-offset-2 hover:underline",
                                    isDarkMode ? "text-[#C4B5FD]" : "text-[#6B46C1]",
                                  )}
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
  );
};

// 5. Exported Wrapper with Provider
export default function InsightTree({
  onBack,
  onOpenDocument,
}: {
  onBack?: () => void;
  onOpenDocument?: (document: DocumentItem) => void;
}) {
  const theme = useAppStore((state) => state.theme);
  const isDarkMode = theme === 'dark';
  
  return (
    <div className={`w-full h-screen overflow-hidden transition-colors duration-700 ${isDarkMode ? 'bg-[#151518]' : 'bg-[#F9F8F6]'}`}>
      <ReactFlowProvider>
        <InsightTreeFlow onBack={onBack} onOpenDocument={onOpenDocument} />
      </ReactFlowProvider>
    </div>
  );
}
