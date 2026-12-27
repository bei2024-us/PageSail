import { ArrowUpRight, Headphones, Plus, Sparkles } from 'lucide-react';
import { useState } from 'react';
import { INITIAL_INSIGHT_EDGES, INITIAL_INSIGHT_NODES } from '../data/mockWorkspace';
import { usePrototypeStore } from '../store/usePrototypeStore';
import { cn } from '../utils/cn';

export function ExploreView() {
  const {
    exploreTab,
    setExploreTab,
    resolveArtwork,
    openDocument,
    archives,
    markArchiveRead,
    triggerNewArchive,
    playTrack,
    navigate,
  } = usePrototypeStore();

  const [selectedNodeId, setSelectedNodeId] = useState<string>(INITIAL_INSIGHT_NODES[0].id);
  const selectedNode = INITIAL_INSIGHT_NODES.find((n) => n.id === selectedNodeId) ?? INITIAL_INSIGHT_NODES[0];

  return (
    <div className="max-w-[1160px] mx-auto px-4 sm:px-6 lg:px-10 py-6 lg:py-8 space-y-6">
      {/* Header Banner with Swappable Artwork */}
      <section className="relative overflow-hidden rounded-[var(--ps-radius-card)] border border-[var(--ps-border)] p-6 sm:p-8 bg-[var(--ps-surface)]">
        <img
          src={resolveArtwork('exploreHeader')}
          alt=""
          className="absolute inset-0 w-full h-full object-cover ps-artwork-adaptive pointer-events-none select-none"
        />
        <div className="absolute inset-0 ps-hero-scrim pointer-events-none" />
        <div className="relative z-10 flex flex-wrap items-end justify-between gap-4">
          <div className="space-y-1.5 max-w-lg">
            <h1 className="font-display text-[26px] font-semibold leading-tight">知识探索</h1>
            <p className="text-[14px] text-[var(--ps-ink-secondary)] leading-[1.55]">
              将散落的精读笔记、公式推导与语音速记织成可溯源的概念图谱与周期回顾。
            </p>
          </div>
          <div className="flex items-center p-1 rounded-full bg-[var(--ps-surface)] border border-[var(--ps-border)]">
            {(
              [
                ['tree', '知识图谱'],
                ['archive', '思想织锦'],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => setExploreTab(id)}
                className={cn(
                  'h-8 px-4 rounded-full text-[13px] font-medium transition-colors whitespace-nowrap',
                  exploreTab === id
                    ? 'bg-[var(--ps-accent)] text-[var(--ps-accent-ink)]'
                    : 'text-[var(--ps-ink-secondary)] hover:text-[var(--ps-ink)]',
                )}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      </section>

      {exploreTab === 'tree' ? (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
          {/* Interactive SVG Insight Tree */}
          <section className="lg:col-span-8 ps-card overflow-hidden">
            <div className="flex items-center justify-between px-4 h-11 border-b border-[var(--ps-border)] text-[12.5px] text-[var(--ps-ink-muted)]">
              <span>概念与文档关系图（点击节点查看原文证据）</span>
              <span className="tabular-nums">
                {INITIAL_INSIGHT_NODES.length} 节点 · {INITIAL_INSIGHT_EDGES.length} 连线
              </span>
            </div>
            <div className="bg-[var(--ps-bg-subtle)]/60 p-2 sm:p-4 overflow-x-auto">
              <svg viewBox="0 0 740 420" className="w-full min-w-[540px] h-auto" role="img" aria-label="知识关系图谱">
                {INITIAL_INSIGHT_EDGES.map((edge) => {
                  const from = INITIAL_INSIGHT_NODES.find((n) => n.id === edge.from);
                  const to = INITIAL_INSIGHT_NODES.find((n) => n.id === edge.to);
                  if (!from || !to) return null;
                  const highlighted = selectedNodeId === edge.from || selectedNodeId === edge.to;
                  const midX = (from.x + to.x) / 2;
                  const midY = (from.y + to.y) / 2 - 14;
                  return (
                    <g key={edge.id}>
                      <path
                        d={`M ${from.x} ${from.y} Q ${midX} ${midY} ${to.x} ${to.y}`}
                        fill="none"
                        stroke={highlighted ? 'var(--ps-accent)' : 'var(--ps-border-strong)'}
                        strokeWidth={highlighted ? 2.2 : 1.4}
                        strokeDasharray={highlighted ? undefined : '4 4'}
                      />
                    </g>
                  );
                })}
                {INITIAL_INSIGHT_NODES.map((node) => {
                  const selected = selectedNodeId === node.id;
                  const isTopic = node.kind === 'topic';
                  return (
                    <g
                      key={node.id}
                      transform={`translate(${node.x}, ${node.y})`}
                      className="cursor-pointer"
                      onClick={() => setSelectedNodeId(node.id)}
                    >
                      <rect
                        x={isTopic ? -72 : -64}
                        y={-22}
                        width={isTopic ? 144 : 128}
                        height={44}
                        rx={isTopic ? 22 : 10}
                        fill={
                          selected
                            ? 'var(--ps-accent)'
                            : isTopic
                              ? 'var(--ps-surface)'
                              : 'var(--ps-surface-raised)'
                        }
                        stroke={selected ? 'var(--ps-accent)' : isTopic ? 'var(--ps-warm)' : 'var(--ps-border-strong)'}
                        strokeWidth={selected ? 2 : 1.3}
                      />
                      <text
                        textAnchor="middle"
                        dominantBaseline="central"
                        fill={selected ? 'var(--ps-accent-ink)' : 'var(--ps-ink)'}
                        fontSize="13"
                        fontWeight={selected || isTopic ? 600 : 500}
                      >
                        {node.label}
                      </text>
                    </g>
                  );
                })}
              </svg>
            </div>
          </section>

          {/* Evidence Inspector */}
          <aside className="lg:col-span-4 ps-card p-5 space-y-4">
            <div className="space-y-1.5">
              <span className="text-[11.5px] font-medium px-2 py-0.5 rounded-full bg-[var(--ps-bg-subtle)] text-[var(--ps-ink-secondary)]">
                {selectedNode.kind === 'topic' ? '主题簇节点' : '关联文档节点'}
              </span>
              <h2 className="font-display text-[20px] font-semibold pt-1">{selectedNode.label}</h2>
              <p className="text-[13.5px] text-[var(--ps-ink-secondary)] leading-[1.55]">
                {selectedNode.summary}
              </p>
            </div>

            <div className="pt-3 border-t border-[var(--ps-border)] space-y-3">
              <p className="text-[12px] font-medium text-[var(--ps-ink-muted)]">
                原文证据锚点（{selectedNode.evidence.length}）
              </p>
              {selectedNode.evidence.map((ev, i) => (
                <button
                  key={i}
                  type="button"
                  onClick={() => openDocument(ev.docId, ev.paragraphId)}
                  className="w-full p-3.5 rounded-[12px] bg-[var(--ps-bg-subtle)] hover:bg-[var(--ps-accent-soft)] text-left transition-colors space-y-1.5"
                >
                  <div className="flex items-center justify-between gap-2 text-[12.5px] font-medium text-[var(--ps-ink)]">
                    <span className="truncate">{ev.docTitle}</span>
                    <ArrowUpRight className="w-3.5 h-3.5 text-[var(--ps-accent)] shrink-0" />
                  </div>
                  <p className="text-[12.5px] text-[var(--ps-ink-secondary)] leading-[1.5]">{ev.snippet}</p>
                  {ev.figure && (
                    <span className="inline-block text-[11px] font-mono-data text-[var(--ps-warm-ink)] bg-[var(--ps-warm-soft)] px-2 py-0.5 rounded">
                      含图证：{ev.figure}
                    </span>
                  )}
                </button>
              ))}
            </div>
          </aside>
        </div>
      ) : (
        /* MindSync Archive */
        <div className="space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-[17px] font-semibold">周期回顾归档</h2>
            <button
              type="button"
              onClick={triggerNewArchive}
              className="inline-flex items-center gap-1.5 h-9 px-4 rounded-[var(--ps-radius-control)] bg-[var(--ps-accent)] text-[var(--ps-accent-ink)] text-[13px] font-medium hover:bg-[var(--ps-accent-hover)]"
            >
              <Plus className="w-4 h-4" />
              生成本期复盘
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {archives.map((arc) => (
              <article key={arc.id} className="ps-card p-5 flex gap-4 items-start">
                <img
                  src={resolveArtwork('mindsyncCover')}
                  alt=""
                  className="w-20 h-20 sm:w-24 sm:h-24 rounded-[12px] object-cover shrink-0 ps-artwork-adaptive"
                />
                <div className="flex-1 min-w-0 space-y-2">
                  <div className="flex items-center gap-2 text-[12px] text-[var(--ps-ink-muted)] tabular-nums">
                    {arc.unread && (
                      <span className="w-2 h-2 rounded-full bg-[var(--ps-warm)] shrink-0" aria-label="未读" />
                    )}
                    <span>{arc.month}</span>
                    <span>·</span>
                    <span>{arc.docCount} 份资料</span>
                  </div>
                  <h3 className="font-display text-[17px] font-semibold leading-[1.35]">{arc.title}</h3>
                  <p className="text-[13px] text-[var(--ps-ink-secondary)] leading-[1.55] line-clamp-2">
                    {arc.summary}
                  </p>
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
                    <div className="flex flex-wrap gap-1.5">
                      {arc.keywords.map((kw) => (
                        <span
                          key={kw}
                          className="text-[11px] px-2 py-0.5 rounded-full bg-[var(--ps-bg-subtle)] text-[var(--ps-ink-secondary)]"
                        >
                          {kw}
                        </span>
                      ))}
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        markArchiveRead(arc.id);
                        playTrack(arc.trackId, true);
                        navigate('player');
                      }}
                      className="inline-flex items-center gap-1 h-8 px-3 rounded-full bg-[var(--ps-accent-soft)] text-[var(--ps-accent)] text-[12px] font-medium hover:opacity-90"
                    >
                      <Headphones className="w-3.5 h-3.5" />
                      收听复盘
                    </button>
                  </div>
                </div>
              </article>
            ))}
          </div>

          <div className="ps-card-subtle p-4 flex items-center gap-2.5 text-[12.5px] text-[var(--ps-ink-secondary)]">
            <Sparkles className="w-4 h-4 text-[var(--ps-warm)] shrink-0" />
            <span>双击播放器中的任意一句复盘台词，可直接跳转回对应资料段落核查出处。</span>
          </div>
        </div>
      )}
    </div>
  );
}
