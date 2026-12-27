import { CheckCircle2, Cpu, Database, Headphones, RefreshCw, RotateCcw, Trash2 } from 'lucide-react';
import { usePrototypeStore } from '../store/usePrototypeStore';
import type { ResourceTab } from '../types/models';
import { cn } from '../utils/cn';

export function ResourcesView() {
  const {
    resourceTab,
    setResourceTab,
    documents,
    vectorDocs,
    minilmReady,
    minilmBackfilling,
    triggerMinilmBackfill,
    evictVectorDoc,
    restoreVectorDoc,
    tracks,
    toggleTrackCache,
    readLaterFiles,
  } = usePrototypeStore();

  const activeVectors = vectorDocs.filter((v) => v.status === 'active');
  const evictedVectors = vectorDocs.filter((v) => v.status === 'evicted');
  const totalVectorKB = activeVectors.reduce((sum, v) => sum + v.sizeKB, 0);
  const totalAudioMB = tracks.filter((t) => t.cachedLocally).reduce((sum, t) => sum + t.sizeMB, 0);

  return (
    <div className="max-w-[1080px] mx-auto px-4 sm:px-6 lg:px-10 py-6 lg:py-9 space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="space-y-1">
          <h1 className="font-display text-[26px] font-semibold">设备与资源管理</h1>
          <p className="text-[13.5px] text-[var(--ps-ink-muted)]">
            管理本机离线文档缓存、MiniLM 向量索引副本与伴读音频存储占用。
          </p>
        </div>
        <div className="flex items-center p-1 rounded-full bg-[var(--ps-bg-subtle)] border border-[var(--ps-border)]">
          {(
            [
              ['overview', '存储概览'],
              ['vectors', '向量恢复中心'],
              ['audio', '音频缓存'],
            ] as [ResourceTab, string][]
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setResourceTab(id)}
              className={cn(
                'h-8 px-3.5 rounded-full text-[13px] font-medium transition-colors whitespace-nowrap',
                resourceTab === id
                  ? 'bg-[var(--ps-surface)] text-[var(--ps-accent)] shadow-[var(--ps-shadow-sm)]'
                  : 'text-[var(--ps-ink-secondary)] hover:text-[var(--ps-ink)]',
              )}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {resourceTab === 'overview' && (
        <div className="space-y-5">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div className="ps-card p-5 space-y-2">
              <div className="flex items-center gap-2 text-[13px] text-[var(--ps-ink-muted)]">
                <Database className="w-4 h-4 text-[var(--ps-accent)]" />
                本机缓存文档
              </div>
              <p className="text-[28px] font-semibold tabular-nums">{documents.length}</p>
              <p className="text-[12.5px] text-[var(--ps-ink-muted)] tabular-nums">
                另含收件箱临时文件 {readLaterFiles.length} 份
              </p>
            </div>
            <div className="ps-card p-5 space-y-2">
              <div className="flex items-center gap-2 text-[13px] text-[var(--ps-ink-muted)]">
                <Cpu className="w-4 h-4 text-[var(--ps-success)]" />
                MiniLM 本地向量
              </div>
              <p className="text-[28px] font-semibold tabular-nums">{(totalVectorKB / 1024).toFixed(2)} MB</p>
              <p className="text-[12.5px] text-[var(--ps-ink-muted)] tabular-nums">
                {activeVectors.reduce((s, v) => s + v.chunks, 0)} 个片段 · 配额上限 3.5 MB
              </p>
            </div>
            <div className="ps-card p-5 space-y-2">
              <div className="flex items-center gap-2 text-[13px] text-[var(--ps-ink-muted)]">
                <Headphones className="w-4 h-4 text-[var(--ps-warm)]" />
                伴读音频缓存
              </div>
              <p className="text-[28px] font-semibold tabular-nums">{totalAudioMB.toFixed(1)} MB</p>
              <p className="text-[12.5px] text-[var(--ps-ink-muted)] tabular-nums">
                {tracks.filter((t) => t.cachedLocally).length} 首离线可听
              </p>
            </div>
          </div>

          <section className="ps-card p-5 flex flex-wrap items-center justify-between gap-4">
            <div className="space-y-1">
              <p className="text-[15px] font-semibold flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4 text-[var(--ps-success)]" />
                端侧 MiniLM 语义检索模型就绪
              </p>
              <p className="text-[13px] text-[var(--ps-ink-secondary)]">
                模型：paraphrase-multilingual-MiniLM-L12-v2 · 仅负责本地语义检索向量计算，不涉及生成式对话。
              </p>
            </div>
            <button
              type="button"
              onClick={triggerMinilmBackfill}
              disabled={minilmBackfilling}
              className="inline-flex items-center gap-1.5 h-9 px-4 rounded-[var(--ps-radius-control)] bg-[var(--ps-accent)] text-[var(--ps-accent-ink)] text-[13px] font-medium"
            >
              <RefreshCw className={cn('w-4 h-4', minilmBackfilling && 'animate-spin')} />
              {minilmBackfilling ? '补算同步中…' : '立即增量补算'}
            </button>
          </section>
        </div>
      )}

      {resourceTab === 'vectors' && (
        <div className="space-y-5">
          <div className="ps-card p-4 flex flex-wrap items-center justify-between gap-3 text-[13px]">
            <span className="text-[var(--ps-ink-secondary)]">
              MiniLM 状态：<strong>{minilmReady ? '已就绪' : '未下载'}</strong> · 活跃索引 {activeVectors.length} 篇，已逐出 {evictedVectors.length} 篇
            </span>
            <button
              type="button"
              onClick={triggerMinilmBackfill}
              disabled={minilmBackfilling}
              className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg bg-[var(--ps-accent-soft)] text-[var(--ps-accent)] font-medium"
            >
              <RefreshCw className={cn('w-3.5 h-3.5', minilmBackfilling && 'animate-spin')} />
              增量同步
            </button>
          </div>

          <section className="space-y-2.5">
            <h2 className="text-[15px] font-semibold">本机活跃向量（{activeVectors.length}）</h2>
            <div className="ps-card divide-y divide-[var(--ps-border)]">
              {activeVectors.map((v) => (
                <div key={v.docId} className="flex items-center justify-between gap-4 px-4 py-3.5">
                  <div className="min-w-0">
                    <p className="text-[14px] font-medium truncate">{v.title}</p>
                    <p className="text-[12px] text-[var(--ps-ink-muted)] tabular-nums mt-0.5">
                      {v.chunks} 片段 · {v.sizeKB} KB · 最近访问 {v.lastAccessed}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => evictVectorDoc(v.docId)}
                    className="h-8 px-3 rounded-lg border border-[var(--ps-border)] text-[12.5px] text-[var(--ps-ink-secondary)] hover:border-[var(--ps-danger)] hover:text-[var(--ps-danger)] shrink-0"
                  >
                    逐出本机
                  </button>
                </div>
              ))}
            </div>
          </section>

          <section className="space-y-2.5">
            <h2 className="text-[15px] font-semibold">已逐出 · 可随时恢复（{evictedVectors.length}）</h2>
            <div className="ps-card divide-y divide-[var(--ps-border)]">
              {evictedVectors.length === 0 ? (
                <p className="px-4 py-6 text-center text-[13px] text-[var(--ps-ink-muted)]">暂无已逐出文档</p>
              ) : (
                evictedVectors.map((v) => (
                  <div key={v.docId} className="flex items-center justify-between gap-4 px-4 py-3.5">
                    <div className="min-w-0">
                      <p className="text-[14px] font-medium truncate text-[var(--ps-ink-secondary)]">{v.title}</p>
                      <p className="text-[12px] text-[var(--ps-ink-muted)] tabular-nums mt-0.5">
                        {v.chunks} 片段 · 约 {v.sizeKB} KB
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => restoreVectorDoc(v.docId)}
                      className="inline-flex items-center gap-1 h-8 px-3 rounded-lg bg-[var(--ps-accent-soft)] text-[var(--ps-accent)] text-[12.5px] font-medium shrink-0"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                      恢复索引
                    </button>
                  </div>
                ))
              )}
            </div>
          </section>
        </div>
      )}

      {resourceTab === 'audio' && (
        <div className="ps-card divide-y divide-[var(--ps-border)]">
          {tracks.map((track) => (
            <div key={track.id} className="flex items-center justify-between gap-4 px-4 py-4">
              <div className="min-w-0">
                <p className="text-[14.5px] font-medium truncate">{track.title}</p>
                <p className="text-[12.5px] text-[var(--ps-ink-muted)] tabular-nums mt-0.5">
                  {track.kind === 'mind_sync' ? '思想织锦' : '单篇伴读'} · {track.sizeMB} MB · 更新于 {track.updatedAt}
                </p>
              </div>
              <button
                type="button"
                onClick={() => toggleTrackCache(track.id)}
                className={cn(
                  'inline-flex items-center gap-1.5 h-8 px-3 rounded-lg text-[12.5px] font-medium shrink-0',
                  track.cachedLocally
                    ? 'border border-[var(--ps-border)] text-[var(--ps-ink-secondary)] hover:text-[var(--ps-danger)] hover:border-[var(--ps-danger)]'
                    : 'bg-[var(--ps-accent-soft)] text-[var(--ps-accent)]',
                )}
              >
                {track.cachedLocally ? <Trash2 className="w-3.5 h-3.5" /> : <RotateCcw className="w-3.5 h-3.5" />}
                {track.cachedLocally ? '清理缓存' : '缓存到本机'}
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
