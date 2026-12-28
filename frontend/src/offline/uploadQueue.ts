import { getUserWebUrlIdentity, normalizeUserWebUrlInput } from '../lib/userWebUrl';
import { clearTaskIdempotencyKey } from '../api/idempotency';
import { getOrCreateDeviceUUID } from '../utils/device';

const UPLOAD_QUEUE_KEY = 'readverse.offline.upload-queue.v1';
const UPLOAD_QUEUE_REPLAY_SUMMARY_KEY = 'readverse.offline.upload-queue.last-replay.v1';
const UPLOAD_QUEUE_FILE_DB_NAME = 'readverse.offline.upload-files.v1';
const UPLOAD_QUEUE_FILE_STORE_NAME = 'pending-upload-files';

export type PendingUploadKind = 'text' | 'link' | 'file' | 'voice';
export type PendingUploadStatus = 'pending' | 'processing';

export type PendingUploadTextPayload = {
  title: string;
  raw_content: string;
};

export type PendingUploadLinkPayload = {
  url: string;
};

export type PendingUploadFilePayload = {
  name: string;
  type: string;
  size: number;
  blobKey: string | null;
  remoteTaskId?: string | null;
  remoteDocId?: string | null;
};

export type PendingUploadVoicePayload = {
  name: string;
  type: string;
  size: number;
  durationSec: number;
  note: string;
  blobKey: string | null;
  remoteDocId?: string | null;
};

type DocumentPurpose = 'study' | 'record';

export type PendingUploadTask = { documentPurpose?: DocumentPurpose } & (
  | {
      id: string;
      deviceUuid?: string;
      kind: 'text';
      payload: PendingUploadTextPayload;
      createdAt: string;
      status: 'pending';
    }
  | {
      id: string;
      deviceUuid?: string;
      kind: 'link';
      payload: PendingUploadLinkPayload;
      createdAt: string;
      status: 'pending';
    }
  | {
      id: string;
      deviceUuid?: string;
      kind: 'file';
      payload: PendingUploadFilePayload;
      createdAt: string;
      status: PendingUploadStatus;
    }
  | {
      id: string;
      deviceUuid?: string;
      kind: 'voice';
      payload: PendingUploadVoicePayload;
      createdAt: string;
      status: PendingUploadStatus;
    }
);

export type ReplayResultItem = {
  taskId: string;
  kind: PendingUploadKind;
  label: string;
  outcome: 'success' | 'failed' | 'processing';
  message: string;
};

export type ReplaySummary = {
  updatedAt: string;
  successCount: number;
  failedCount: number;
  processingCount: number;
  items: ReplayResultItem[];
};

type PendingUploadFileRecord = {
  blob: Blob;
  name: string;
  type: string;
  lastModified: number;
};

const memoryBlobStore = new Map<string, PendingUploadFileRecord>();

const createTaskId = (): string => {
  const random = Math.random().toString(36).slice(2, 10);
  return `task_${Date.now()}_${random}`;
};

const createBlobKey = (taskId: string): string => `blob_${taskId}`;

const getStorage = (): Storage | null => {
  if (typeof window === 'undefined') {
    return null;
  }
  return window.localStorage;
};

const canUseIndexedDb = (): boolean => typeof indexedDB !== 'undefined';
const isDomRuntime = (): boolean => typeof document !== 'undefined';
const durableQueueStorageError = (): Error =>
  new Error('当前浏览器不支持持久化本地队列存储，请联网后直接上传');

const createFileFromRecord = (record: PendingUploadFileRecord): File =>
  new File([record.blob], record.name, {
    type: record.type,
    lastModified: record.lastModified,
  });

const openUploadQueueFileDb = async (): Promise<IDBDatabase> =>
  new Promise((resolve, reject) => {
    const request = indexedDB.open(UPLOAD_QUEUE_FILE_DB_NAME, 1);

    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(UPLOAD_QUEUE_FILE_STORE_NAME)) {
        db.createObjectStore(UPLOAD_QUEUE_FILE_STORE_NAME);
      }
    };

    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('open indexedDB failed'));
  });

export class LocalUploadStorageError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message);
    this.name = 'LocalUploadStorageError';
    if (options?.cause !== undefined) {
      (this as Error & { cause?: unknown }).cause = options.cause;
    }
  }
}

const putPendingUploadFileRecord = async (
  blobKey: string,
  record: PendingUploadFileRecord,
  options?: { allowMemoryFallback?: boolean },
): Promise<void> => {
  if (!canUseIndexedDb()) {
    if (isDomRuntime() && !options?.allowMemoryFallback) {
      throw durableQueueStorageError();
    }
    memoryBlobStore.set(blobKey, record);
    return;
  }

  try {
    const db = await openUploadQueueFileDb();
    try {
      await new Promise<void>((resolve, reject) => {
        const transaction = db.transaction(UPLOAD_QUEUE_FILE_STORE_NAME, 'readwrite');
        const store = transaction.objectStore(UPLOAD_QUEUE_FILE_STORE_NAME);
        store.put(record, blobKey);
        transaction.oncomplete = () => resolve();
        transaction.onerror = () =>
          reject(transaction.error ?? new Error('write indexedDB blob failed'));
        transaction.onabort = () =>
          reject(transaction.error ?? new Error('write indexedDB blob aborted'));
      });
    } finally {
      db.close();
    }
  } catch {
    if (isDomRuntime() && !options?.allowMemoryFallback) {
      throw durableQueueStorageError();
    }
    memoryBlobStore.set(blobKey, record);
  }
};

const getPendingUploadFileRecord = async (
  blobKey: string,
): Promise<PendingUploadFileRecord | null> => {
  if (!canUseIndexedDb()) {
    return memoryBlobStore.get(blobKey) ?? null;
  }

  try {
    const db = await openUploadQueueFileDb();
    try {
      return await new Promise<PendingUploadFileRecord | null>((resolve, reject) => {
        const transaction = db.transaction(UPLOAD_QUEUE_FILE_STORE_NAME, 'readonly');
        const store = transaction.objectStore(UPLOAD_QUEUE_FILE_STORE_NAME);
        const request = store.get(blobKey);
        request.onsuccess = () => resolve((request.result as PendingUploadFileRecord | undefined) ?? null);
        request.onerror = () => reject(request.error ?? new Error('read indexedDB blob failed'));
        transaction.onabort = () => reject(transaction.error ?? new Error('read indexedDB blob aborted'));
      });
    } finally {
      db.close();
    }
  } catch (error) {
    throw new LocalUploadStorageError('读取本机待上传文件失败，任务已保留等待重试', { cause: error });
  }
};

const deletePendingUploadFileRecord = async (blobKey: string): Promise<void> => {
  if (!canUseIndexedDb()) {
    memoryBlobStore.delete(blobKey);
    return;
  }

  const db = await openUploadQueueFileDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction(UPLOAD_QUEUE_FILE_STORE_NAME, 'readwrite');
      const store = transaction.objectStore(UPLOAD_QUEUE_FILE_STORE_NAME);
      store.delete(blobKey);
      transaction.oncomplete = () => resolve();
      transaction.onerror = () =>
        reject(transaction.error ?? new Error('delete indexedDB blob failed'));
      transaction.onabort = () =>
        reject(transaction.error ?? new Error('delete indexedDB blob aborted'));
    });
  } finally {
    db.close();
  }
};

const isValidReplaySummary = (value: unknown): value is ReplaySummary => {
  if (!value || typeof value !== 'object') {
    return false;
  }

  const candidate = value as Partial<ReplaySummary>;
  return (
    typeof candidate.updatedAt === 'string' &&
    typeof candidate.successCount === 'number' &&
    typeof candidate.failedCount === 'number' &&
    typeof candidate.processingCount === 'number' &&
    Array.isArray(candidate.items)
  );
};

const isValidPendingUploadTask = (value: unknown): value is PendingUploadTask => {
  if (!value || typeof value !== 'object') {
    return false;
  }

  const candidate = value as Partial<PendingUploadTask>;
  if (
    typeof candidate.id !== 'string' ||
    typeof candidate.createdAt !== 'string' ||
    !candidate.payload ||
    typeof candidate.payload !== 'object'
  ) {
    return false;
  }

  if (candidate.kind === 'text') {
    return (
      candidate.status === 'pending' &&
      typeof (candidate.payload as PendingUploadTextPayload).title === 'string' &&
      typeof (candidate.payload as PendingUploadTextPayload).raw_content === 'string'
    );
  }

  if (candidate.kind === 'link') {
    return (
      candidate.status === 'pending' &&
      typeof (candidate.payload as PendingUploadLinkPayload).url === 'string'
    );
  }

  if (candidate.kind === 'file') {
    const payload = candidate.payload as PendingUploadFilePayload;
    return (
      (candidate.status === 'pending' || candidate.status === 'processing') &&
      typeof payload.name === 'string' &&
      typeof payload.type === 'string' &&
      typeof payload.size === 'number' &&
      (typeof payload.blobKey === 'string' || payload.blobKey === null)
    );
  }

  if (candidate.kind === 'voice') {
    const payload = candidate.payload as PendingUploadVoicePayload;
    return (
      (candidate.status === 'pending' || candidate.status === 'processing') &&
      typeof payload.name === 'string' &&
      typeof payload.type === 'string' &&
      typeof payload.size === 'number' &&
      typeof payload.durationSec === 'number' &&
      typeof payload.note === 'string' &&
      (typeof payload.blobKey === 'string' || payload.blobKey === null)
    );
  }

  return false;
};

const normalizeQueue = (value: unknown): PendingUploadTask[] => {
  if (!Array.isArray(value)) {
    return [];
  }

  return value.filter(isValidPendingUploadTask);
};

const currentDeviceUuid = (): string => {
  try {
    return getOrCreateDeviceUUID();
  } catch {
    return 'volatile-device';
  }
};
const isCurrentDeviceTask = (task: PendingUploadTask): boolean =>
  task.deviceUuid === currentDeviceUuid();

const writePendingUploads = (tasks: PendingUploadTask[]): void => {
  const storage = getStorage();
  if (!storage) {
    throw new Error('本机存储不可用，资料未加入待同步队列');
  }
  try {
    storage.setItem(UPLOAD_QUEUE_KEY, JSON.stringify(tasks));
  } catch {
    throw new Error('本机存储空间不足或不可写，资料未加入待同步队列');
  }
};

const readPendingUploadsForMutation = (): PendingUploadTask[] => {
  const storage = getStorage();
  if (!storage) throw new Error('本机存储不可用，无法修改待同步队列');
  let raw: string | null;
  try {
    raw = storage.getItem(UPLOAD_QUEUE_KEY);
  } catch {
    throw new Error('无法读取待同步队列，已保留原数据');
  }
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    const normalized = normalizeQueue(parsed);
    if (!Array.isArray(parsed) || normalized.length !== parsed.length) {
      throw new Error('invalid queue');
    }
    return normalized;
  } catch {
    throw new Error('待同步队列数据异常，已保留原数据，请先备份后处理');
  }
};

const replacePendingUpload = (taskId: string, nextTask: PendingUploadTask): void => {
  const queue = readPendingUploadsForMutation();
  const nextQueue = queue.map((item) => (item.id === taskId ? nextTask : item));
  writePendingUploads(nextQueue);
};

const appendPendingTask = (task: PendingUploadTask): PendingUploadTask => {
  const queue = readPendingUploadsForMutation();
  if (queue.length >= 100) {
    throw new Error('待同步队列已满，请先联网同步或清理旧任务');
  }
  const nextQueue = [task, ...queue];
  writePendingUploads(nextQueue);
  return task;
};

export const readPendingUploads = (): PendingUploadTask[] => {
  const storage = getStorage();
  if (!storage) {
    return [];
  }
  try {
    const raw = storage.getItem(UPLOAD_QUEUE_KEY);
    if (!raw) {
      return [];
    }
    return normalizeQueue(JSON.parse(raw)).filter(isCurrentDeviceTask);
  } catch {
    return [];
  }
};

export const readPendingUploadsForReplay = (): PendingUploadTask[] =>
  [...readPendingUploads()].sort((left, right) => left.createdAt.localeCompare(right.createdAt));

export const enqueuePendingTextDraft = ({ documentPurpose, ...payload }: {
  documentPurpose?: DocumentPurpose;
  title: string;
  raw_content: string;
}): PendingUploadTask =>
  appendPendingTask({
    id: createTaskId(),
    deviceUuid: currentDeviceUuid(),
    kind: 'text',
    documentPurpose,
    payload,
    createdAt: new Date().toISOString(),
    status: 'pending',
  });

export const enqueuePendingLinkImport = (payload: { url: string; documentPurpose?: DocumentPurpose }): PendingUploadTask => {
  const normalizedUrl = normalizeUserWebUrlInput(payload.url);
  const normalizedKey = getUserWebUrlIdentity(normalizedUrl);
  const existing = readPendingUploads().find(
    (task) => task.kind === 'link' && getUserWebUrlIdentity(task.payload.url) === normalizedKey,
  );
  if (existing) {
    return existing;
  }

  return appendPendingTask({
    id: createTaskId(),
    deviceUuid: currentDeviceUuid(),
    kind: 'link',
    documentPurpose: payload.documentPurpose,
    payload: { url: normalizedUrl },
    createdAt: new Date().toISOString(),
    status: 'pending',
  });
};

export const enqueuePendingFileUpload = async (file: File, documentPurpose?: DocumentPurpose): Promise<PendingUploadTask> => {
  const taskId = createTaskId();
  const blobKey = createBlobKey(taskId);
  await putPendingUploadFileRecord(blobKey, {
    blob: file,
    name: file.name,
    type: file.type,
    lastModified: file.lastModified,
  });

  try {
    return appendPendingTask({
    id: taskId,
    deviceUuid: currentDeviceUuid(),
    kind: 'file',
    documentPurpose,
    payload: {
      name: file.name,
      type: file.type,
      size: file.size,
      blobKey,
      remoteTaskId: null,
      remoteDocId: null,
    },
    createdAt: new Date().toISOString(),
    status: 'pending',
    });
  } catch (error) {
    await deletePendingUploadFileRecord(blobKey);
    throw error;
  }
};

export const enqueuePendingVoiceUpload = async (payload: {
  documentPurpose?: DocumentPurpose;
  file: File;
  durationSec: number;
  note: string;
}): Promise<PendingUploadTask> => {
  const taskId = createTaskId();
  const blobKey = createBlobKey(taskId);
  await putPendingUploadFileRecord(blobKey, {
    blob: payload.file,
    name: payload.file.name,
    type: payload.file.type,
    lastModified: payload.file.lastModified,
  });

  try {
    return appendPendingTask({
    id: taskId,
    deviceUuid: currentDeviceUuid(),
    kind: 'voice',
    documentPurpose: payload.documentPurpose,
    payload: {
      name: payload.file.name,
      type: payload.file.type,
      size: payload.file.size,
      durationSec: payload.durationSec,
      note: payload.note,
      blobKey,
      remoteDocId: null,
    },
    createdAt: new Date().toISOString(),
    status: 'pending',
    });
  } catch (error) {
    await deletePendingUploadFileRecord(blobKey);
    throw error;
  }
};

export const readPendingFileBlob = async (taskId: string): Promise<File | null> => {
  const task = readPendingUploadsForMutation().find(
    (item) => item.id === taskId && isCurrentDeviceTask(item),
  );
  if (!task || (task.kind !== 'file' && task.kind !== 'voice') || !task.payload.blobKey) {
    return null;
  }

  const record = await getPendingUploadFileRecord(task.payload.blobKey);
  return record ? createFileFromRecord(record) : null;
};

export const markPendingFileUploadAsProcessing = async (
  taskId: string,
  remote: {
    remoteTaskId: string;
    remoteDocId: string;
  },
): Promise<void> => {
  const task = readPendingUploadsForMutation().find(
    (item) => item.id === taskId && isCurrentDeviceTask(item),
  );
  if (!task || task.kind !== 'file') {
    return;
  }

  replacePendingUpload(taskId, {
    ...task,
    status: 'processing',
    payload: {
      ...task.payload,
      blobKey: null,
      remoteTaskId: remote.remoteTaskId,
      remoteDocId: remote.remoteDocId,
    },
  });
  if (task.payload.blobKey) {
    await deletePendingUploadFileRecord(task.payload.blobKey);
  }
};

export const markPendingVoiceUploadAsProcessing = async (
  taskId: string,
  remote: {
    remoteDocId: string;
  },
): Promise<void> => {
  const task = readPendingUploadsForMutation().find(
    (item) => item.id === taskId && isCurrentDeviceTask(item),
  );
  if (!task || task.kind !== 'voice') {
    return;
  }

  replacePendingUpload(taskId, {
    ...task,
    status: 'processing',
    payload: {
      ...task.payload,
      blobKey: null,
      remoteDocId: remote.remoteDocId,
    },
  });
  if (task.payload.blobKey) {
    await deletePendingUploadFileRecord(task.payload.blobKey);
  }
};

export const getPendingUploadCount = (): number => readPendingUploads().length;

export const removePendingUploadById = async (taskId: string): Promise<void> => {
  const queue = readPendingUploadsForMutation();
  const task = queue.find((item) => item.id === taskId && isCurrentDeviceTask(item));
  const nextQueue = queue.filter(
    (item) => item.id !== taskId || !isCurrentDeviceTask(item),
  );
  writePendingUploads(nextQueue);
  clearTaskIdempotencyKey(taskId);
  if ((task?.kind === 'file' || task?.kind === 'voice') && task.payload.blobKey) {
    await deletePendingUploadFileRecord(task.payload.blobKey);
  }
};

export const getPendingUploadLabel = (task: PendingUploadTask): string => {
  if (task.kind === 'text') {
    return task.payload.title || '离线文本速记';
  }
  if (task.kind === 'link') {
    return task.payload.url || '离线网页导入';
  }
  if (task.kind === 'voice') {
    return task.payload.name || '离线语音速记';
  }
  return task.payload.name || '离线文件导入';
};

const getScopedSummaryKey = (): string => `${UPLOAD_QUEUE_REPLAY_SUMMARY_KEY}:${currentDeviceUuid()}`;

export const writeLatestReplaySummary = (summary: ReplaySummary): void => {
  const storage = getStorage();
  if (!storage) {
    return;
  }
  storage.setItem(getScopedSummaryKey(), JSON.stringify(summary));
};

export const readLatestReplaySummary = (): ReplaySummary | null => {
  const storage = getStorage();
  if (!storage) {
    return null;
  }
  try {
    const raw = storage.getItem(getScopedSummaryKey());
    if (!raw) {
      return null;
    }
    const parsed = JSON.parse(raw);
    return isValidReplaySummary(parsed) ? parsed : null;
  } catch {
    return null;
  }
};

export const clearLatestReplaySummary = (): void => {
  const storage = getStorage();
  if (!storage) {
    return;
  }
  storage.removeItem(getScopedSummaryKey());
};

export const __resetUploadQueueForTests = (): void => {
  memoryBlobStore.clear();
  const storage = getStorage();
  storage?.removeItem(UPLOAD_QUEUE_KEY);
  storage?.removeItem(UPLOAD_QUEUE_REPLAY_SUMMARY_KEY);
};
