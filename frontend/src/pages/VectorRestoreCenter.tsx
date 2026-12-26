import { useShallow } from 'zustand/react/shallow';
import { useCallback, useEffect, useState, type Dispatch, type SetStateAction } from 'react';
import { motion } from 'motion/react';
import { ChevronLeft, Layers, RotateCcw, ArchiveRestore, Trash2, Check, AlertCircle } from 'lucide-react';
import { useAppStore } from '../store/useAppStore';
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

export default function VectorRestoreCenter({ onBack }: { onBack: () => void }) {
  const { theme } = useAppStore(useShallow((state) => ({
    theme: state.theme,
  })));
  const isDarkMode = theme === 'dark';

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
        setVectorSyncError('向量状态暂不可用，稍后可在此页面重新同步。');
      }
    };

    void loadStatus();
    return () => {
      stopped = true;
    };
  }, [refreshVectorOverview]);

  useEffect(() => {
    const handleVectorStoreError = () => {
      setVectorSyncError('IndexedDB 写入失败，已尝试回退本机兼容存储；请确认设备剩余空间。');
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
          setVectorActionMessage(`正在同步第 ${batch} 批：已同步 ${synced} / ${total}，本机保留 ${retained} 条。`);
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
          ? `已完成 ${batchCount} 批同步，共读取 ${syncedCount} 条；本机保留 ${snapshot.chunks.length} 条${
              evictedCount > 0 ? `，按容量策略淘汰 ${evictedCount} 条` : ''
            }${
              queuedBackfill ? '，端侧语义向量将在后台增量回填' : ''
            }。`
          : `向量版本已是最新（${result.server_version}）。`,
      );
      clearAutoNetworkBackoff();
    } catch {
      enterAutoNetworkBackoff();
      setVectorSyncError('向量同步失败，请检查网络后重试。');
    } finally {
      setIsVectorSyncLoading(false);
    }
  };

  const handleEvictLeastRecentlyUsed = async () => {
    await ensureLocalVectorStoreHydrated();
    const targets = pickLeastRecentlyAccessedDocs(3);
    if (targets.length === 0) {
      setVectorActionMessage('当前没有可清理的本地向量文档。');
      return;
    }

    const nextSnapshot = removeVectorDocsByIds(targets.map((item) => item.docId));
    evictVectorDocs(targets);
    setSelectedEvictDocIds([]);
    refreshVectorOverview();
    setVectorActionMessage(
      `已按最久未访问清理 ${targets.length} 篇文档，本地剩余 ${nextSnapshot?.chunks.length ?? 0} 条向量。`,
    );
  };

  const handleEvictSelectedDocs = async () => {
    await ensureLocalVectorStoreHydrated();
    if (selectedEvictDocIds.length === 0) {
      setVectorActionMessage('请先勾选至少一篇活跃文档，再执行立即淘汰。');
      return;
    }
    const targets = activeVectorDocs.filter((item) => selectedEvictDocIds.includes(item.docId));
    if (targets.length === 0) {
      setVectorActionMessage('选中的文档已不在当前活跃向量集合中。');
      return;
    }

    removeVectorDocsByIds(targets.map((item) => item.docId));
    evictVectorDocs(targets);
    setSelectedEvictDocIds([]);
    refreshVectorOverview();
    setVectorActionMessage(`已立即淘汰 ${targets.length} 篇文档的本地向量副本。`);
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
        `已恢复 ${selectedRestoreDocIds.length} 篇文档，本地当前共 ${snapshot.chunks.length} 条向量${
          queuedBackfill ? '，端侧语义向量将在后台增量回填' : ''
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
    <div
      className={cn(
        'restore-page min-h-screen transition-colors duration-700',
        isDarkMode ? 'bg-[#0F1117] text-gray-100' : 'bg-[#F6F7FB] text-gray-900',
      )}
    >
      <header
        className={cn(
          'section-header section-back sticky top-0 z-20 flex items-center justify-between border-b p-6 backdrop-blur-2xl',
          isDarkMode ? 'border-white/5 bg-[#151518]/78' : 'border-black/5 bg-[#F9F8F6]/82',
        )}
      >
        <button
          aria-label="返回资源管理" onClick={onBack}
          className={cn('rounded-full p-2 -ml-2 transition-colors', isDarkMode ? 'hover:bg-white/10' : 'hover:bg-black/5')}
        >
          <ChevronLeft className={cn('h-6 w-6', isDarkMode ? 'text-gray-300' : 'text-gray-600')} />
        </button>
        <div className="text-center">
          <div className={cn('text-[11px] font-medium tracking-[0.3em] uppercase', isDarkMode ? 'text-gray-400' : 'text-gray-500')}>
            Vector Control
          </div>
          <h1 className={cn('mt-2 text-lg font-semibold', isDarkMode ? 'text-gray-100' : 'text-gray-900')}>向量恢复中心</h1>
        </div>
        <div className="w-10" />
      </header>
      <div className="restore-layout mx-auto max-w-[720px]">


        <motion.div
          initial={{ opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          className={cn(
            'overflow-hidden rounded-[30px] border backdrop-blur-xl',
            isDarkMode ? 'border-white/8 bg-[#171922]/88' : 'border-black/6 bg-white/88',
          )}
        >
          <div
            className={cn(
              'border-b px-5 py-5',
              isDarkMode ? 'border-white/8 bg-white/[0.03]' : 'border-black/5 bg-[#F8F5FF]/80',
            )}
          >
            <div className="flex items-start justify-between gap-4">
              <div>
                <div className="inline-flex items-center gap-2 rounded-full border px-3 py-1 text-[11px] tracking-[0.18em] uppercase text-[#6B46C1] dark:text-[#D6BCFA] border-[#6B46C1]/15 dark:border-[#D6BCFA]/15 bg-[#6B46C1]/8 dark:bg-[#D6BCFA]/10">
                  <Layers className="w-3.5 h-3.5" />
                  Vector Control
                </div>
                <h1 className={cn('mt-3 text-[22px] font-medium', isDarkMode ? 'text-gray-100' : 'text-gray-900')}>
                  向量缓存治理
                </h1>
                <p className={cn('mt-1 text-sm leading-6', isDarkMode ? 'text-gray-400' : 'text-gray-500')}>
                  服务端 {vectorRemoteCount} 条 · 本地保留 {localVectorChunkCount} 条 · 待恢复 {evictedVectorDocs.length} 篇
                  {vectorSyncMeta && !vectorSyncMeta.isComplete
                    ? ` · 待续传 ${vectorSyncMeta.syncedChunkCount} / ${vectorSyncMeta.totalVectors}`
                    : ''}
                </p>
              </div>
              <button
                onClick={handleManualVectorSync}
                disabled={isVectorSyncLoading}
                className={cn(
                  'rounded-2xl px-4 py-3 text-sm font-medium transition-colors disabled:opacity-60',
                  isDarkMode ? 'bg-[#2D1B4E]/40 text-[#EADFFF] hover:bg-[#2D1B4E]/55' : 'bg-[#F4EEFF] text-[#6B46C1] hover:bg-[#EBDDFF]',
                )}
              >
                {isVectorSyncLoading ? '同步中...' : '同步向量'}
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 px-5 py-4 sm:grid-cols-3">
            <div className={cn('min-w-0 rounded-2xl border p-4', isDarkMode ? 'border-white/8 bg-white/[0.03]' : 'border-black/5 bg-[#FAFAFC]')}>
              <div className={cn('text-[12px] uppercase tracking-[0.14em]', isDarkMode ? 'text-gray-500' : 'text-gray-400')}>版本</div>
              <div
                title={vectorSyncMeta?.version || '未同步'}
                className={cn('mt-2 truncate text-sm font-medium sm:text-base', isDarkMode ? 'text-gray-100' : 'text-gray-900')}
              >
                {formatCompactVectorVersion(vectorSyncMeta?.version)}
              </div>
            </div>
            <div className={cn('min-w-0 rounded-2xl border p-4', isDarkMode ? 'border-white/8 bg-white/[0.03]' : 'border-black/5 bg-[#FAFAFC]')}>
              <div className={cn('text-[12px] uppercase tracking-[0.14em]', isDarkMode ? 'text-gray-500' : 'text-gray-400')}>最近同步</div>
              <div className={cn('mt-2 text-sm font-medium sm:text-base', isDarkMode ? 'text-gray-100' : 'text-gray-900')}>
                {formatRelativeDateTime(vectorSyncMeta?.syncedAt)}
              </div>
            </div>
            <div className={cn('min-w-0 rounded-2xl border p-4', isDarkMode ? 'border-white/8 bg-white/[0.03]' : 'border-black/5 bg-[#FAFAFC]')}>
              <div className={cn('text-[12px] uppercase tracking-[0.14em]', isDarkMode ? 'text-gray-500' : 'text-gray-400')}>清理建议</div>
              <div className={cn('mt-2 text-sm font-medium leading-6', isDarkMode ? 'text-gray-100' : 'text-gray-900')}>
                {pickLeastRecentlyAccessedDocs(3).length > 0 ? `建议清理 ${pickLeastRecentlyAccessedDocs(3).length} 篇` : '当前无需清理'}
              </div>
            </div>
          </div>
        </motion.div>

        {vectorSyncError ? (
          <div className={cn('mt-4 rounded-[24px] border px-4 py-3 text-sm leading-6', isDarkMode ? 'border-red-400/20 bg-red-900/10 text-red-200' : 'border-red-300/40 bg-red-50 text-red-700')}>
            <span className="inline-flex items-center gap-2">
              <AlertCircle className="w-4 h-4" />
              {vectorSyncError}
            </span>
          </div>
        ) : null}

        {vectorActionMessage ? (
          <div className={cn('mt-4 rounded-[24px] border px-4 py-3 text-sm leading-6', isDarkMode ? 'border-white/8 bg-white/[0.03] text-gray-300' : 'border-black/5 bg-white text-gray-600')}>
            {vectorActionMessage}
          </div>
        ) : null}

        <div className="restore-list mt-5 rounded-[28px] border border-white/8 bg-white/[0.03] p-5 dark:bg-white/[0.03]">
          <div className="mb-4 flex items-start justify-between gap-4">
            <div>
              <h2 className={cn('text-[18px] font-medium', isDarkMode ? 'text-gray-100' : 'text-gray-900')}>待恢复文档</h2>
              <p className={cn('mt-1 text-sm', isDarkMode ? 'text-gray-400' : 'text-gray-500')}>
                这些文档只从本地向量副本中移除，原文仍保留。
              </p>
            </div>
            <button
              onClick={handleRestoreSelectedDocs}
              disabled={isVectorSyncLoading || !canRestoreVectors}
              className={cn(
                'rounded-2xl px-4 py-3 text-sm font-medium transition-colors disabled:opacity-60',
                isDarkMode ? 'bg-[#2D1B4E]/40 text-[#EADFFF] hover:bg-[#2D1B4E]/55' : 'bg-[#F4EEFF] text-[#6B46C1] hover:bg-[#EBDDFF]',
              )}
            >
              {!canRestoreVectors ? '恢复需联网' : isVectorSyncLoading ? '恢复中...' : '恢复所选'}
            </button>
          </div>

          <div className="space-y-2">
            {evictedVectorDocs.length === 0 ? (
              <div className={cn('rounded-2xl border border-dashed px-4 py-6 text-center text-sm', isDarkMode ? 'border-white/10 text-gray-500' : 'border-black/8 text-gray-400')}>
                当前还没有进入恢复中心的文档。
              </div>
            ) : (
              evictedVectorDocs.map((doc) => {
                const selected = selectedRestoreDocIds.includes(doc.docId);
                return (
                  <button
                    key={doc.docId}
                    onClick={() => toggleDocSelection(doc.docId, setSelectedRestoreDocIds)}
                    className={cn(
                      'w-full rounded-2xl border px-4 py-3 text-left transition-colors cursor-pointer',
                      selected
                        ? (isDarkMode ? 'border-[#D6BCFA]/30 bg-[#2D1B4E]/30' : 'border-[#6B46C1]/20 bg-[#F4EEFF]')
                        : (isDarkMode ? 'border-white/8 bg-white/[0.03] hover:bg-white/[0.05]' : 'border-black/5 bg-white hover:bg-[#F8F5FF]'),
                    )}
                  >
                    <div className="flex min-w-0 items-start justify-between gap-3">
                      <div className="min-w-0 flex-1">
                        <div
                          title={doc.title}
                          className={cn('line-clamp-2 overflow-hidden break-words text-sm font-medium [overflow-wrap:anywhere]', isDarkMode ? 'text-gray-100' : 'text-gray-900')}
                        >
                          {formatReadableVectorDocTitle(doc.title, doc.sourceUrl)}
                        </div>
                        <div className={cn('mt-1 break-all text-xs leading-5', isDarkMode ? 'text-gray-400' : 'text-gray-500')}>
                          {formatCompactDocumentId(doc.docId)}
                        </div>
                        <div className={cn('text-xs leading-5', isDarkMode ? 'text-gray-400' : 'text-gray-500')}>
                          {doc.chunkCount} chunks · 淘汰于 {formatRelativeDateTime(doc.evictedAt)}
                        </div>
                      </div>
                      <div className={cn('mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-md border', selected ? 'border-transparent bg-[#6B46C1] text-white' : (isDarkMode ? 'border-white/15 text-transparent' : 'border-black/10 text-transparent'))}>
                        <Check className="w-3.5 h-3.5" />
                      </div>
                    </div>
                  </button>
                );
              })
            )}
          </div>

          <div className={cn('mt-3 rounded-2xl border px-4 py-3 text-sm leading-6', isDarkMode ? 'border-white/8 bg-white/[0.03] text-gray-400' : 'border-black/5 bg-white text-gray-500')}>
            <span className="inline-flex items-center gap-2">
              <ArchiveRestore className="w-4 h-4" />
              {canRestoreVectors ? '恢复需要联网；成功后对应文档会重新进入本地检索。' : '当前离线，可查看恢复列表，但恢复动作已禁用。'}
            </span>
          </div>
        </div>

        <div className="restore-list mt-5 rounded-[28px] border border-white/8 bg-white/[0.03] p-5 dark:bg-white/[0.03]">
          <div className="mb-4 flex items-start justify-between gap-4">
            <div>
              <h2 className={cn('text-[18px] font-medium', isDarkMode ? 'text-gray-100' : 'text-gray-900')}>活跃向量治理</h2>
              <p className={cn('mt-1 text-sm', isDarkMode ? 'text-gray-400' : 'text-gray-500')}>
                支持按最久未访问清理，也可按 doc_id 勾选后立即淘汰。
              </p>
            </div>
            <button
              onClick={handleEvictLeastRecentlyUsed}
              className={cn(
                'rounded-2xl px-4 py-3 text-sm font-medium transition-colors',
                isDarkMode ? 'bg-white/[0.06] text-gray-100 hover:bg-white/[0.1]' : 'bg-[#FFF8EC] text-[#9A5B00] hover:bg-[#FFF1D6]',
              )}
            >
              <span className="inline-flex items-center gap-2">
                <RotateCcw className="w-4 h-4" />
                按最久未访问清理
              </span>
            </button>
          </div>

          <div className="space-y-2">
            {activeVectorDocs.length === 0 ? (
              <div className={cn('rounded-2xl border border-dashed px-4 py-6 text-center text-sm', isDarkMode ? 'border-white/10 text-gray-500' : 'border-black/8 text-gray-400')}>
                当前没有可治理的活跃向量文档。
              </div>
            ) : (
              activeVectorDocs.map((doc) => {
                const selected = selectedEvictDocIds.includes(doc.docId);
                return (
                  <button
                    key={doc.docId}
                    onClick={() => toggleDocSelection(doc.docId, setSelectedEvictDocIds)}
                    className={cn(
                      'w-full rounded-2xl border px-4 py-3 text-left transition-colors cursor-pointer',
                      selected
                        ? (isDarkMode ? 'border-[#D6BCFA]/30 bg-[#2D1B4E]/30' : 'border-[#6B46C1]/20 bg-[#F4EEFF]')
                        : (isDarkMode ? 'border-white/8 bg-white/[0.03] hover:bg-white/[0.05]' : 'border-black/5 bg-white hover:bg-[#F8F5FF]'),
                    )}
                  >
                    <div className="flex min-w-0 items-start justify-between gap-3">
                      <div className="min-w-0 flex-1">
                        <div
                          title={doc.title}
                          className={cn('line-clamp-2 overflow-hidden break-words text-sm font-medium [overflow-wrap:anywhere]', isDarkMode ? 'text-gray-100' : 'text-gray-900')}
                        >
                          {formatReadableVectorDocTitle(doc.title, doc.sourceUrl)}
                        </div>
                        <div className={cn('mt-1 break-all text-xs leading-5', isDarkMode ? 'text-gray-400' : 'text-gray-500')}>
                          {formatCompactDocumentId(doc.docId)}
                        </div>
                        <div className={cn('text-xs leading-5', isDarkMode ? 'text-gray-400' : 'text-gray-500')}>
                          {doc.chunkCount} chunks · 最近访问 {formatRelativeDateTime(doc.lastAccessedAt)}
                        </div>
                      </div>
                      <div className={cn('mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-md border', selected ? 'border-transparent bg-[#6B46C1] text-white' : (isDarkMode ? 'border-white/15 text-transparent' : 'border-black/10 text-transparent'))}>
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
            className={cn(
              'mt-3 w-full rounded-2xl px-4 py-3 text-sm font-medium transition-colors',
              isDarkMode ? 'bg-white/[0.06] text-gray-100 hover:bg-white/[0.1]' : 'bg-[#FFF3F1] text-[#B74B2A] hover:bg-[#FFE8E2]',
            )}
          >
            <span className="inline-flex items-center gap-2">
              <Trash2 className="w-4 h-4" />
              立即淘汰所选
            </span>
          </button>
        </div>
      </div>
    </div>
  );
}
