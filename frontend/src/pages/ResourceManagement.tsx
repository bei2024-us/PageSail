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
  mode === 'hybrid_available' ? 'hybrid 可用' : 'BM25-only';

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
    ? `阶段 1/1：正在获取模型文件${target}…`
    : `阶段 1/1：正在获取模型文件${target}（${percent}%）…`;
};

const formatBackfillProgressSummary = (task: LocalEmbeddingTaskSnapshot['backfill']): string =>
  `已就绪 ${task.readyChunks}/${task.totalChunks}，待回填 ${task.rebuildChunks}`;

const formatEmbeddingTaskMessage = (snapshot: LocalEmbeddingTaskSnapshot): string | null => {
  const { download, backfill } = snapshot;
  if (download.status === 'running') {
    return download.progress
      ? formatDownloadProgress(download.progress)
      : '阶段 1/1：正在下载端侧语义模型（首次约数百 MB，请保持联网与电量）…';
  }
  if (backfill.status === 'running') {
    return `后台回填本地语义向量中：${formatBackfillProgressSummary(backfill)}，本轮已回填 ${backfill.rebuiltThisRun} 个。`;
  }
  if (backfill.status === 'interrupted') {
    return `上次回填被进程中断：${formatBackfillProgressSummary(backfill)}；再次点击“回填向量”会从剩余块继续。`;
  }
  if (backfill.status === 'error' && backfill.errorMessage) {
    return backfill.errorMessage;
  }
  if (download.status === 'error' && download.errorMessage) {
    return download.errorMessage;
  }
  if (backfill.status === 'completed' && backfill.totalChunks > 0) {
    return backfill.rebuildChunks === 0
      ? `本地语义向量全部就绪：${backfill.readyChunks}/${backfill.totalChunks}${
          backfill.rebuiltThisRun > 0 ? `，本轮回填 ${backfill.rebuiltThisRun} 个` : '，无需新增回填'
        }。`
      : `本地语义向量部分就绪：${formatBackfillProgressSummary(backfill)}；可继续回填剩余块。`;
  }
  if (backfill.status === 'idle' && backfill.totalChunks > 0 && backfill.rebuildChunks > 0) {
    return `本地语义向量待回填：${formatBackfillProgressSummary(backfill)}；点击“回填向量”会只处理待回填块。`;
  }
  if (download.status === 'completed' && download.cacheBytes > 0) {
    return `端侧语义模型已就绪，真实占用 ${formatBytes(download.cacheBytes)}；可按需回填本地向量。`;
  }
  return null;
};

export default function ResourceManagement({
  onNavigate,
  onBack,
}: {
  onNavigate: (view: AppView) => void;
  onBack: () => void;
}) {
  const { theme, documents, fetchDocuments } = useAppStore(useShallow((state) => ({
    theme: state.theme,
    documents: state.documents,
    fetchDocuments: state.fetchDocuments,
  })));
  const isDarkMode = theme === 'dark';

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
      setHiddenActionMessage('当前离线，恢复到本机需要联网同步该文章向量。');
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
          ? `已恢复《${title}》到本机列表，并同步 ${upsertedCount} 个本地向量块。音频将在联网播放时按需重新下载。`
          : `已恢复《${title}》到本机列表；服务端暂未返回该文章向量，后续重新向量化后可再同步。`,
      );
    } catch {
      setHiddenActionMessage(`《${title}》恢复失败，请检查网络或服务端向量状态后重试。`);
    } finally {
      setRestoringHiddenDocId(null);
    }
  };

  const handleDownloadEmbeddingModel = () => {
    if (embeddingModelDownloading) {
      return;
    }
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      setEmbeddingModelActionMessage('当前离线，下载端侧语义模型需要联网。');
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
      setEmbeddingModelActionMessage('端侧语义模型尚未就绪，请先下载模型。');
      return;
    }
    if (vectorChunkCount === 0) {
      setEmbeddingModelActionMessage('当前没有可回填的本地向量块。');
      return;
    }
    if (embeddingBackfillPendingCount === 0) {
      setEmbeddingTaskSnapshot(refreshLocalEmbeddingBackfillTaskStatus());
      setEmbeddingModelActionMessage('本地语义向量已全部就绪，无需新增回填。');
      return;
    }
    setEmbeddingModelActionMessage(null);
    void startLocalEmbeddingBackfill({ batchSize: 1 });
  };

  const handleClearEmbeddingModelCache = async () => {
    setEmbeddingModelActionMessage('正在删除端侧语义模型缓存…');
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
        ? '已删除端侧语义模型与 WASM 缓存，当前回退到 BM25-only；重启 App 可立即释放当前进程内存。'
        : '已清理端侧语义模型状态并回退到 BM25-only；如缓存仍占用空间，请重启 App 后再试。',
    );
  };

  return (
    <motion.div
      initial={{ opacity: 0.85 }}
      animate={{ opacity: 1 }}
      transition={{ duration: 0.12 }}
      className={cn(
        'min-h-screen font-sans transition-colors duration-700',
        isDarkMode ? 'bg-[#151518] text-[#E0E0E0]' : 'bg-[#F9F8F6] text-[#2C2C2C]',
      )}
    >
      <header
        className={cn(
          'section-header sticky top-0 z-20 flex items-center justify-between border-b p-6 backdrop-blur-2xl',
          isDarkMode ? 'border-white/5 bg-[#151518]/78' : 'border-black/5 bg-[#F9F8F6]/82',
        )}
        >
          <button
            onClick={handleBack}
            className={cn('rounded-full p-2 -ml-2 transition-colors', isDarkMode ? 'hover:bg-white/10' : 'hover:bg-black/5')}
          >
          <ArrowLeft className={cn('h-6 w-6', isDarkMode ? 'text-gray-300' : 'text-gray-600')} />
        </button>
        <div className="text-center">
          <div className={cn('text-[11px] font-medium tracking-[0.3em] uppercase', isDarkMode ? 'text-gray-400' : 'text-gray-500')}>
            Resource Center
          </div>
          <h1 className={cn('mt-2 text-lg font-semibold', isDarkMode ? 'text-gray-100' : 'text-gray-900')}>资源管理</h1>
        </div>
        <div className="w-10" />
      </header>

      <main className="resource-grid mx-auto flex max-w-4xl flex-col gap-6 px-5 pb-16 pt-6">
        <section
          className={cn(
            'rounded-[28px] border px-5 py-5 backdrop-blur-xl',
            isDarkMode ? 'border-white/8 bg-white/[0.03]' : 'border-black/5 bg-white/85',
          )}
        >
          <div className="flex items-start gap-4">
            <div
              className={cn(
                'flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl',
                isDarkMode ? 'bg-[#2D1B4E]/38 text-[#D6BCFA]' : 'bg-[#F4F0FF] text-[#6B46C1]',
              )}
            >
              <HardDrive className="h-5 w-5" />
            </div>
            <div>
              <h2 className={cn('text-base font-semibold', isDarkMode ? 'text-gray-100' : 'text-gray-900')}>
                本地资源总览
              </h2>
              <p className={cn('mt-1 text-sm leading-6', isDarkMode ? 'text-gray-400' : 'text-gray-600')}>
                集中管理当前设备的音频、向量、文章恢复与端侧语义模型状态。具体治理动作分别收口到独立页面。
              </p>
            </div>
          </div>
        </section>

        <section
          className={cn(
            'rounded-[28px] border p-5 backdrop-blur-xl',
            isDarkMode ? 'border-white/8 bg-[#1C1C1E]/82' : 'border-black/5 bg-white/88',
          )}
        >
          <div className="flex flex-col gap-4 md:flex-row md:items-start md:justify-between">
            <div className="flex items-start gap-4">
              <div
                className={cn(
                  'flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl',
                  isDarkMode ? 'bg-white/6 text-[#D6BCFA]' : 'bg-[#F4F0FF] text-[#6B46C1]',
                )}
              >
                <Cpu className="h-5 w-5" />
              </div>
              <div>
                <div className={cn('text-[11px] uppercase tracking-[0.28em]', isDarkMode ? 'text-gray-500' : 'text-gray-400')}>
                  Embedding Model
                </div>
                <h2 className={cn('mt-2 text-xl font-semibold', isDarkMode ? 'text-gray-100' : 'text-gray-900')}>
                  端侧语义模型
                </h2>
                <p className={cn('mt-1 text-sm leading-6', isDarkMode ? 'text-gray-400' : 'text-gray-600')}>
                  本地 embedding 模型缓存、运行模式与语义向量回填状态集中展示在此处。
                </p>
              </div>
            </div>
            <div className="flex flex-shrink-0 flex-wrap items-center gap-2 md:justify-end">
              <button
                type="button"
                onClick={handleDownloadEmbeddingModel}
                disabled={embeddingModelDownloading || isEmbeddingBackfillLoading}
                className={cn(
                  'inline-flex items-center justify-center gap-2 rounded-2xl px-4 py-2.5 text-sm font-medium text-white transition-colors',
                  (embeddingModelDownloading || isEmbeddingBackfillLoading) ? 'cursor-not-allowed opacity-60' : '',
                  'bg-[#6B46C1] hover:bg-[#5B3AAE]',
                )}
              >
                <DownloadCloud className="h-4 w-4" />
                {embeddingModelDownloading
                  ? '下载中…'
                  : embeddingModelState.status === 'ready'
                    ? '重新下载'
                    : '下载模型'}
              </button>
              <button
                type="button"
                onClick={handleBackfillEmbeddingModel}
                disabled={!canBackfillEmbeddingModel}
                className={cn(
                  'inline-flex items-center justify-center gap-2 rounded-2xl px-4 py-2.5 text-sm font-medium transition-colors',
                  isDarkMode ? 'bg-white/6 text-gray-200 hover:bg-white/10' : 'bg-[#F4F0FF] text-[#6B46C1] hover:bg-[#EBDDFF]',
                  !canBackfillEmbeddingModel && 'cursor-not-allowed opacity-60',
                )}
              >
                <RefreshCw className={cn('h-4 w-4', isEmbeddingBackfillLoading && 'animate-spin')} />
                {isEmbeddingBackfillLoading
                  ? '回填中…'
                  : embeddingBackfillPendingCount > 0
                    ? '继续回填'
                    : '已全部就绪'}
              </button>
              <button
                type="button"
                onClick={() => void handleClearEmbeddingModelCache()}
                disabled={embeddingModelDownloading || isEmbeddingBackfillLoading}
                className={cn(
                  'inline-flex items-center justify-center gap-2 rounded-2xl px-4 py-2.5 text-sm font-medium transition-colors',
                  isDarkMode ? 'bg-white/6 text-gray-200 hover:bg-white/10' : 'bg-[#F4F0FF] text-[#6B46C1] hover:bg-[#EBDDFF]',
                  (embeddingModelDownloading || isEmbeddingBackfillLoading) && 'cursor-not-allowed opacity-60',
                )}
              >
                <Trash2 className="h-4 w-4" />
                删除模型
              </button>
            </div>
          </div>

          <div className="mt-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {[
              ['模型状态', formatEmbeddingModelStatus(embeddingModelState.status)],
              ['运行模式', formatEmbeddingRuntimeMode(embeddingModelState.runtimeMode)],
              ['缓存占用', `${formatBytes(embeddingModelState.cacheBytes)} / ${formatBytes(embeddingModelState.cacheLimitBytes)}`],
              [
                '语义向量',
                embeddingTaskSnapshot.backfill.totalChunks > 0
                  ? `${embeddingTaskSnapshot.backfill.readyChunks}/${embeddingTaskSnapshot.backfill.totalChunks} 已就绪`
                  : `${vectorChunkCount} 个本地块`,
              ],
            ].map(([label, value]) => (
              <div
                key={label}
                className={cn(
                  'rounded-2xl border px-4 py-3',
                  isDarkMode ? 'border-white/6 bg-white/[0.02]' : 'border-black/5 bg-[#FAFAFA]',
                )}
              >
                <p className={cn('text-[11px] uppercase tracking-[0.2em]', isDarkMode ? 'text-gray-500' : 'text-gray-400')}>
                  {label}
                </p>
                <p className={cn('mt-2 break-words text-sm font-semibold', isDarkMode ? 'text-gray-100' : 'text-gray-800')}>
                  {value}
                </p>
              </div>
            ))}
          </div>

          <div className={cn('mt-4 rounded-2xl border px-4 py-3 text-sm leading-6', isDarkMode ? 'border-white/6 bg-white/[0.02] text-gray-400' : 'border-black/5 bg-[#FAFAFA] text-gray-600')}>
            模型版本 {embeddingModelState.profile.embeddingVersion} · 待回填 {embeddingBackfillPendingCount} 个
            {embeddingModelState.errorMessage ? (
              <p className={cn('mt-2 break-words', isDarkMode ? 'text-[#FCA5A5]' : 'text-[#B42318]')}>
                {embeddingModelState.errorMessage}
              </p>
            ) : null}
            {displayedEmbeddingActionMessage ? (
              <p className={cn('mt-2 break-words', isDarkMode ? 'text-gray-300' : 'text-gray-600')}>
                {displayedEmbeddingActionMessage}
              </p>
            ) : null}
          </div>
        </section>

        <section className="grid gap-4 md:grid-cols-2">
          <button
            onClick={() => onNavigate('audio-resources')}
            className={cn(
              'rounded-[28px] border p-5 text-left backdrop-blur-xl transition-colors',
              isDarkMode ? 'border-white/8 bg-[#1C1C1E]/82 hover:bg-[#232326]' : 'border-black/5 bg-white/88 hover:bg-[#FAF6FF]',
            )}
          >
            <div className="flex items-start justify-between gap-4">
              <div>
                <div className={cn('text-[11px] uppercase tracking-[0.28em]', isDarkMode ? 'text-gray-500' : 'text-gray-400')}>
                  Audio Control
                </div>
                <h2 className={cn('mt-2 text-xl font-semibold', isDarkMode ? 'text-gray-100' : 'text-gray-900')}>
                  音频资源管理
                </h2>
                <p className={cn('mt-1 text-sm leading-6', isDarkMode ? 'text-gray-400' : 'text-gray-600')}>
                  进入独立页面，管理已下载音频、删除单条缓存或清空全部缓存。
                </p>
              </div>
              <ChevronRight className={cn('mt-1 h-5 w-5 flex-shrink-0', isDarkMode ? 'text-gray-400' : 'text-gray-500')} />
            </div>
          </button>

          <button
            onClick={() => onNavigate('restore')}
            className={cn(
              'rounded-[28px] border p-5 text-left backdrop-blur-xl transition-colors',
              isDarkMode ? 'border-white/8 bg-[#1C1C1E]/82 hover:bg-[#232326]' : 'border-black/5 bg-white/88 hover:bg-[#FAF6FF]',
            )}
          >
            <div className="flex items-start justify-between gap-4">
              <div>
                <div className={cn('text-[11px] uppercase tracking-[0.28em]', isDarkMode ? 'text-gray-500' : 'text-gray-400')}>
                  Vector Control
                </div>
                <h2 className={cn('mt-2 text-xl font-semibold', isDarkMode ? 'text-gray-100' : 'text-gray-900')}>
                  向量缓存治理
                </h2>
                <p className={cn('mt-1 text-sm leading-6', isDarkMode ? 'text-gray-400' : 'text-gray-600')}>
                  进入独立页面，处理向量同步、清理、恢复与细粒度治理。
                </p>
              </div>
              <ChevronRight className={cn('mt-1 h-5 w-5 flex-shrink-0', isDarkMode ? 'text-gray-400' : 'text-gray-500')} />
            </div>
          </button>
        </section>

        <section
          className={cn(
            'rounded-[28px] border p-5 backdrop-blur-xl',
            isDarkMode ? 'border-white/8 bg-[#1C1C1E]/82' : 'border-black/5 bg-white/88',
          )}
        >
          <div className="flex flex-col gap-4 md:flex-row md:items-start md:justify-between">
            <div>
              <div className={cn('text-[11px] uppercase tracking-[0.28em]', isDarkMode ? 'text-gray-500' : 'text-gray-400')}>
                Local Shelf
              </div>
              <h2 className={cn('mt-2 text-xl font-semibold', isDarkMode ? 'text-gray-100' : 'text-gray-900')}>
                本机已移除文章
              </h2>
              <p className={cn('mt-1 text-sm leading-6', isDarkMode ? 'text-gray-400' : 'text-gray-600')}>
                这些文章只在当前设备隐藏，云端原文与云端播客仍保留。恢复需要联网同步该文章向量；音频不会自动恢复，播放时按需重新下载。
              </p>
            </div>
            <div
              className={cn(
                'flex h-11 w-11 items-center justify-center rounded-2xl',
                isDarkMode ? 'bg-white/6 text-[#D6BCFA]' : 'bg-[#F4F0FF] text-[#6B46C1]',
              )}
            >
              <ArchiveRestore className="h-5 w-5" />
            </div>
          </div>

          {hiddenActionMessage ? (
            <div className={cn('mt-4 rounded-2xl border px-4 py-3 text-sm leading-6', isDarkMode ? 'border-white/8 bg-white/[0.03] text-gray-300' : 'border-black/5 bg-[#FAFAFC] text-gray-600')}>
              {hiddenActionMessage}
            </div>
          ) : null}

          <div className="mt-4 space-y-3">
            {hiddenDocumentRecords.length === 0 ? (
              <div className={cn('rounded-2xl border border-dashed px-4 py-4 text-sm leading-6', isDarkMode ? 'border-white/10 text-gray-500' : 'border-black/8 text-gray-400')}>
                当前没有从本机移除的文章。
              </div>
            ) : (
              hiddenDocumentRecords.map((record) => {
                const isRestoring = restoringHiddenDocId === record.docId;
                return (
                  <div
                    key={record.docId}
                    className={cn(
                      'flex flex-col gap-3 rounded-2xl border p-4 md:flex-row md:items-center md:justify-between',
                      isDarkMode ? 'border-white/8 bg-white/[0.03]' : 'border-black/5 bg-[#FAFAFC]',
                    )}
                  >
                    <div className="min-w-0">
                      <div className={cn('truncate text-base font-medium', isDarkMode ? 'text-gray-100' : 'text-gray-900')}>
                        {resolveHiddenDocumentTitle(record.docId)}
                      </div>
                      <div className={cn('mt-1 text-sm leading-6', isDarkMode ? 'text-gray-400' : 'text-gray-600')}>
                        移除于 {formatDateTime(record.hiddenAt)} · {record.docId}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleRestoreHiddenDocument(record)}
                      disabled={isRestoring}
                      className={cn(
                        'inline-flex items-center justify-center gap-2 rounded-2xl px-4 py-2.5 text-sm font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-60',
                        isDarkMode ? 'bg-[#2D1B4E]/40 text-[#EADFFF] hover:bg-[#2D1B4E]/55' : 'bg-[#F4EEFF] text-[#6B46C1] hover:bg-[#EBDDFF]',
                      )}
                    >
                      <ArchiveRestore className="h-4 w-4" />
                      {isRestoring ? '同步中...' : '恢复并同步向量'}
                    </button>
                  </div>
                );
              })
            )}
          </div>
        </section>
      </main>
    </motion.div>
  );
}
