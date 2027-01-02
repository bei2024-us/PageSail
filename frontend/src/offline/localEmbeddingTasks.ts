import { getOrCreateDeviceUUID } from '../utils/device';
import { inspectLocalEmbeddingIndex } from './localEmbeddingIndex';
import {
  beginLocalEmbeddingModelDownload,
  markLocalEmbeddingModelError,
  markLocalEmbeddingModelReady,
  readLocalEmbeddingModelState,
} from './localEmbeddingModelManager';
import {
  loadLocalEmbeddingModel,
  type LocalEmbeddingLoadProgress,
} from './localEmbeddingRuntime';
import {
  backfillLocalEmbeddings,
  type LocalEmbeddingBackfillProgress,
} from './localEmbeddingBackfill';
import {
  ensureLocalVectorStoreHydrated,
  readLocalVectorStore,
} from './vectorStore';

const LOCAL_EMBEDDING_TASKS_KEY = 'readverse.offline.local-embedding-tasks.v1';

export type LocalEmbeddingTaskStatus = 'idle' | 'running' | 'completed' | 'error' | 'interrupted';

export type LocalEmbeddingDownloadTaskState = {
  status: LocalEmbeddingTaskStatus;
  startedAt: string | null;
  updatedAt: string | null;
  progress: LocalEmbeddingLoadProgress | null;
  cacheBytes: number;
  errorMessage: string | null;
};

export type LocalEmbeddingBackfillTaskState = {
  status: LocalEmbeddingTaskStatus;
  startedAt: string | null;
  updatedAt: string | null;
  totalChunks: number;
  readyChunks: number;
  rebuildChunks: number;
  rebuiltThisRun: number;
  errorMessage: string | null;
};

export type LocalEmbeddingTaskSnapshot = {
  download: LocalEmbeddingDownloadTaskState;
  backfill: LocalEmbeddingBackfillTaskState;
};

type LocalEmbeddingTaskListener = (snapshot: LocalEmbeddingTaskSnapshot) => void;

const listeners = new Set<LocalEmbeddingTaskListener>();
let downloadTaskPromise: Promise<LocalEmbeddingTaskSnapshot> | null = null;
let backfillTaskPromise: Promise<LocalEmbeddingTaskSnapshot> | null = null;

const nowIso = (): string => new Date().toISOString();

const defaultDownloadTask = (): LocalEmbeddingDownloadTaskState => ({
  status: 'idle',
  startedAt: null,
  updatedAt: null,
  progress: null,
  cacheBytes: 0,
  errorMessage: null,
});

const defaultBackfillTask = (): LocalEmbeddingBackfillTaskState => ({
  status: 'idle',
  startedAt: null,
  updatedAt: null,
  totalChunks: 0,
  readyChunks: 0,
  rebuildChunks: 0,
  rebuiltThisRun: 0,
  errorMessage: null,
});

const defaultSnapshot = (): LocalEmbeddingTaskSnapshot => ({
  download: defaultDownloadTask(),
  backfill: defaultBackfillTask(),
});

const scopedTaskKey = (): string => `${LOCAL_EMBEDDING_TASKS_KEY}:${getOrCreateDeviceUUID()}`;

const normalizeStatus = (value: unknown): LocalEmbeddingTaskStatus =>
  value === 'running' ||
  value === 'completed' ||
  value === 'error' ||
  value === 'interrupted' ||
  value === 'idle'
    ? value
    : 'idle';

const normalizeNullableString = (value: unknown): string | null =>
  typeof value === 'string' && value.trim().length > 0 ? value : null;

const normalizeCount = (value: unknown): number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;

const normalizeDownloadProgress = (value: unknown): LocalEmbeddingLoadProgress | null => {
  if (!value || typeof value !== 'object') {
    return null;
  }
  const progress = value as Partial<LocalEmbeddingLoadProgress>;
  return {
    status: typeof progress.status === 'string' ? progress.status : 'progress',
    file: typeof progress.file === 'string' ? progress.file : undefined,
    name: typeof progress.name === 'string' ? progress.name : undefined,
    progress: typeof progress.progress === 'number' ? progress.progress : undefined,
    loaded: typeof progress.loaded === 'number' ? progress.loaded : undefined,
    total: typeof progress.total === 'number' ? progress.total : undefined,
  };
};

const normalizeDownloadTask = (value: unknown): LocalEmbeddingDownloadTaskState => {
  if (!value || typeof value !== 'object') {
    return defaultDownloadTask();
  }
  const task = value as Partial<LocalEmbeddingDownloadTaskState>;
  return {
    status: normalizeStatus(task.status),
    startedAt: normalizeNullableString(task.startedAt),
    updatedAt: normalizeNullableString(task.updatedAt),
    progress: normalizeDownloadProgress(task.progress),
    cacheBytes: normalizeCount(task.cacheBytes),
    errorMessage: normalizeNullableString(task.errorMessage),
  };
};

const normalizeBackfillTask = (value: unknown): LocalEmbeddingBackfillTaskState => {
  if (!value || typeof value !== 'object') {
    return defaultBackfillTask();
  }
  const task = value as Partial<LocalEmbeddingBackfillTaskState>;
  return {
    status: normalizeStatus(task.status),
    startedAt: normalizeNullableString(task.startedAt),
    updatedAt: normalizeNullableString(task.updatedAt),
    totalChunks: normalizeCount(task.totalChunks),
    readyChunks: normalizeCount(task.readyChunks),
    rebuildChunks: normalizeCount(task.rebuildChunks),
    rebuiltThisRun: normalizeCount(task.rebuiltThisRun),
    errorMessage: normalizeNullableString(task.errorMessage),
  };
};

const normalizeSnapshot = (value: unknown): LocalEmbeddingTaskSnapshot => {
  if (!value || typeof value !== 'object') {
    return defaultSnapshot();
  }
  const snapshot = value as Partial<LocalEmbeddingTaskSnapshot>;
  return {
    download: normalizeDownloadTask(snapshot.download),
    backfill: normalizeBackfillTask(snapshot.backfill),
  };
};

const readStoredTaskSnapshot = (): LocalEmbeddingTaskSnapshot => {
  if (typeof window === 'undefined') {
    return defaultSnapshot();
  }
  try {
    const raw = window.localStorage.getItem(scopedTaskKey());
    return raw ? normalizeSnapshot(JSON.parse(raw)) : defaultSnapshot();
  } catch {
    return defaultSnapshot();
  }
};

const applyRuntimeTaskState = (snapshot: LocalEmbeddingTaskSnapshot): LocalEmbeddingTaskSnapshot => {
  const modelState = readLocalEmbeddingModelState();
  const download =
    snapshot.download.status === 'running' && !downloadTaskPromise
      ? modelState.status === 'ready'
        ? {
            ...snapshot.download,
            status: 'completed' as const,
            cacheBytes: modelState.cacheBytes,
            errorMessage: null,
          }
        : modelState.status === 'error'
          ? {
              ...snapshot.download,
              status: 'error' as const,
              errorMessage: modelState.errorMessage || '离线语义搜索包下载失败。',
            }
          : {
              ...snapshot.download,
              status: 'interrupted' as const,
              errorMessage: '上次下载中断，请重新下载离线语义搜索包。',
            }
      : snapshot.download;
  const backfill =
    snapshot.backfill.status === 'running' && !backfillTaskPromise
      ? {
          ...snapshot.backfill,
          status: 'interrupted' as const,
          errorMessage: '上次索引更新中断，可继续补充剩余部分。',
        }
      : snapshot.backfill;
  return { download, backfill };
};

const writeTaskSnapshot = (snapshot: LocalEmbeddingTaskSnapshot): LocalEmbeddingTaskSnapshot => {
  if (typeof window !== 'undefined') {
    window.localStorage.setItem(scopedTaskKey(), JSON.stringify(snapshot));
  }
  listeners.forEach((listener) => listener(snapshot));
  return snapshot;
};

const updateTaskSnapshot = (
  mutate: (snapshot: LocalEmbeddingTaskSnapshot) => LocalEmbeddingTaskSnapshot,
): LocalEmbeddingTaskSnapshot => {
  const current = applyRuntimeTaskState(readStoredTaskSnapshot());
  return writeTaskSnapshot(mutate(current));
};

const getCurrentBackfillIndex = (): Pick<
  LocalEmbeddingBackfillTaskState,
  'totalChunks' | 'readyChunks' | 'rebuildChunks'
> => {
  const modelState = readLocalEmbeddingModelState();
  const snapshot = readLocalVectorStore();
  const index = inspectLocalEmbeddingIndex(snapshot?.chunks || [], modelState.profile);
  return {
    totalChunks: index.totalChunks,
    readyChunks: index.readyChunks,
    rebuildChunks: index.rebuildChunks,
  };
};

const statusFromBackfillIndex = (
  previous: LocalEmbeddingBackfillTaskState,
  index: Pick<LocalEmbeddingBackfillTaskState, 'totalChunks' | 'readyChunks' | 'rebuildChunks'>,
): LocalEmbeddingTaskStatus => {
  if (previous.status === 'running' && backfillTaskPromise) {
    return 'running';
  }
  if (previous.status === 'interrupted' && index.rebuildChunks > 0) {
    return 'interrupted';
  }
  if (index.totalChunks > 0 && index.rebuildChunks === 0) {
    return 'completed';
  }
  return 'idle';
};

export const readLocalEmbeddingTaskSnapshot = (): LocalEmbeddingTaskSnapshot => {
  const stored = readStoredTaskSnapshot();
  const snapshot = applyRuntimeTaskState(stored);
  if (
    snapshot.download.status !== stored.download.status ||
    snapshot.backfill.status !== stored.backfill.status ||
    snapshot.download.errorMessage !== stored.download.errorMessage ||
    snapshot.backfill.errorMessage !== stored.backfill.errorMessage
  ) {
    return writeTaskSnapshot(snapshot);
  }
  return snapshot;
};

export const subscribeLocalEmbeddingTasks = (listener: LocalEmbeddingTaskListener): (() => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

export const refreshLocalEmbeddingBackfillTaskStatus = (): LocalEmbeddingTaskSnapshot => {
  const index = getCurrentBackfillIndex();
  return updateTaskSnapshot((snapshot) => ({
    ...snapshot,
    backfill: {
      ...snapshot.backfill,
      ...index,
      status: statusFromBackfillIndex(snapshot.backfill, index),
      updatedAt: snapshot.backfill.updatedAt || nowIso(),
      errorMessage:
        index.rebuildChunks === 0 && snapshot.backfill.status !== 'error'
          ? null
          : snapshot.backfill.errorMessage,
    },
  }));
};

export const startLocalEmbeddingModelDownload = (): Promise<LocalEmbeddingTaskSnapshot> => {
  if (downloadTaskPromise) {
    return downloadTaskPromise;
  }

  const promise = Promise.resolve().then(async () => {
    const startedAt = nowIso();
    beginLocalEmbeddingModelDownload();
    updateTaskSnapshot((snapshot) => ({
      ...snapshot,
      download: {
        ...defaultDownloadTask(),
        status: 'running',
        startedAt,
        updatedAt: startedAt,
      },
    }));

    let lastProgressUpdateAt = 0;
    const handleProgress = (progress: LocalEmbeddingLoadProgress) => {
      const timestamp = Date.now();
      if (timestamp - lastProgressUpdateAt < 500 && progress.status !== 'done') {
        return;
      }
      lastProgressUpdateAt = timestamp;
      updateTaskSnapshot((snapshot) => ({
        ...snapshot,
        download: {
          ...snapshot.download,
          status: 'running',
          progress,
          updatedAt: nowIso(),
          errorMessage: null,
        },
      }));
    };

    try {
      const { cacheBytes } = await loadLocalEmbeddingModel({ onProgress: handleProgress });
      const modelState = markLocalEmbeddingModelReady({ cacheBytes });
      return updateTaskSnapshot((snapshot) => ({
        ...snapshot,
        download: {
          ...snapshot.download,
          status: modelState.status === 'ready' ? 'completed' : 'error',
          progress: snapshot.download.progress,
          cacheBytes: modelState.cacheBytes,
          updatedAt: nowIso(),
          errorMessage: modelState.status === 'ready' ? null : modelState.errorMessage || '模型加载异常。',
        },
      }));
    } catch (error) {
      const modelState = markLocalEmbeddingModelError({
        errorCode: 'download_failed',
        errorMessage: error instanceof Error ? error.message : '离线语义搜索包加载失败，当前仅使用关键词搜索。',
      });
      return updateTaskSnapshot((snapshot) => ({
        ...snapshot,
        download: {
          ...snapshot.download,
          status: 'error',
          updatedAt: nowIso(),
          errorMessage: modelState.errorMessage || '离线语义搜索包加载失败，当前仅使用关键词搜索。',
        },
      }));
    } finally {
      downloadTaskPromise = null;
    }
  });
  downloadTaskPromise = promise;
  return promise;
};

export const startLocalEmbeddingBackfill = (options?: {
  batchSize?: number;
}): Promise<LocalEmbeddingTaskSnapshot> => {
  if (backfillTaskPromise) {
    return backfillTaskPromise;
  }

  const promise = Promise.resolve().then(async () => {
    const startedAt = nowIso();
    await ensureLocalVectorStoreHydrated();
    const index = getCurrentBackfillIndex();
    updateTaskSnapshot((snapshot) => ({
      ...snapshot,
      backfill: {
        ...defaultBackfillTask(),
        ...index,
        status: 'running',
        startedAt,
        updatedAt: startedAt,
      },
    }));

    const updateProgress = (progress: LocalEmbeddingBackfillProgress) => {
      updateTaskSnapshot((snapshot) => ({
        ...snapshot,
        backfill: {
          ...snapshot.backfill,
          status: 'running',
          totalChunks: progress.totalChunks,
          readyChunks: progress.readyChunks,
          rebuildChunks: progress.rebuildChunks,
          rebuiltThisRun: progress.rebuilt,
          updatedAt: nowIso(),
          errorMessage: null,
        },
      }));
    };

    try {
      const result = await backfillLocalEmbeddings({
        batchSize: Math.max(1, options?.batchSize ?? 1),
        onProgress: updateProgress,
      });
      return updateTaskSnapshot((snapshot) => ({
        ...snapshot,
        backfill: {
          ...snapshot.backfill,
          status: result.skipped === 'model_not_ready' ? 'error' : 'completed',
          totalChunks: result.totalChunks,
          readyChunks: result.readyChunks,
          rebuildChunks: result.rebuildChunks,
          rebuiltThisRun: result.rebuilt,
          updatedAt: nowIso(),
          errorMessage:
            result.skipped === 'model_not_ready'
              ? '请先下载离线语义搜索包。'
              : null,
        },
      }));
    } catch (error) {
      const indexAfterError = getCurrentBackfillIndex();
      return updateTaskSnapshot((snapshot) => ({
        ...snapshot,
        backfill: {
          ...snapshot.backfill,
          ...indexAfterError,
          status: 'error',
          updatedAt: nowIso(),
          errorMessage:
            error instanceof Error
              ? `离线索引更新失败：${error.message}`
              : '离线索引更新失败，请稍后重试。',
        },
      }));
    } finally {
      backfillTaskPromise = null;
    }
  });
  backfillTaskPromise = promise;
  return promise;
};

export const clearLocalEmbeddingTaskSnapshot = (): LocalEmbeddingTaskSnapshot =>
  writeTaskSnapshot(defaultSnapshot());

export const __resetLocalEmbeddingTasksForTests = (): void => {
  downloadTaskPromise = null;
  backfillTaskPromise = null;
  listeners.clear();
  if (typeof window !== 'undefined') {
    window.localStorage.removeItem(scopedTaskKey());
  }
};
