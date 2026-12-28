import { AlertTriangle, BookOpen, GitBranch, Headphones, X } from 'lucide-react';
import { MathRichText } from './MathRichText';
import {
  NODE_TYPE_LABELS,
  RELATION_TYPE_LABELS,
  selectPodcastBridgeConfig,
} from '../lib/egoGraphLayout';
import type { EvidenceRef } from '../types/evidence';
import type {
  KnowledgeEdgeItem,
  KnowledgeNodeItem,
} from '../types/knowledgeGraph';
import type { PodcastBridgeConfig } from '../lib/egoGraphLayout';

export interface KnowledgeEvidenceInspectorProps {
  selectedNode: KnowledgeNodeItem | null;
  neighborEntries: Array<{
    node: KnowledgeNodeItem;
    edge: KnowledgeEdgeItem;
  }>;
  evidenceRefs: EvidenceRef[];
  evidenceLoading: boolean;
  onClose: () => void;
  onFocusNode: (node: KnowledgeNodeItem) => void;
  onJumpToEvidence: (ref: EvidenceRef) => void;
  onOpenPodcastBridge: (config: PodcastBridgeConfig) => void;
}

const SOURCE_KIND_LABELS: Record<EvidenceRef['source_kind'], string> = {
  document: '文档原文',
  memory: '学习记忆',
  translation: '译文',
  handwritten_card: '手写卡片',
};

export function KnowledgeEvidenceInspector({
  selectedNode,
  neighborEntries,
  evidenceRefs,
  evidenceLoading,
  onClose,
  onFocusNode,
  onJumpToEvidence,
  onOpenPodcastBridge,
}: KnowledgeEvidenceInspectorProps) {
  if (!selectedNode) {
    return (
      <div className="py-10 text-center space-y-2">
        <h2 className="font-display text-[17px] font-semibold text-[var(--ps-ink)]">
          原文证据面板
        </h2>
        <p className="text-[13px] leading-[1.6] text-[var(--ps-ink-muted)]">
          点击左侧任意节点查看类型、关系邻居与可回跳的原文或记忆证据；切换到 L2 局部聚焦可围绕单一概念展开 1 跳关系网。
        </p>
      </div>
    );
  }

  const incidentEdges = neighborEntries.map((entry) => entry.edge);
  const bridgeConfig = selectPodcastBridgeConfig(selectedNode, incidentEdges);
  const hasConflict =
    selectedNode.conflict_count > 0 || incidentEdges.some((edge) => edge.is_conflict);

  return (
    <div className="space-y-4">
      <div className="flex items-start justify-between gap-2">
        <div className="space-y-1.5 min-w-0">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="ps-tag bg-[var(--ps-accent-soft)] text-[var(--ps-accent)]">
              {NODE_TYPE_LABELS[selectedNode.node_type]}
            </span>
            {hasConflict && (
              <span className="ps-tag inline-flex items-center gap-1 bg-[var(--ps-warn-soft)] text-[color:var(--ps-warn)]">
                <AlertTriangle className="size-3" aria-hidden="true" />
                含冲突/对照
              </span>
            )}
            {selectedNode.source_origin === 'memory' && (
              <span className="ps-tag bg-[var(--ps-bg-subtle)] text-[color:var(--ps-ink-secondary)]">
                来自学习记忆
              </span>
            )}
            {selectedNode.source_origin === 'llm_byok' && (
              <span className="ps-tag bg-[var(--ps-bg-subtle)] text-[color:var(--ps-ink-secondary)]">
                BYOK 增强
              </span>
            )}
          </div>
          <h2 className="font-display text-[19px] font-semibold text-[var(--ps-ink)] break-words">
            {selectedNode.label}
          </h2>
          {selectedNode.aliases.length > 0 && (
            <p className="text-[12px] text-[color:var(--ps-ink-muted)]">
              别名：{selectedNode.aliases.slice(0, 4).join('、')}
            </p>
          )}
        </div>
        <button
          type="button"
          className="ps-btn-ghost flex min-h-11 min-w-11 items-center justify-center p-0 shrink-0 sm:min-h-9 sm:min-w-9"
          onClick={onClose}
          aria-label="关闭证据面板"
        >
          <X className="size-4" aria-hidden="true" />
        </button>
      </div>

      {selectedNode.summary && (
        <p className="text-[13px] leading-[1.6] text-[color:var(--ps-ink-secondary)]">
          <MathRichText text={selectedNode.summary} compact />
        </p>
      )}

      {bridgeConfig.sourceDocIds.length > 0 && (
        <button
          type="button"
          onClick={() => onOpenPodcastBridge(bridgeConfig)}
          className="ps-btn-secondary w-full min-h-11 justify-center gap-2 text-[13px] font-medium"
        >
          <Headphones className="size-4 shrink-0" aria-hidden="true" />
          <span>一键进入{bridgeConfig.label}</span>
        </button>
      )}

      {neighborEntries.length > 0 && (
        <div className="pt-3 border-t border-[var(--ps-border)] space-y-2">
          <div className="flex items-center gap-1.5 text-[12px] font-medium text-[var(--ps-ink-muted)]">
            <GitBranch className="size-3.5" aria-hidden="true" />
            <span>直接关联（{neighborEntries.length}）</span>
          </div>
          <div className="flex flex-wrap gap-2">
            {neighborEntries.slice(0, 10).map(({ node, edge }) => (
              <button
                key={`${edge.id}-${node.id}`}
                type="button"
                onClick={() => onFocusNode(node)}
                className="inline-flex min-h-11 items-center gap-1.5 rounded-[10px] border border-[var(--ps-border)] bg-[var(--ps-bg-subtle)] px-3 py-1.5 text-left text-[12px] text-[var(--ps-ink)] transition-colors hover:border-[var(--ps-accent)] hover:bg-[var(--ps-accent-soft)] sm:min-h-9"
              >
                <span
                  className={
                    edge.is_conflict
                      ? 'font-medium text-[color:var(--ps-warn)]'
                      : 'text-[color:var(--ps-accent)]'
                  }
                >
                  {RELATION_TYPE_LABELS[edge.relation_type]}
                </span>
                <span className="max-w-[140px] truncate">{node.label}</span>
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="pt-3 border-t border-[var(--ps-border)] space-y-2.5">
        <div className="flex items-center gap-1.5 text-[12px] font-medium text-[var(--ps-ink-muted)]">
          <BookOpen className="size-3.5" aria-hidden="true" />
          <span>L3 证据锚点（{evidenceRefs.length}）</span>
        </div>

        {evidenceLoading && (
          <div className="ps-card-subtle p-3 text-xs text-[color:var(--ps-ink-secondary)]">
            正在整理来源证据...
          </div>
        )}

        {!evidenceLoading && evidenceRefs.length === 0 && (
          <div className="ps-card-subtle p-3 text-xs text-[color:var(--ps-ink-muted)]">
            当前节点暂无可回跳的段落锚点，可点击“同步图谱”刷新。
          </div>
        )}

        {!evidenceLoading &&
          evidenceRefs.map((ref, idx) => (
            <button
              type="button"
              key={`${ref.doc_id}-${ref.paragraph_id ?? 'none'}-${idx}`}
              onClick={() => onJumpToEvidence(ref)}
              className="w-full min-h-11 p-3.5 rounded-[12px] bg-[var(--ps-bg-subtle)] hover:bg-[var(--ps-accent-soft)] text-left transition-colors space-y-1.5"
            >
              <div className="flex items-center justify-between gap-2 text-[12.5px] font-medium text-[var(--ps-ink)]">
                <span className="truncate">{ref.doc_title || '未命名来源'}</span>
                <span className="ps-tag shrink-0 bg-[var(--ps-surface)] text-[var(--ps-accent)]">
                  {SOURCE_KIND_LABELS[ref.source_kind]}
                </span>
              </div>
              {ref.snippet && (
                <p className="text-[12px] leading-[1.5] text-[color:var(--ps-ink-secondary)]">
                  <MathRichText text={ref.snippet} inline compact />
                </p>
              )}
            </button>
          ))}
      </div>
    </div>
  );
}
