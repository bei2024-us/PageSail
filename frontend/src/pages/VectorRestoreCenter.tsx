import { SectionSubNav, RESOURCE_TABS } from '../components/SectionSubNav';
import type { AppView } from '../lib/navigation';
import { useCallback, useEffect, useState, type Dispatch, type SetStateAction } from 'react';
import { motion } from 'motion/react';
import { ArrowLeft, Layers, RotateCcw, ArchiveRestore, Trash2, Check, AlertCircle } from 'lucide-react';
import { cn } from '../lib/utils';
import { formatCompactVectorVersion } from '../lib/vector-display';
import { formatCompactDocumentId, formatReadableVectorDocTitle } from '../lib/documentTitle';
import { fetchVectorSyncStatus } from '../api/rag';
import type { VectorSyncStatusResponse } from '../types/rag';
import {
  readLocalVectorSyncMeta,
  type LocalVectorSyncMeta,
} from '../offline/vectorSync';
import {
  getLocalVectorChunkCount,
  getLocalVectorDocSummaries,
  pickLeastRecentlyAccessedDocs,
  removeVectorDocsByIds,
  type LocalVectorDocSummary,
} from '../offline/vectorStore';
import { readLocalEmbeddingModelState } from '../offline/localEmbeddingModelManager';
import { startLocalEmbeddingBackfill } from '../offline/localEmbeddingTasks';
import { syncAllVectorDeltaPages } from '../offline/vectorSyncRunner';
import { ensureLocalVectorStoreHydrated } from '../offline/vectorStore';
import {
  evictVectorDocs,
  getEvictedVectorDocIds,
  getEvictedVectorDocs,
  restoreVectorDocs,
  type EvictedVectorDoc,
} from '../offline/vectorRestoreCenter';

const AUTO_NETWORK_BACKOFF_MS = 30_000;
let autoNetworkBackoffUntil = 0;

const inAutoNetworkBackoff = (): boolean => Date.now() < autoNetworkBackoffUntil;
const enterAutoNetworkBackoff = (durationMs = AUTO_NETWORK_BACKOFF_MS): void => {
  autoNetworkBackoffUntil = Date.now() + durationMs;
};
const clearAutoNetworkBackoff = (): void => {
  autoNetworkBackoffUntil = 0;
};
const canAttemptAutoNetwork = (): boolean => {
  if (inAutoNetworkBackoff()) {
    return false;
  }
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return false;
  }
  return true;
};

const formatRelativeDateTime = (value: string | null | undefined): string => {
  if (!value) {
    return '暂无记录';
  }
  const time = new Date(value).getTime();
  if (Number.isNaN(time)) {
    return '暂无记录';
  }
  const delta = Date.now() - time;
  if (delta < 60_000) {
    return '刚刚';
  }
  if (delta < 3_600_000) {
    return `${Math.max(1, Math.floor(delta / 60_000))} 分钟前`;
  }
  if (delta < 86_400_000) {
    return `${Math.max(1, Math.floor(delta / 3_600_000))} 小时前`;
  }
  return `${Math.max(1, Math.floor(delta / 86_400_000))} 天前`;
};

const toggleDocSelection = (
  docId: string,
  setter: Dispatch<SetStateAction<string[]>>,
) => {
  setter((current) =>
    current.includes(docId) ? current.filter((item) => item !== docId) : [...current, docId],
  );
};

export default function VectorRestoreCenter({ onBack, onNavigate }: {
  onBack: () => void;
  onNavigate?: (view: AppView) => void;
}) {
  const [vectorSyncMeta, setVectorSyncMeta] = useState<LocalVectorSyncMeta | null>(null);
  const [remoteVectorStatus, setRemoteVectorStatus] = useState<VectorSyncStatusResponse | null>(null);
  const [localVectorChunkCount, setLocalVectorChunkCount] = useState(0);
  const [activeVectorDocs, setActiveVectorDocs] = useState<LocalVectorDocSummary[]>([]);
  const [evictedVectorDocs, setEvictedVectorDocs] = useState<EvictedVectorDoc[]>([]);
  const [isVectorSyncLoading, setIsVectorSyncLoading] = useState(false);
  const [vectorSyncError, setVectorSyncError] = useState<string | null>(null);
  const [vectorActionMessage, setVectorActionMessage] = useState<string | null>(null);
  const [selectedEvictDocIds, setSelectedEvictDocIds] = useState<string[]>([]);
  const [selectedRestoreDocIds, setSelectedRestoreDocIds] = useState<string[]>([]);

  const refreshVectorOverview = useCallback(() => {
    setVectorSyncMeta(readLocalVectorSyncMeta());
    setLocalVectorChunkCount(getLocalVectorChunkCount());
    setActiveVectorDocs(getLocalVectorDocSummaries());
    setEvictedVectorDocs(getEvictedVectorDocs());
  }, []);

  const startBackgroundEmbeddingBackfillIfReady = useCallback(() => {
    if (readLocalEmbeddingModelState().runtimeMode !== 'hybrid_available') {
      return false;
    }
    void startLocalEmbeddingBackfill({ batchSize: 1 });
    return true;
  }, []);

  useEffect(() => {
    let stopped = false;

    const loadStatus = async () => {
      await ensureLocalVectorStoreHydrated();
      if (!stopped) {
        refreshVectorOverview();
      }
      if (!canAttemptAutoNetwork()) {
        return;
      }
      try {
        const status = await fetchVectorSyncStatus();
        if (stopped) {
          return;
        }
        setRemoteVectorStatus(status);
        setVectorSyncError(null);
        clearAutoNetworkBackoff();
      } catch {
        if (stopped) {
          return;
        }
        enterAutoNetworkBackoff();
        setVectorSyncError('离线索引状态暂不可用，稍后可在此页重试。');
      }
    };

    void loadStatus();
    return () => {
      stopped = true;
    };
  }, [refreshVectorOverview]);

  useEffect(() => {
    const handleVectorStoreError = () => {
      setVectorSyncError('本机存储写入受限，已改用兼容方式保存；请确认设备剩余空间。');
    };
    window.addEventListener('readverse:vector-store-error', handleVectorStoreError);
    return () => window.removeEventListener('readverse:vector-store-error', handleVectorStoreError);
  }, []);

  const handleManualVectorSync = async () => {
    setIsVectorSyncLoading(true);
    setVectorSyncError(null);
    try {
      const syncResult = await syncAllVectorDeltaPages({
        excludedDocIds: getEvictedVectorDocIds(),
        onProgress: ({ batch, synced, total, retained }) => {
          setVectorActionMessage(`正在同步第 ${batch} 批：已读取 ${synced} / ${total}，本机保留 ${retained} 段。`);
        },
      });
      const { snapshot, syncedCount, retainedCount, batchCount, lastResponse: result } = syncResult;
      const nextMeta = readLocalVectorSyncMeta();
      setVectorSyncMeta(nextMeta);
      setRemoteVectorStatus({
        device_uuid: result.device_uuid,
        server_version: result.server_version,
        total_vectors: result.total_vectors,
        collection_name: result.collection_name,
      });
      const queuedBackfill = startBackgroundEmbeddingBackfillIfReady();
      refreshVectorOverview();
      const evictedCount = Math.max(0, syncedCount - retainedCount);
      setVectorActionMessage(
        syncedCount > 0
          ? `已完成 ${batchCount} 批同步，共读取 ${syncedCount} 段；本机保留 ${snapshot.chunks.length} 段${
              evictedCount > 0 ? `，按容量清理 ${evictedCount} 段` : ''
            }${
              queuedBackfill ? '，离线语义索引将在后台自动更新' : ''
            }。`
          : `离线索引已是最新（${result.server_version}）。`,
      );
      clearAutoNetworkBackoff();
    } catch {
      enterAutoNetworkBackoff();
      setVectorSyncError('同步失败，请检查网络后重试。');
    } finally {
      setIsVectorSyncLoading(false);
    }
  };

  const handleEvictLeastRecentlyUsed = async () => {
    await ensureLocalVectorStoreHydrated();
    const targets = pickLeastRecentlyAccessedDocs(3);
    if (targets.length === 0) {
      setVectorActionMessage('当前没有可清理的本机索引。');
      return;
    }

    const nextSnapshot = removeVectorDocsByIds(targets.map((item) => item.docId));
    evictVectorDocs(targets);
    setSelectedEvictDocIds([]);
    refreshVectorOverview();
    setVectorActionMessage(
      `已清理 ${targets.length} 篇久未阅读的文章索引，本机剩余 ${nextSnapshot?.chunks.length ?? 0} 段。`,
    );
  };

  const handleEvictSelectedDocs = async () => {
    await ensureLocalVectorStoreHydrated();
    if (selectedEvictDocIds.length === 0) {
      setVectorActionMessage('请先勾选至少一篇文章再清理。');
      return;
    }
    const targets = activeVectorDocs.filter((item) => selectedEvictDocIds.includes(item.docId));
    if (targets.length === 0) {
      setVectorActionMessage('所选文章已不在本机索引中。');
      return;
    }

    removeVectorDocsByIds(targets.map((item) => item.docId));
    evictVectorDocs(targets);
    setSelectedEvictDocIds([]);
    refreshVectorOverview();
    setVectorActionMessage(`已清理 ${targets.length} 篇文章的本机索引。`);
  };

  const handleRestoreSelectedDocs = async () => {
    if (selectedRestoreDocIds.length === 0) {
      setVectorActionMessage('请先勾选至少一篇待恢复文档。');
      return;
    }
    if (!canAttemptAutoNetwork()) {
      setVectorActionMessage('当前离线，恢复所选需要联网后再执行。');
      return;
    }

    setIsVectorSyncLoading(true);
    setVectorSyncError(null);
    try {
      const nextExcludedDocIds = getEvictedVectorDocIds().filter(
        (docId) => !selectedRestoreDocIds.includes(docId),
      );
      const syncResult = await syncAllVectorDeltaPages({
        docIds: selectedRestoreDocIds,
        excludedDocIds: nextExcludedDocIds,
      });
      const { snapshot, lastResponse: result } = syncResult;
      const nextMeta = readLocalVectorSyncMeta();
      setVectorSyncMeta(nextMeta);
      setRemoteVectorStatus({
        device_uuid: result.device_uuid,
        server_version: result.server_version,
        total_vectors: result.total_vectors,
        collection_name: result.collection_name,
      });
      restoreVectorDocs(selectedRestoreDocIds);
      setSelectedRestoreDocIds([]);
      refreshVectorOverview();
      const queuedBackfill = startBackgroundEmbeddingBackfillIfReady();
      setVectorActionMessage(
        `已恢复 ${selectedRestoreDocIds.length} 篇文章，本机当前共 ${snapshot.chunks.length} 段索引${
          queuedBackfill ? '，离线语义索引将在后台自动更新' : ''
        }。`,
      );
      clearAutoNetworkBackoff();
    } catch {
      enterAutoNetworkBackoff();
      setVectorSyncError('恢复所选失败，请检查网络后重试。');
    } finally {
      setIsVectorSyncLoading(false);
    }
  };

  const vectorRemoteCount = remoteVectorStatus?.total_vectors ?? vectorSyncMeta?.totalVectors ?? 0;
  const canRestoreVectors = canAttemptAutoNetwork();

  return (
    <div className="min-h-screen bg-[var(--ps-bg)] font-sans text-[color:var(--ps-ink)]">
      <SectionSubNav
        eyebrow="Resources"
        title="本机与存储"
        description="同步离线搜索索引、恢复已清理的文章索引，或释放本机空间。"
        tabs={RESOURCE_TABS}
        activeView="restore"
        onNavigate={onNavigate ?? (() => onBack())}
        actions={
          <button type="button" aria-label="返回本机存储" onClick={onBack} className="ps-btn-ghost px-3 py-2 text-sm md:hidden">
            <ArrowLeft size={16} />返回
          </button>
        }
      />
      <div className="mx-auto max-w-6xl px-4 pb-16 pt-5 sm:px-6 lg:px-8">
        <motion.div
          initial={{ opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          className="ps-card min-w-0 overflow-hidden"
        >
          <div className="border-b border-[var(--ps-border)] p-5">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div>
                <div className="ps-tag bg-[var(--ps-accent-soft)] text-[color:var(--ps-accent)]">
                  <Layers className="w-3.5 h-3.5" />
                  Offline Index
                </div>
                <h2 className="mt-1 font-display text-lg font-semibold">
                  离线索引管理
                </h2>
                <p className="mt-1 text-sm leading-6 text-[color:var(--ps-ink-muted)]">
                  云端 {vectorRemoteCount} 段 · 本机已存 {localVectorChunkCount} 段 · 可恢复 {evictedVectorDocs.length} 篇
                  {vectorSyncMeta && !vectorSyncMeta.isComplete
                    ? ` · 待续传 ${vectorSyncMeta.syncedChunkCount} / ${vectorSyncMeta.totalVectors}`
                    : ''}
                </p>
              </div>
              <button
                onClick={handleManualVectorSync}
                disabled={isVectorSyncLoading}
                className="ps-btn-primary shrink-0 px-4 py-2.5 text-sm disabled:cursor-not-allowed disabled:opacity-60"
              >
                {isVectorSyncLoading ? '同步中…' : '同步索引'}
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 px-5 py-4 sm:grid-cols-3">
            <div className="min-w-0 ps-card-subtle p-4">
              <div className="text-[11px] font-medium uppercase tracking-[0.16em] text-[color:var(--ps-ink-muted)]">版本</div>
              <div
                title={vectorSyncMeta?.version || '未同步'}
                className="font-mono-data tabular-nums mt-2 truncate text-sm font-medium sm:text-base"
              >
                {formatCompactVectorVersion(vectorSyncMeta?.version)}
              </div>
            </div>
            <div className="min-w-0 ps-card-subtle p-4">
              <div className="text-[11px] font-medium uppercase tracking-[0.16em] text-[color:var(--ps-ink-muted)]">最近同步</div>
              <div className="font-mono-data tabular-nums mt-2 text-sm font-medium sm:text-base">
                {formatRelativeDateTime(vectorSyncMeta?.syncedAt)}
              </div>
            </div>
            <div className="min-w-0 ps-card-subtle p-4">
              <div className="text-[11px] font-medium uppercase tracking-[0.16em] text-[color:var(--ps-ink-muted)]">清理建议</div>
              <div className="font-mono-data tabular-nums mt-2 text-sm font-medium leading-6">
                {pickLeastRecentlyAccessedDocs(3).length > 0 ? `建议清理 ${pickLeastRecentlyAccessedDocs(3).length} 篇` : '当前无需清理'}
              </div>
            </div>
          </div>
        </motion.div>

        {vectorSyncError ? (
          <div className="mt-4 rounded-[var(--ps-radius-panel)] bg-[var(--ps-danger-soft)] text-[color:var(--ps-danger)] px-4 py-3 text-sm leading-6">
            <span className="inline-flex items-center gap-2">
              <AlertCircle className="w-4 h-4" />
              {vectorSyncError}
            </span>
          </div>
        ) : null}

        {vectorActionMessage ? (
          <div className="mt-4 ps-card-subtle px-4 py-3 text-sm leading-6 text-[color:var(--ps-ink-secondary)] [overflow-wrap:anywhere]">
            {vectorActionMessage}
          </div>
        ) : null}

        <div className="ps-card mt-5 p-4 sm:p-5">
          <div className="mb-4 flex flex-wrap items-start justify-between gap-4">
            <div>
              <h2 className="font-display text-lg font-semibold">可恢复的文章索引</h2>
              <p className="mt-1 text-sm text-[color:var(--ps-ink-muted)]">
                这些文章仅清理了本机索引，原文仍然保留。
              </p>
            </div>
            <button
              onClick={handleRestoreSelectedDocs}
              disabled={isVectorSyncLoading || !canRestoreVectors}
              className="ps-btn-secondary shrink-0 px-4 py-2.5 text-sm disabled:cursor-not-allowed disabled:opacity-60"
            >
              {!canRestoreVectors ? '恢复需联网' : isVectorSyncLoading ? '恢复中...' : '恢复所选'}
            </button>
          </div>

          <div className="space-y-2">
            {evictedVectorDocs.length === 0 ? (
              <div className="ps-card-subtle border border-dashed border-[var(--ps-border-strong)] px-4 py-6 text-center text-sm text-[color:var(--ps-ink-muted)]">
                当前还没有可恢复的文章。
              </div>
            ) : (
              evictedVectorDocs.map((doc) => {
                const selected = selectedRestoreDocIds.includes(doc.docId);
                return (
                  <button
                    key={doc.docId}
                    onClick={() => toggleDocSelection(doc.docId, setSelectedRestoreDocIds)}
                    aria-pressed={selected}
                    className="w-full cursor-pointer rounded-[var(--ps-radius-control)] border border-[var(--ps-border)] px-4 py-3 text-left transition-colors hover:border-[var(--ps-border-strong)] aria-pressed:border-[var(--ps-accent)] aria-pressed:bg-[var(--ps-accent-soft)]"
                  >
                    <div className="flex min-w-0 items-start justify-between gap-3">
                      <div className="min-w-0 flex-1">
                        <div
                          title={doc.title}
                          className="line-clamp-2 overflow-hidden break-words text-sm font-medium [overflow-wrap:anywhere]"
                        >
                          {formatReadableVectorDocTitle(doc.title, doc.sourceUrl)}
                        </div>
                        <div className="mt-1 break-all text-xs leading-5 text-[color:var(--ps-ink-muted)]">
                          {formatCompactDocumentId(doc.docId)}
                        </div>
                        <div className="text-xs leading-5 text-[color:var(--ps-ink-muted)]">
                          {doc.chunkCount} 段 · 清理于 {formatRelativeDateTime(doc.evictedAt)}
                        </div>
                      </div>
                      <div className={cn(
                        'mt-0.5 grid size-5 shrink-0 place-items-center rounded border',
                        selected ? 'border-transparent bg-[var(--ps-accent)] text-[color:var(--ps-accent-ink)]' : 'border-[var(--ps-border-strong)] text-transparent',
                      )}>
                        <Check className="w-3.5 h-3.5" />
                      </div>
                    </div>
                  </button>
                );
              })
            )}
          </div>

          <div className="mt-3 ps-card-subtle px-4 py-3 text-sm leading-6 text-[color:var(--ps-ink-muted)]">
            <span className="inline-flex items-center gap-2">
              <ArchiveRestore className="w-4 h-4" />
              {canRestoreVectors ? '恢复需要联网；完成后即可再次离线查找这篇文章。' : '当前离线，联网后即可恢复。'}
            </span>
          </div>
        </div>

        <div className="ps-card mt-5 p-4 sm:p-5">
          <div className="mb-4 flex flex-wrap items-start justify-between gap-4">
            <div>
              <h2 className="font-display text-lg font-semibold">本机已存索引</h2>
              <p className="mt-1 text-sm text-[color:var(--ps-ink-muted)]">
                可一键清理最久未使用的最多 3 篇文章索引，或勾选指定文章释放本机空间（原文不会删除）。
              </p>
            </div>
            <button
              onClick={handleEvictLeastRecentlyUsed}
              className="ps-btn-secondary shrink-0 px-4 py-2.5 text-sm disabled:cursor-not-allowed disabled:opacity-60"
            >
              <span className="inline-flex items-center gap-2">
                <RotateCcw className="w-4 h-4" />
                {pickLeastRecentlyAccessedDocs(3).length > 0
                  ? `清理最久未使用的 ${pickLeastRecentlyAccessedDocs(3).length} 篇文章索引`
                  : '清理久未使用的文章索引'}
              </span>
            </button>
          </div>

          <div className="space-y-2">
            {activeVectorDocs.length === 0 ? (
              <div className="ps-card-subtle border border-dashed border-[var(--ps-border-strong)] px-4 py-6 text-center text-sm text-[color:var(--ps-ink-muted)]">
                当前本机没有已存的离线索引。
              </div>
            ) : (
              activeVectorDocs.map((doc) => {
                const selected = selectedEvictDocIds.includes(doc.docId);
                return (
                  <button
                    key={doc.docId}
                    onClick={() => toggleDocSelection(doc.docId, setSelectedEvictDocIds)}
                    aria-pressed={selected}
                    className="w-full cursor-pointer rounded-[var(--ps-radius-control)] border border-[var(--ps-border)] px-4 py-3 text-left transition-colors hover:border-[var(--ps-border-strong)] aria-pressed:border-[var(--ps-accent)] aria-pressed:bg-[var(--ps-accent-soft)]"
                  >
                    <div className="flex min-w-0 items-start justify-between gap-3">
                      <div className="min-w-0 flex-1">
                        <div
                          title={doc.title}
                          className="line-clamp-2 overflow-hidden break-words text-sm font-medium [overflow-wrap:anywhere]"
                        >
                          {formatReadableVectorDocTitle(doc.title, doc.sourceUrl)}
                        </div>
                        <div className="mt-1 break-all text-xs leading-5 text-[color:var(--ps-ink-muted)]">
                          {formatCompactDocumentId(doc.docId)}
                        </div>
                        <div className="text-xs leading-5 text-[color:var(--ps-ink-muted)]">
                          {doc.chunkCount} 段 · 最近阅读 {formatRelativeDateTime(doc.lastAccessedAt)}
                        </div>
                      </div>
                      <div className={cn(
                        'mt-0.5 grid size-5 shrink-0 place-items-center rounded border',
                        selected ? 'border-transparent bg-[var(--ps-accent)] text-[color:var(--ps-accent-ink)]' : 'border-[var(--ps-border-strong)] text-transparent',
                      )}>
                        <Check className="w-3.5 h-3.5" />
                      </div>
                    </div>
                  </button>
                );
              })
            )}
          </div>

          <button
            onClick={handleEvictSelectedDocs}
            className="ps-btn-ghost shrink-0 px-4 py-2.5 text-sm disabled:cursor-not-allowed disabled:opacity-60 mt-3 w-full"
          >
            <span className="inline-flex items-center gap-2">
              <Trash2 className="text-[color:var(--ps-danger)] w-4 h-4" />
              立即清理所选
            </span>
          </button>
        </div>
      </div>
    </div>
  );
}
