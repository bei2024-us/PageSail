import { SectionSubNav, RESOURCE_TABS } from '../components/SectionSubNav';
import { FontPackManagerCard } from '../components/FontPackManagerCard';
import { useShallow } from 'zustand/react/shallow';
import { useCallback, useEffect, useState } from 'react';
import { motion } from 'motion/react';
import { ArrowLeft, ArchiveRestore, ChevronRight, Cpu, DownloadCloud, HardDrive, RefreshCw, Trash2 } from 'lucide-react';
import type { AppView } from '../lib/navigation';
import { cn } from '../lib/utils';
import { formatReadableDocumentTitle } from '../lib/documentTitle';
import { findCachedDocumentById } from '../offline/documentRepository';
import {
  readHiddenDocumentRecords,
  restoreDocumentLocally,
  type HiddenDocumentRecord,
} from '../offline/hiddenDocuments';
import {
  ensureLocalVectorStoreHydrated,
  getLocalVectorChunkCount,
} from '../offline/vectorStore';
import { syncAllVectorDeltaPages } from '../offline/vectorSyncRunner';
import { restoreVectorDocs } from '../offline/vectorRestoreCenter';
import {
  clearLocalEmbeddingModelCache,
  readLocalEmbeddingModelState,
  type LocalEmbeddingModelState,
  type LocalEmbeddingModelStatus,
  type LocalEmbeddingRuntimeMode,
} from '../offline/localEmbeddingModelManager';
import {
  deleteLocalEmbeddingRuntimeCache,
  type LocalEmbeddingLoadProgress,
} from '../offline/localEmbeddingRuntime';
import {
  clearLocalEmbeddingTaskSnapshot,
  readLocalEmbeddingTaskSnapshot,
  refreshLocalEmbeddingBackfillTaskStatus,
  startLocalEmbeddingBackfill,
  startLocalEmbeddingModelDownload,
  subscribeLocalEmbeddingTasks,
  type LocalEmbeddingTaskSnapshot,
} from '../offline/localEmbeddingTasks';
import { useAppStore } from '../store/useAppStore';

const formatBytes = (bytes: number): string => {
  if (bytes <= 0) {
    return '0 B';
  }
  const units = ['B', 'KB', 'MB', 'GB'];
  let value = bytes;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }
  return `${value >= 100 || unitIndex === 0 ? value.toFixed(0) : value.toFixed(1)} ${units[unitIndex]}`;
};

const formatDateTime = (value: string | null | undefined): string => {
  if (!value) {
    return '暂无记录';
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return '暂无记录';
  }
  return date.toLocaleString('zh-CN', { hour12: false });
};

const formatEmbeddingModelStatus = (status: LocalEmbeddingModelStatus): string => {
  const labels: Record<LocalEmbeddingModelStatus, string> = {
    not_downloaded: '未下载',
    downloading: '下载中',
    ready: '已就绪',
    error: '加载失败',
    stale: '需更新',
  };
  return labels[status];
};

const formatEmbeddingRuntimeMode = (mode: LocalEmbeddingRuntimeMode): string =>
  mode === 'hybrid_available' ? '语义与关键词可用' : '仅关键词搜索';

const formatDownloadProgress = (progress: LocalEmbeddingLoadProgress): string => {
  const rawFile = progress.file || progress.name || '';
  const fileName = rawFile.split('/').filter(Boolean).pop() || rawFile;
  const percent =
    typeof progress.progress === 'number'
      ? Math.max(0, Math.min(100, Math.round(progress.progress)))
      : progress.total && progress.loaded
        ? Math.max(0, Math.min(100, Math.round((progress.loaded / progress.total) * 100)))
        : null;
  const target = fileName ? `：${fileName}` : '';
  return percent === null
    ? `正在下载离线搜索包${target}…`
    : `正在下载离线搜索包${target}（${percent}%）…`;
};

const formatBackfillProgressSummary = (task: LocalEmbeddingTaskSnapshot['backfill']): string =>
  `已就绪 ${task.readyChunks}/${task.totalChunks} 段，待补充 ${task.rebuildChunks} 段`;

const formatEmbeddingTaskMessage = (snapshot: LocalEmbeddingTaskSnapshot): string | null => {
  const { download, backfill } = snapshot;
  if (download.status === 'running') {
    return download.progress
      ? formatDownloadProgress(download.progress)
      : '正在下载离线语义搜索包（首次体积较大，建议在 Wi-Fi 下进行）…';
  }
  if (backfill.status === 'running') {
    return `正在后台补充离线索引：${formatBackfillProgressSummary(backfill)}，本次已更新 ${backfill.rebuiltThisRun} 段。`;
  }
  if (backfill.status === 'interrupted') {
    return `上次索引更新中断：${formatBackfillProgressSummary(backfill)}；点击「补充索引」会从剩余部分继续。`;
  }
  if (backfill.status === 'error' && backfill.errorMessage) {
    return backfill.errorMessage;
  }
  if (download.status === 'error' && download.errorMessage) {
    return download.errorMessage;
  }
  if (backfill.status === 'completed' && backfill.totalChunks > 0) {
    return backfill.rebuildChunks === 0
      ? `离线索引已全部就绪：${backfill.readyChunks}/${backfill.totalChunks} 段${
          backfill.rebuiltThisRun > 0 ? `，本次更新 ${backfill.rebuiltThisRun} 段` : ''
        }。`
      : `离线索引部分就绪：${formatBackfillProgressSummary(backfill)}；可继续补充剩余部分。`;
  }
  if (backfill.status === 'idle' && backfill.totalChunks > 0 && backfill.rebuildChunks > 0) {
    return `尚有未建立的离线索引：${formatBackfillProgressSummary(backfill)}；点击「补充索引」仅处理新增部分。`;
  }
  if (download.status === 'completed' && download.cacheBytes > 0) {
    return `离线语义搜索包已就绪，占用 ${formatBytes(download.cacheBytes)}；可按需补充离线索引。`;
  }
  return null;
};

export default function ResourceManagement({
  onBack,
  onNavigate = onBack,
}: {
  onNavigate?: (view: AppView) => void;
  onBack: () => void;
}) {
  const { documents, fetchDocuments } = useAppStore(useShallow((state) => ({
    documents: state.documents,
    fetchDocuments: state.fetchDocuments,
  })));

  const [vectorChunkCount, setVectorChunkCount] = useState(0);
  const [embeddingModelState, setEmbeddingModelState] = useState<LocalEmbeddingModelState>(() =>
    readLocalEmbeddingModelState(),
  );
  const [embeddingTaskSnapshot, setEmbeddingTaskSnapshot] = useState<LocalEmbeddingTaskSnapshot>(() =>
    readLocalEmbeddingTaskSnapshot(),
  );
  const [hiddenDocumentRecords, setHiddenDocumentRecords] = useState<HiddenDocumentRecord[]>([]);
  const [hiddenActionMessage, setHiddenActionMessage] = useState<string | null>(null);
  const [embeddingModelActionMessage, setEmbeddingModelActionMessage] = useState<string | null>(null);
  const [restoringHiddenDocId, setRestoringHiddenDocId] = useState<string | null>(null);
  const isEmbeddingBackfillLoading = embeddingTaskSnapshot.backfill.status === 'running';
  const embeddingModelDownloading =
    embeddingModelState.status === 'downloading' || embeddingTaskSnapshot.download.status === 'running';
  const embeddingBackfillPendingCount = embeddingTaskSnapshot.backfill.rebuildChunks;
  const canBackfillEmbeddingModel =
    embeddingModelState.runtimeMode === 'hybrid_available' &&
    vectorChunkCount > 0 &&
    embeddingBackfillPendingCount > 0 &&
    !embeddingModelDownloading &&
    !isEmbeddingBackfillLoading;
  const embeddingTaskMessage = formatEmbeddingTaskMessage(embeddingTaskSnapshot);
  const displayedEmbeddingActionMessage = embeddingModelActionMessage || embeddingTaskMessage;

  const refreshOverview = useCallback(async () => {
    await ensureLocalVectorStoreHydrated();
    setVectorChunkCount(getLocalVectorChunkCount());
    setEmbeddingModelState(readLocalEmbeddingModelState());
    setEmbeddingTaskSnapshot(refreshLocalEmbeddingBackfillTaskStatus());
    setHiddenDocumentRecords(readHiddenDocumentRecords());
  }, []);

  useEffect(() => {
    void refreshOverview();
  }, [refreshOverview]);

  useEffect(
    () =>
      subscribeLocalEmbeddingTasks((snapshot) => {
        setEmbeddingTaskSnapshot(snapshot);
        setEmbeddingModelState(readLocalEmbeddingModelState());
      }),
    [],
  );

  const handleBack = useCallback(() => {
    onBack();
  }, [onBack]);

  const resolveHiddenDocumentTitle = (docId: string): string => {
    const matched = documents.find((item) => item.id === docId) || findCachedDocumentById(docId);
    return matched
      ? formatReadableDocumentTitle(matched.title, matched.source_url)
      : `文档 ${docId.slice(0, 8)}`;
  };

  const handleRestoreHiddenDocument = async (record: HiddenDocumentRecord) => {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      setHiddenActionMessage('当前离线，恢复文章需要联网同步本机内容。');
      return;
    }

    const title = resolveHiddenDocumentTitle(record.docId);
    setRestoringHiddenDocId(record.docId);
    setHiddenActionMessage(null);
    try {
      const result = await syncAllVectorDeltaPages({ docIds: [record.docId], excludedDocIds: [] });
      const upsertedCount = result.syncedCount;
      restoreVectorDocs([record.docId]);
      restoreDocumentLocally(record.docId);
      await fetchDocuments({ silent: true });
      await refreshOverview();
      setHiddenActionMessage(
        upsertedCount > 0
          ? `已恢复《${title}》，并同步 ${upsertedCount} 段离线索引。音频将在联网播放时按需下载。`
          : `已恢复《${title}》到书架；离线索引暂未生成，稍后可再次同步。`,
      );
    } catch {
      setHiddenActionMessage(`《${title}》暂时未能恢复，请检查网络后重试。`);
    } finally {
      setRestoringHiddenDocId(null);
    }
  };

  const handleDownloadEmbeddingModel = () => {
    if (embeddingModelDownloading) {
      return;
    }
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      setEmbeddingModelActionMessage('当前离线，下载离线搜索包需要联网。');
      return;
    }
    setEmbeddingModelActionMessage(null);
    void startLocalEmbeddingModelDownload();
  };

  const handleBackfillEmbeddingModel = () => {
    if (isEmbeddingBackfillLoading) {
      return;
    }
    if (embeddingModelState.runtimeMode !== 'hybrid_available') {
      setEmbeddingModelActionMessage('请先下载离线语义搜索包。');
      return;
    }
    if (vectorChunkCount === 0) {
      setEmbeddingModelActionMessage('当前没有需要更新的离线索引。');
      return;
    }
    if (embeddingBackfillPendingCount === 0) {
      setEmbeddingTaskSnapshot(refreshLocalEmbeddingBackfillTaskStatus());
      setEmbeddingModelActionMessage('离线索引已全部就绪，无需更新。');
      return;
    }
    setEmbeddingModelActionMessage(null);
    void startLocalEmbeddingBackfill({ batchSize: 1 });
  };

  const handleClearEmbeddingModelCache = async () => {
    setEmbeddingModelActionMessage('正在删除离线语义搜索包…');
    const deleted = await deleteLocalEmbeddingRuntimeCache().catch(() => false);
    const nextState = clearLocalEmbeddingModelCache();
    setEmbeddingModelState(nextState);
    setEmbeddingTaskSnapshot(clearLocalEmbeddingTaskSnapshot());
    try {
      await refreshOverview();
    } catch {
      // 刷新概览失败不影响模型状态清理。
    }
    setEmbeddingModelActionMessage(
      deleted
        ? '已删除离线语义搜索包，当前仅使用关键词搜索；重启应用可立即释放内存。'
        : '已清理离线搜索包状态，当前仅使用关键词搜索；若空间未释放，请重启应用后再试。',
    );
  };

  return (
    <motion.div
      initial={{ opacity: 0.85 }}
      animate={{ opacity: 1 }}
      transition={{ duration: 0.12 }}
      className="min-h-screen bg-[var(--ps-bg)] font-sans text-[color:var(--ps-ink)]"
    >
      <SectionSubNav
        eyebrow="Resources"
        title="本机与存储"
        description="管理本机离线缓存、离线搜索能力与已移除的文章。"
        tabs={RESOURCE_TABS}
        activeView="resources"
        onNavigate={onNavigate}
        actions={
          <button type="button" aria-label="返回" onClick={handleBack} className="ps-btn-ghost px-3 py-2 text-sm md:hidden">
            <ArrowLeft size={16} />返回
          </button>
        }
      />

      <div className="mx-auto flex max-w-[1080px] flex-col gap-5 px-4 pb-16 pt-5 sm:px-6 lg:px-10">
        <section className="grid grid-cols-1 sm:grid-cols-3 gap-4" aria-label="资源关键指标">
          <div className="ps-card p-5 space-y-2">
            <div className="flex items-center gap-2 text-[13px] text-[color:var(--ps-ink-muted)]">
              <HardDrive className="w-4 h-4 text-[color:var(--ps-accent)]" />
              本机缓存文档
            </div>
            <p className="text-[28px] font-semibold tabular-nums text-[color:var(--ps-ink)]">
              {documents.length}
            </p>
            <p className="text-[12.5px] text-[color:var(--ps-ink-muted)]">
              离线阅读可用
            </p>
          </div>
          <div className="ps-card p-5 space-y-2">
            <div className="flex items-center gap-2 text-[13px] text-[color:var(--ps-ink-muted)]">
              <Cpu className="w-4 h-4 text-[color:var(--ps-success)]" />
              离线搜索索引
            </div>
            <p className="text-[28px] font-semibold tabular-nums text-[color:var(--ps-ink)]">
              {vectorChunkCount} 段
            </p>
            <p className="text-[12.5px] text-[color:var(--ps-ink-muted)] tabular-nums">
              {formatBytes(embeddingModelState.cacheBytes)} 离线包占用
            </p>
          </div>
          <div className="ps-card p-5 space-y-2">
            <div className="flex items-center gap-2 text-[13px] text-[color:var(--ps-ink-muted)]">
              <ArchiveRestore className="w-4 h-4 text-[color:var(--ps-warm)]" />
              已移除可恢复
            </div>
            <p className="text-[28px] font-semibold tabular-nums text-[color:var(--ps-ink)]">
              {hiddenDocumentRecords.length}
            </p>
            <p className="text-[12.5px] text-[color:var(--ps-ink-muted)]">
              可随时同步回本机
            </p>
          </div>
        </section>

        <section className="ps-card min-w-0 p-4 sm:p-6">
          <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
            <div className="flex items-start gap-4">
              <div className="grid size-10 shrink-0 place-items-center rounded-[var(--ps-radius-control)] bg-[var(--ps-accent-soft)] text-[color:var(--ps-accent)]">
                <Cpu className="h-5 w-5" />
              </div>
              <div>
                <div className="ps-tag bg-[var(--ps-accent-soft)] text-[color:var(--ps-accent)]">
                  离线搜索
                </div>
                <h2 className="mt-1 font-display text-lg font-semibold">
                  离线语义搜索包
                </h2>
                <p className="mt-1 text-sm leading-6 text-[color:var(--ps-ink-secondary)] [overflow-wrap:anywhere]">
                  下载并补充索引后，断网也能找到意思相近的段落。
                </p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2 md:justify-end">
              <button
                type="button"
                onClick={handleDownloadEmbeddingModel}
                disabled={embeddingModelDownloading || isEmbeddingBackfillLoading}
                className="ps-btn-primary shrink-0 px-4 py-2.5 text-sm disabled:cursor-not-allowed disabled:opacity-60"
              >
                <DownloadCloud className="h-4 w-4" />
                {embeddingModelDownloading
                  ? '下载中…'
                  : embeddingModelState.status === 'ready'
                    ? '重新下载'
                    : '下载离线包'}
              </button>
              <button
                type="button"
                onClick={handleBackfillEmbeddingModel}
                disabled={!canBackfillEmbeddingModel}
                className="ps-btn-secondary shrink-0 px-4 py-2.5 text-sm disabled:cursor-not-allowed disabled:opacity-60"
              >
                <RefreshCw className={cn('h-4 w-4', isEmbeddingBackfillLoading && 'animate-spin')} />
                {isEmbeddingBackfillLoading
                  ? '更新中…'
                  : embeddingBackfillPendingCount > 0
                    ? '补充索引'
                    : '已全部就绪'}
              </button>
              <button
                type="button"
                onClick={() => void handleClearEmbeddingModelCache()}
                disabled={embeddingModelDownloading || isEmbeddingBackfillLoading}
                className="ps-btn-ghost shrink-0 px-4 py-2.5 text-sm disabled:cursor-not-allowed disabled:opacity-60"
              >
                <Trash2 className="text-[color:var(--ps-danger)] h-4 w-4" />
                删除离线包
              </button>
            </div>
          </div>

          <div className="mt-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {[
              ['状态', formatEmbeddingModelStatus(embeddingModelState.status)],
              ['搜索模式', formatEmbeddingRuntimeMode(embeddingModelState.runtimeMode)],
              ['空间占用', `${formatBytes(embeddingModelState.cacheBytes)} / ${formatBytes(embeddingModelState.cacheLimitBytes)}`],
              [
                '索引进度',
                embeddingTaskSnapshot.backfill.totalChunks > 0
                  ? `${embeddingTaskSnapshot.backfill.readyChunks}/${embeddingTaskSnapshot.backfill.totalChunks} 段已就绪`
                  : `${vectorChunkCount} 段`,
              ],
            ].map(([label, value]) => (
              <div
                key={label}
                className="ps-card-subtle px-4 py-3"
              >
                <p className="text-[11px] font-medium uppercase tracking-[0.16em] text-[color:var(--ps-ink-muted)]">
                  {label}
                </p>
                <p className="font-mono-data tabular-nums mt-2 break-words text-sm font-semibold">
                  {value}
                </p>
              </div>
            ))}
          </div>

          <div className="mt-4 ps-card-subtle px-4 py-3 text-sm leading-6 text-[color:var(--ps-ink-secondary)] [overflow-wrap:anywhere]">
            版本 {embeddingModelState.profile.embeddingVersion} · 待补充 {embeddingBackfillPendingCount} 段
            {embeddingModelState.errorMessage ? (
              <p className="mt-2 break-words text-[color:var(--ps-danger)]">
                {embeddingModelState.errorMessage}
              </p>
            ) : null}
            {displayedEmbeddingActionMessage ? (
              <p className="mt-2 break-words text-[color:var(--ps-ink-secondary)]">
                {displayedEmbeddingActionMessage}
              </p>
            ) : null}
          </div>
        </section>

        <FontPackManagerCard compact />

        <section className="grid gap-4 md:grid-cols-2">
          <button
            onClick={() => onNavigate('audio-resources')}
            className="ps-card min-w-0 p-4 sm:p-6 text-left transition-colors hover:shadow-sm"
          >
            <div className="flex items-start justify-between gap-4">
              <div>
                <div className="text-[11px] font-medium uppercase tracking-[0.16em] text-[color:var(--ps-ink-muted)]">
                  Audio Control
                </div>
                <h2 className="mt-1 font-display text-lg font-semibold">
                  音频资源管理
                </h2>
                <p className="mt-1 text-sm leading-6 text-[color:var(--ps-ink-secondary)] [overflow-wrap:anywhere]">
                  进入独立页面，管理已下载音频、删除单条缓存或清空全部缓存。
                </p>
              </div>
              <ChevronRight className="mt-1 h-5 w-5 flex-shrink-0 text-[color:var(--ps-ink-muted)]" />
            </div>
          </button>

          <button
            onClick={() => onNavigate('restore')}
            className="ps-card min-w-0 p-4 sm:p-6 text-left transition-colors hover:shadow-sm"
          >
            <div className="flex items-start justify-between gap-4">
              <div>
                <div className="text-[11px] font-medium uppercase tracking-[0.16em] text-[color:var(--ps-ink-muted)]">
                  Offline Index
                </div>
                <h2 className="mt-1 font-display text-lg font-semibold">
                  离线索引管理
                </h2>
                <p className="mt-1 text-sm leading-6 text-[color:var(--ps-ink-secondary)] [overflow-wrap:anywhere]">
                  同步、清理或恢复文章的本机离线搜索索引。
                </p>
              </div>
              <ChevronRight className="mt-1 h-5 w-5 flex-shrink-0 text-[color:var(--ps-ink-muted)]" />
            </div>
          </button>
        </section>

        <section className="ps-card min-w-0 p-4 sm:p-6">
          <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
            <div>
              <div className="text-[11px] font-medium uppercase tracking-[0.16em] text-[color:var(--ps-ink-muted)]">
                Local Shelf
              </div>
              <h2 className="mt-1 font-display text-lg font-semibold">
                本机已移除文章
              </h2>
              <p className="mt-1 text-sm leading-6 text-[color:var(--ps-ink-secondary)] [overflow-wrap:anywhere]">
                这些文章只在当前设备隐藏，云端原文与播客仍会保留。恢复需要联网同步本机内容；音频在播放时按需重新下载。
              </p>
            </div>
            <div className="grid size-10 shrink-0 place-items-center rounded-[var(--ps-radius-control)] bg-[var(--ps-accent-soft)] text-[color:var(--ps-accent)]">
              <ArchiveRestore className="h-5 w-5" />
            </div>
          </div>

          {hiddenActionMessage ? (
            <div className="mt-4 ps-card-subtle px-4 py-3 text-sm leading-6 text-[color:var(--ps-ink-secondary)] [overflow-wrap:anywhere]">
              {hiddenActionMessage}
            </div>
          ) : null}

          <div className="mt-4 space-y-3">
            {hiddenDocumentRecords.length === 0 ? (
              <div className="ps-card-subtle border border-dashed border-[var(--ps-border-strong)] px-4 py-4 text-sm leading-6 text-[color:var(--ps-ink-muted)]">
                当前没有从本机移除的文章。
              </div>
            ) : (
              hiddenDocumentRecords.map((record) => {
                const isRestoring = restoringHiddenDocId === record.docId;
                return (
                  <div
                    key={record.docId}
                    className="flex flex-col gap-3 ps-card-subtle p-4 md:flex-row md:items-center md:justify-between"
                  >
                    <div className="min-w-0">
                      <div className="truncate text-base font-medium">
                        {resolveHiddenDocumentTitle(record.docId)}
                      </div>
                      <div className="mt-1 text-sm leading-6 text-[color:var(--ps-ink-secondary)] [overflow-wrap:anywhere]">
                        移除于 {formatDateTime(record.hiddenAt)} · {record.docId}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleRestoreHiddenDocument(record)}
                      disabled={isRestoring}
                      className="ps-btn-secondary shrink-0 px-4 py-2.5 text-sm disabled:cursor-not-allowed disabled:opacity-60"
                    >
                      <ArchiveRestore className="h-4 w-4" />
                      {isRestoring ? '恢复中…' : '恢复到本机'}
                    </button>
                  </div>
                );
              })
            )}
          </div>
        </section>
      </div>
    </motion.div>
  );
}
