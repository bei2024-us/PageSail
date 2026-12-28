import { getUserWebUrlIdentity, normalizeUserWebUrlInput } from '../lib/userWebUrl';
import { clearTaskIdempotencyKey } from '../api/idempotency';
import { getOrCreateDeviceUUID } from '../utils/device';

const UPLOAD_QUEUE_KEY = 'readverse.offline.upload-queue.v1';
const UPLOAD_QUEUE_PING_KEY = 'readverse.offline.upload-queue.ping.v1';
const UPLOAD_QUEUE_REPLAY_SUMMARY_KEY = 'readverse.offline.upload-queue.last-replay.v1';
const UPLOAD_QUEUE_DB_NAME = 'readverse.offline.upload-files.v1';
const UPLOAD_QUEUE_DB_VERSION = 2;
const UPLOAD_QUEUE_FILE_STORE_NAME = 'pending-upload-files';
const UPLOAD_QUEUE_TASK_STORE_NAME = 'pending-upload-tasks';
const UPLOAD_QUEUE_LEASE_STORE_NAME = 'replay-leases';
const UPLOAD_QUEUE_CHANNEL_NAME = 'pagesail.upload-queue';
const MAX_PENDING_UPLOAD_TASKS = 100;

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

export type PendingUploadTask = {
  documentPurpose?: DocumentPurpose;
  revision?: number;
} & (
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

export type UploadTaskExpectation = {
  expectedRevision?: number;
  expectedStatus?: PendingUploadStatus;
};

type ReplayLeaseRecord = {
  deviceUuid: string;
  ownerId: string;
  expiresAt: number;
};

type PendingUploadFileRecord = {
  blob: Blob;
  name: string;
  type: string;
  lastModified: number;
};

export class LocalUploadStorageError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message);
    this.name = 'LocalUploadStorageError';
    if (options?.cause !== undefined) {
      (this as Error & { cause?: unknown }).cause = options.cause;
    }
  }
}

const memoryBlobStore = new Map<string, PendingUploadFileRecord>();
const memoryTaskStore = new Map<string, PendingUploadTask>();
const memoryLeaseStore = new Map<string, ReplayLeaseRecord>();
const cachedCountByDevice = new Map<string, number>();
const queueListeners = new Set<() => void>();

let broadcastChannel: BroadcastChannel | null = null;
let storagePingAttached = false;
let legacyMigrationPromise: Promise<void> | null = null;
let injectedMemoryWriteFailure: Error | null = null;

const createTaskId = (): string => {
  const random = Math.random().toString(36).slice(2, 10);
  return `task_${Date.now()}_${random}`;
};

const createBlobKey = (taskId: string): string => `blob_${taskId}`;

const getStorage = (): Storage | null => {
  if (typeof window === 'undefined') {
    return null;
  }
  try {
    return window.localStorage ?? null;
  } catch {
    return null;
  }
};

const canUseIndexedDb = (): boolean => typeof indexedDB !== 'undefined';
const isDomRuntime = (): boolean => typeof document !== 'undefined';
const durableQueueStorageError = (): Error =>
  new Error('当前浏览器不支持持久化本地队列存储，请联网后直接上传');

const currentDeviceUuid = (): string => {
  try {
    return getOrCreateDeviceUUID();
  } catch {
    return 'volatile-device';
  }
};

const isCurrentDeviceTask = (task: PendingUploadTask, deviceUuid = currentDeviceUuid()): boolean =>
  task.deviceUuid === deviceUuid;

const normalizeRevision = (task: PendingUploadTask): number =>
  typeof task.revision === 'number' && Number.isFinite(task.revision) && task.revision >= 1
    ? Math.floor(task.revision)
    : 1;

const matchesExpectation = (
  task: PendingUploadTask,
  options?: UploadTaskExpectation,
): boolean => {
  if (options?.expectedStatus && task.status !== options.expectedStatus) {
    return false;
  }
  if (
    typeof options?.expectedRevision === 'number' &&
    normalizeRevision(task) !== options.expectedRevision
  ) {
    return false;
  }
  return true;
};

const createFileFromRecord = (record: PendingUploadFileRecord): File =>
  new File([record.blob], record.name, {
    type: record.type,
    lastModified: record.lastModified,
  });

const ensureCrossTabListeners = (): void => {
  if (typeof window === 'undefined' || !isDomRuntime()) return;
  if (!broadcastChannel && typeof BroadcastChannel !== 'undefined') {
    try {
      broadcastChannel = new BroadcastChannel(UPLOAD_QUEUE_CHANNEL_NAME);
      broadcastChannel.onmessage = () => {
        void hydrateUploadQueue().catch(() => undefined);
      };
      (broadcastChannel as BroadcastChannel & { unref?: () => void }).unref?.();
    } catch {
      broadcastChannel = null;
    }
  }
  if (!storagePingAttached && typeof window.addEventListener === 'function') {
    storagePingAttached = true;
    window.addEventListener('storage', (event) => {
      if (event.key === UPLOAD_QUEUE_PING_KEY || event.key === UPLOAD_QUEUE_KEY) {
        void hydrateUploadQueue().catch(() => undefined);
      }
    });
  }
};

const emitQueueListeners = (): void => {
  for (const listener of queueListeners) {
    try {
      listener();
    } catch {
      // Isolate listener errors from queue persistence.
    }
  }
};

const notifyQueueChanged = (deviceUuid: string, count?: number): void => {
  if (typeof count === 'number') {
    cachedCountByDevice.set(deviceUuid, Math.max(0, count));
  }
  emitQueueListeners();
  ensureCrossTabListeners();
  if (broadcastChannel) {
    try {
      broadcastChannel.postMessage({ type: 'queue-changed', deviceUuid, at: Date.now() });
      return;
    } catch {
      // Fall through to storage ping.
    }
  }
  const storage = getStorage();
  if (storage && isDomRuntime()) {
    try {
      storage.setItem(UPLOAD_QUEUE_PING_KEY, `${Date.now()}:${Math.random().toString(36).slice(2, 8)}`);
    } catch {
      // Non-fatal cross-tab hint.
    }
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
  return value.filter(isValidPendingUploadTask).map((task) => ({
    ...task,
    revision: normalizeRevision(task),
  }));
};

const openUploadQueueDb = async (): Promise<IDBDatabase> =>
  new Promise((resolve, reject) => {
    const request = indexedDB.open(UPLOAD_QUEUE_DB_NAME, UPLOAD_QUEUE_DB_VERSION);

    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(UPLOAD_QUEUE_FILE_STORE_NAME)) {
        db.createObjectStore(UPLOAD_QUEUE_FILE_STORE_NAME);
      }
      if (!db.objectStoreNames.contains(UPLOAD_QUEUE_TASK_STORE_NAME)) {
        const taskStore = db.createObjectStore(UPLOAD_QUEUE_TASK_STORE_NAME, { keyPath: 'id' });
        taskStore.createIndex('by_device_created', ['deviceUuid', 'createdAt'], { unique: false });
      }
      if (!db.objectStoreNames.contains(UPLOAD_QUEUE_LEASE_STORE_NAME)) {
        db.createObjectStore(UPLOAD_QUEUE_LEASE_STORE_NAME, { keyPath: 'deviceUuid' });
      }
    };

    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('open indexedDB failed'));
    request.onblocked = () => reject(new Error('indexedDB upgrade blocked by another tab'));
  });

const requestToPromise = <T>(request: IDBRequest<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('indexedDB request failed'));
  });

const transactionComplete = (transaction: IDBTransaction): Promise<void> =>
  new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error ?? new Error('indexedDB transaction failed'));
    transaction.onabort = () => reject(transaction.error ?? new Error('indexedDB transaction aborted'));
  });

const readLegacyQueueForMigration = (): { raw: string | null; tasks: PendingUploadTask[] } => {
  const storage = getStorage();
  if (!storage) return { raw: null, tasks: [] };
  let raw: string | null;
  try {
    raw = storage.getItem(UPLOAD_QUEUE_KEY);
  } catch {
    throw new Error('无法读取待同步队列，已保留原数据');
  }
  if (!raw) return { raw: null, tasks: [] };
  try {
    const parsed: unknown = JSON.parse(raw);
    const normalized = normalizeQueue(parsed);
    if (!Array.isArray(parsed) || normalized.length !== parsed.length) {
      throw new Error('invalid queue');
    }
    return { raw, tasks: normalized };
  } catch {
    throw new Error('待同步队列数据异常，已保留原数据，请先备份后处理');
  }
};

const clearLegacyQueueStorage = (): void => {
  const storage = getStorage();
  if (!storage) return;
  try {
    storage.removeItem(UPLOAD_QUEUE_KEY);
  } catch {
    // Best-effort cleanup after durable migration.
  }
};

const ensureLegacyMigrated = async (): Promise<void> => {
  if (legacyMigrationPromise) {
    await legacyMigrationPromise;
    return;
  }
  const run = async () => {
    const { raw, tasks } = readLegacyQueueForMigration();
    if (raw === null) return;
    if (tasks.length === 0) {
      clearLegacyQueueStorage();
      return;
    }

    if (!canUseIndexedDb()) {
      if (isDomRuntime()) {
        throw durableQueueStorageError();
      }
      for (const task of tasks) {
        if (!memoryTaskStore.has(task.id)) {
          memoryTaskStore.set(task.id, { ...task, revision: normalizeRevision(task) });
        }
      }
      clearLegacyQueueStorage();
      return;
    }

    const db = await openUploadQueueDb();
    try {
      const tx = db.transaction(UPLOAD_QUEUE_TASK_STORE_NAME, 'readwrite');
      const done = transactionComplete(tx);
      const store = tx.objectStore(UPLOAD_QUEUE_TASK_STORE_NAME);
      for (const task of tasks) {
        const existing = await requestToPromise(store.get(task.id));
        if (!existing) {
          store.put({ ...task, revision: normalizeRevision(task) });
        }
      }
      await done;
      clearLegacyQueueStorage();
    } finally {
      db.close();
    }
  };
  const promise = run().catch((error) => {
    legacyMigrationPromise = null;
    throw error;
  });
  legacyMigrationPromise = promise;
  await promise;
};

const listAllTasksFromStore = async (): Promise<PendingUploadTask[]> => {
  await ensureLegacyMigrated();
  if (!canUseIndexedDb()) {
    return Array.from(memoryTaskStore.values()).map((task) => ({ ...task }));
  }
  const db = await openUploadQueueDb();
  try {
    const tx = db.transaction(UPLOAD_QUEUE_TASK_STORE_NAME, 'readonly');
    const store = tx.objectStore(UPLOAD_QUEUE_TASK_STORE_NAME);
    const done = transactionComplete(tx);
    const rows = await requestToPromise(store.getAll());
    await done;
    return normalizeQueue(rows);
  } finally {
    db.close();
  }
};

const sortTasksNewestFirst = (tasks: PendingUploadTask[]): PendingUploadTask[] =>
  [...tasks].sort((left, right) => right.createdAt.localeCompare(left.createdAt));

const sortTasksOldestFirst = (tasks: PendingUploadTask[]): PendingUploadTask[] =>
  [...tasks].sort((left, right) => left.createdAt.localeCompare(right.createdAt));

const refreshCachedCount = (deviceUuid: string, deviceTasks: PendingUploadTask[]): void => {
  cachedCountByDevice.set(deviceUuid, deviceTasks.length);
};

const assertDurableStorageAvailable = (): void => {
  if (!canUseIndexedDb() && isDomRuntime()) {
    throw durableQueueStorageError();
  }
};

const commitTaskAndOptionalBlob = async (
  task: PendingUploadTask,
  blob?: { key: string; record: PendingUploadFileRecord },
  options?: { dedupLinkKey?: string },
): Promise<PendingUploadTask> => {
  assertDurableStorageAvailable();
  await ensureLegacyMigrated();

  const deviceUuid = task.deviceUuid ?? currentDeviceUuid();
  const nextTask: PendingUploadTask = { ...task, deviceUuid, revision: 1 };

  if (!canUseIndexedDb()) {
    if (injectedMemoryWriteFailure) {
      const err = injectedMemoryWriteFailure;
      injectedMemoryWriteFailure = null;
      throw err;
    }
    const existingTasks = Array.from(memoryTaskStore.values());
    if (options?.dedupLinkKey) {
      const dup = existingTasks.find(
        (item) =>
          isCurrentDeviceTask(item, deviceUuid) &&
          item.kind === 'link' &&
          getUserWebUrlIdentity(item.payload.url) === options.dedupLinkKey,
      );
      if (dup) return dup;
    }
    if (existingTasks.length >= MAX_PENDING_UPLOAD_TASKS) {
      throw new Error('待同步队列已满，请先联网同步或清理旧任务');
    }
    // Atomic snapshot for rollback safety in test runtime.
    memoryTaskStore.set(nextTask.id, nextTask);
    try {
      if (blob) {
        memoryBlobStore.set(blob.key, blob.record);
      }
    } catch (error) {
      memoryTaskStore.delete(nextTask.id);
      throw error;
    }
    const deviceCount = Array.from(memoryTaskStore.values()).filter((item) =>
      isCurrentDeviceTask(item, deviceUuid),
    ).length;
    notifyQueueChanged(deviceUuid, deviceCount);
    return nextTask;
  }

  let db: IDBDatabase;
  try {
    db = await openUploadQueueDb();
  } catch (error) {
    throw new LocalUploadStorageError('本机存储不可用，资料未加入待同步队列', { cause: error });
  }

  try {
    const storeNames = blob
      ? [UPLOAD_QUEUE_TASK_STORE_NAME, UPLOAD_QUEUE_FILE_STORE_NAME]
      : [UPLOAD_QUEUE_TASK_STORE_NAME];
    const tx = db.transaction(storeNames, 'readwrite');
    const done = transactionComplete(tx);
    const taskStore = tx.objectStore(UPLOAD_QUEUE_TASK_STORE_NAME);
    const allTasks = normalizeQueue(await requestToPromise(taskStore.getAll()));

    if (options?.dedupLinkKey) {
      const dup = allTasks.find(
        (item) =>
          isCurrentDeviceTask(item, deviceUuid) &&
          item.kind === 'link' &&
          getUserWebUrlIdentity(item.payload.url) === options.dedupLinkKey,
      );
      if (dup) {
        await done;
        const deviceTasks = allTasks.filter((item) => isCurrentDeviceTask(item, deviceUuid));
        refreshCachedCount(deviceUuid, deviceTasks);
        emitQueueListeners();
        return dup;
      }
    }

    if (allTasks.length >= MAX_PENDING_UPLOAD_TASKS) {
      tx.abort();
      await done.catch(() => undefined);
      throw new Error('待同步队列已满，请先联网同步或清理旧任务');
    }

    taskStore.put(nextTask);
    if (blob) {
      tx.objectStore(UPLOAD_QUEUE_FILE_STORE_NAME).put(blob.record, blob.key);
    }
    await done;

    const deviceCount =
      allTasks.filter((item) => isCurrentDeviceTask(item, deviceUuid)).length + 1;
    notifyQueueChanged(deviceUuid, deviceCount);
    return nextTask;
  } catch (error) {
    if (error instanceof Error && /队列已满/.test(error.message)) {
      throw error;
    }
    throw new LocalUploadStorageError('本机存储空间不足或不可写，资料未加入待同步队列', { cause: error });
  } finally {
    db.close();
  }
};

export const subscribeUploadQueueChange = (listener: () => void): (() => void) => {
  ensureCrossTabListeners();
  queueListeners.add(listener);
  return () => {
    queueListeners.delete(listener);
  };
};

export const hydrateUploadQueue = async (): Promise<PendingUploadTask[]> => {
  ensureCrossTabListeners();
  const deviceUuid = currentDeviceUuid();
  try {
    const tasks = sortTasksNewestFirst(
      (await listAllTasksFromStore()).filter((task) => isCurrentDeviceTask(task, deviceUuid)),
    );
    refreshCachedCount(deviceUuid, tasks);
    emitQueueListeners();
    return tasks;
  } catch {
    return [];
  }
};

export const readPendingUploads = async (): Promise<PendingUploadTask[]> => {
  const deviceUuid = currentDeviceUuid();
  try {
    const tasks = sortTasksNewestFirst(
      (await listAllTasksFromStore()).filter((task) => isCurrentDeviceTask(task, deviceUuid)),
    );
    refreshCachedCount(deviceUuid, tasks);
    return tasks;
  } catch {
    return [];
  }
};

export const readPendingUploadsForReplay = async (): Promise<PendingUploadTask[]> => {
  const tasks = await readPendingUploads();
  return sortTasksOldestFirst(tasks);
};

export const getPendingUploadCount = (): number => {
  const deviceUuid = currentDeviceUuid();
  const cached = cachedCountByDevice.get(deviceUuid);
  if (typeof cached === 'number') {
    return cached;
  }
  const storage = getStorage();
  if (!storage) return 0;
  try {
    const raw = storage.getItem(UPLOAD_QUEUE_KEY);
    if (!raw) return 0;
    return normalizeQueue(JSON.parse(raw)).filter((task) => isCurrentDeviceTask(task, deviceUuid)).length;
  } catch {
    return 0;
  }
};

export const enqueuePendingTextDraft = async ({
  documentPurpose,
  ...payload
}: {
  documentPurpose?: DocumentPurpose;
  title: string;
  raw_content: string;
}): Promise<PendingUploadTask> =>
  commitTaskAndOptionalBlob({
    id: createTaskId(),
    deviceUuid: currentDeviceUuid(),
    kind: 'text',
    documentPurpose,
    payload,
    createdAt: new Date().toISOString(),
    status: 'pending',
    revision: 1,
  });

export const enqueuePendingLinkImport = async (payload: {
  url: string;
  documentPurpose?: DocumentPurpose;
}): Promise<PendingUploadTask> => {
  const normalizedUrl = normalizeUserWebUrlInput(payload.url);
  const normalizedKey = getUserWebUrlIdentity(normalizedUrl);
  return commitTaskAndOptionalBlob(
    {
      id: createTaskId(),
      deviceUuid: currentDeviceUuid(),
      kind: 'link',
      documentPurpose: payload.documentPurpose,
      payload: { url: normalizedUrl },
      createdAt: new Date().toISOString(),
      status: 'pending',
      revision: 1,
    },
    undefined,
    { dedupLinkKey: normalizedKey },
  );
};

export const enqueuePendingFileUpload = async (
  file: File,
  documentPurpose?: DocumentPurpose,
): Promise<PendingUploadTask> => {
  const taskId = createTaskId();
  const blobKey = createBlobKey(taskId);
  return commitTaskAndOptionalBlob(
    {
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
      revision: 1,
    },
    {
      key: blobKey,
      record: {
        blob: file,
        name: file.name,
        type: file.type,
        lastModified: file.lastModified,
      },
    },
  );
};

export const enqueuePendingVoiceUpload = async (payload: {
  documentPurpose?: DocumentPurpose;
  file: File;
  durationSec: number;
  note: string;
}): Promise<PendingUploadTask> => {
  const taskId = createTaskId();
  const blobKey = createBlobKey(taskId);
  return commitTaskAndOptionalBlob(
    {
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
      revision: 1,
    },
    {
      key: blobKey,
      record: {
        blob: payload.file,
        name: payload.file.name,
        type: payload.file.type,
        lastModified: payload.file.lastModified,
      },
    },
  );
};

export const readPendingFileBlob = async (taskId: string): Promise<File | null> => {
  await ensureLegacyMigrated();
  const deviceUuid = currentDeviceUuid();

  if (!canUseIndexedDb()) {
    const task = memoryTaskStore.get(taskId);
    if (!task || !isCurrentDeviceTask(task, deviceUuid)) return null;
    if ((task.kind !== 'file' && task.kind !== 'voice') || !task.payload.blobKey) return null;
    const record = memoryBlobStore.get(task.payload.blobKey) ?? null;
    return record ? createFileFromRecord(record) : null;
  }

  try {
    const db = await openUploadQueueDb();
    try {
      const tx = db.transaction([UPLOAD_QUEUE_TASK_STORE_NAME, UPLOAD_QUEUE_FILE_STORE_NAME], 'readonly');
      const done = transactionComplete(tx);
      const rawTask = await requestToPromise(tx.objectStore(UPLOAD_QUEUE_TASK_STORE_NAME).get(taskId));
      const task = isValidPendingUploadTask(rawTask) ? rawTask : null;
      if (!task || !isCurrentDeviceTask(task, deviceUuid)) {
        await done;
        return null;
      }
      if ((task.kind !== 'file' && task.kind !== 'voice') || !task.payload.blobKey) {
        await done;
        return null;
      }
      const record = (await requestToPromise(
        tx.objectStore(UPLOAD_QUEUE_FILE_STORE_NAME).get(task.payload.blobKey),
      )) as PendingUploadFileRecord | undefined;
      await done;
      return record ? createFileFromRecord(record) : null;
    } finally {
      db.close();
    }
  } catch (error) {
    throw new LocalUploadStorageError('读取本机待上传文件失败，任务已保留等待重试', { cause: error });
  }
};

export const markPendingFileUploadAsProcessing = async (
  taskId: string,
  remote: {
    remoteTaskId: string;
    remoteDocId: string;
  },
  options?: UploadTaskExpectation,
): Promise<boolean> => {
  await ensureLegacyMigrated();
  const deviceUuid = currentDeviceUuid();

  if (!canUseIndexedDb()) {
    const task = memoryTaskStore.get(taskId);
    if (!task || !isCurrentDeviceTask(task, deviceUuid) || task.kind !== 'file') return false;
    if (!matchesExpectation(task, options)) return false;
    const oldBlobKey = task.payload.blobKey;
    memoryTaskStore.set(taskId, {
      ...task,
      status: 'processing',
      revision: normalizeRevision(task) + 1,
      payload: {
        ...task.payload,
        blobKey: null,
        remoteTaskId: remote.remoteTaskId,
        remoteDocId: remote.remoteDocId,
      },
    });
    if (oldBlobKey) {
      memoryBlobStore.delete(oldBlobKey);
    }
    notifyQueueChanged(deviceUuid);
    return true;
  }

  const db = await openUploadQueueDb();
  try {
    const tx = db.transaction([UPLOAD_QUEUE_TASK_STORE_NAME, UPLOAD_QUEUE_FILE_STORE_NAME], 'readwrite');
    const done = transactionComplete(tx);
    const taskStore = tx.objectStore(UPLOAD_QUEUE_TASK_STORE_NAME);
    const rawTask = await requestToPromise(taskStore.get(taskId));
    const task = isValidPendingUploadTask(rawTask) ? rawTask : null;
    if (!task || !isCurrentDeviceTask(task, deviceUuid) || task.kind !== 'file' || !matchesExpectation(task, options)) {
      await done;
      return false;
    }
    const oldBlobKey = task.payload.blobKey;
    taskStore.put({
      ...task,
      status: 'processing',
      revision: normalizeRevision(task) + 1,
      payload: {
        ...task.payload,
        blobKey: null,
        remoteTaskId: remote.remoteTaskId,
        remoteDocId: remote.remoteDocId,
      },
    });
    if (oldBlobKey) {
      tx.objectStore(UPLOAD_QUEUE_FILE_STORE_NAME).delete(oldBlobKey);
    }
    await done;
    notifyQueueChanged(deviceUuid);
    return true;
  } finally {
    db.close();
  }
};

export const markPendingVoiceUploadAsProcessing = async (
  taskId: string,
  remote: {
    remoteDocId: string;
  },
  options?: UploadTaskExpectation,
): Promise<boolean> => {
  await ensureLegacyMigrated();
  const deviceUuid = currentDeviceUuid();

  if (!canUseIndexedDb()) {
    const task = memoryTaskStore.get(taskId);
    if (!task || !isCurrentDeviceTask(task, deviceUuid) || task.kind !== 'voice') return false;
    if (!matchesExpectation(task, options)) return false;
    const oldBlobKey = task.payload.blobKey;
    memoryTaskStore.set(taskId, {
      ...task,
      status: 'processing',
      revision: normalizeRevision(task) + 1,
      payload: {
        ...task.payload,
        blobKey: null,
        remoteDocId: remote.remoteDocId,
      },
    });
    if (oldBlobKey) {
      memoryBlobStore.delete(oldBlobKey);
    }
    notifyQueueChanged(deviceUuid);
    return true;
  }

  const db = await openUploadQueueDb();
  try {
    const tx = db.transaction([UPLOAD_QUEUE_TASK_STORE_NAME, UPLOAD_QUEUE_FILE_STORE_NAME], 'readwrite');
    const done = transactionComplete(tx);
    const taskStore = tx.objectStore(UPLOAD_QUEUE_TASK_STORE_NAME);
    const rawTask = await requestToPromise(taskStore.get(taskId));
    const task = isValidPendingUploadTask(rawTask) ? rawTask : null;
    if (!task || !isCurrentDeviceTask(task, deviceUuid) || task.kind !== 'voice' || !matchesExpectation(task, options)) {
      await done;
      return false;
    }
    const oldBlobKey = task.payload.blobKey;
    taskStore.put({
      ...task,
      status: 'processing',
      revision: normalizeRevision(task) + 1,
      payload: {
        ...task.payload,
        blobKey: null,
        remoteDocId: remote.remoteDocId,
      },
    });
    if (oldBlobKey) {
      tx.objectStore(UPLOAD_QUEUE_FILE_STORE_NAME).delete(oldBlobKey);
    }
    await done;
    notifyQueueChanged(deviceUuid);
    return true;
  } finally {
    db.close();
  }
};

export const removePendingUploadById = async (
  taskId: string,
  options?: UploadTaskExpectation,
): Promise<boolean> => {
  await ensureLegacyMigrated();
  const deviceUuid = currentDeviceUuid();

  if (!canUseIndexedDb()) {
    const task = memoryTaskStore.get(taskId);
    if (!task || !isCurrentDeviceTask(task, deviceUuid)) return false;
    if (!matchesExpectation(task, options)) return false;
    memoryTaskStore.delete(taskId);
    clearTaskIdempotencyKey(taskId);
    if ((task.kind === 'file' || task.kind === 'voice') && task.payload.blobKey) {
      memoryBlobStore.delete(task.payload.blobKey);
    }
    const deviceCount = Array.from(memoryTaskStore.values()).filter((item) =>
      isCurrentDeviceTask(item, deviceUuid),
    ).length;
    notifyQueueChanged(deviceUuid, deviceCount);
    return true;
  }

  const db = await openUploadQueueDb();
  try {
    const tx = db.transaction([UPLOAD_QUEUE_TASK_STORE_NAME, UPLOAD_QUEUE_FILE_STORE_NAME], 'readwrite');
    const done = transactionComplete(tx);
    const taskStore = tx.objectStore(UPLOAD_QUEUE_TASK_STORE_NAME);
    const rawTask = await requestToPromise(taskStore.get(taskId));
    const task = isValidPendingUploadTask(rawTask) ? rawTask : null;
    if (!task || !isCurrentDeviceTask(task, deviceUuid) || !matchesExpectation(task, options)) {
      await done;
      return false;
    }
    taskStore.delete(taskId);
    if ((task.kind === 'file' || task.kind === 'voice') && task.payload.blobKey) {
      tx.objectStore(UPLOAD_QUEUE_FILE_STORE_NAME).delete(task.payload.blobKey);
    }
    const allTasks = normalizeQueue(await requestToPromise(taskStore.getAll()));
    await done;
    clearTaskIdempotencyKey(taskId);
    const deviceCount = allTasks.filter((item) => isCurrentDeviceTask(item, deviceUuid)).length;
    notifyQueueChanged(deviceUuid, deviceCount);
    return true;
  } finally {
    db.close();
  }
};

export const acquireUploadReplayLease = async (
  ownerId: string,
  ttlMs = 30_000,
): Promise<boolean> => {
  await ensureLegacyMigrated();
  const deviceUuid = currentDeviceUuid();
  const now = Date.now();
  const safeTtl = Math.max(1_000, ttlMs);

  if (!canUseIndexedDb()) {
    const existing = memoryLeaseStore.get(deviceUuid);
    if (existing && existing.ownerId !== ownerId && existing.expiresAt > now) {
      return false;
    }
    memoryLeaseStore.set(deviceUuid, { deviceUuid, ownerId, expiresAt: now + safeTtl });
    return true;
  }

  try {
    const db = await openUploadQueueDb();
    try {
      const tx = db.transaction(UPLOAD_QUEUE_LEASE_STORE_NAME, 'readwrite');
      const done = transactionComplete(tx);
      const store = tx.objectStore(UPLOAD_QUEUE_LEASE_STORE_NAME);
      const existing = (await requestToPromise(store.get(deviceUuid))) as ReplayLeaseRecord | undefined;
      if (existing && existing.ownerId !== ownerId && existing.expiresAt > now) {
        await done;
        return false;
      }
      store.put({ deviceUuid, ownerId, expiresAt: now + safeTtl });
      await done;
      return true;
    } finally {
      db.close();
    }
  } catch {
    return false;
  }
};

export const renewUploadReplayLease = async (
  ownerId: string,
  ttlMs = 30_000,
): Promise<boolean> => {
  const deviceUuid = currentDeviceUuid();
  const now = Date.now();
  const safeTtl = Math.max(1_000, ttlMs);

  if (!canUseIndexedDb()) {
    const existing = memoryLeaseStore.get(deviceUuid);
    if (!existing || existing.ownerId !== ownerId) return false;
    memoryLeaseStore.set(deviceUuid, { deviceUuid, ownerId, expiresAt: now + safeTtl });
    return true;
  }

  try {
    const db = await openUploadQueueDb();
    try {
      const tx = db.transaction(UPLOAD_QUEUE_LEASE_STORE_NAME, 'readwrite');
      const done = transactionComplete(tx);
      const store = tx.objectStore(UPLOAD_QUEUE_LEASE_STORE_NAME);
      const existing = (await requestToPromise(store.get(deviceUuid))) as ReplayLeaseRecord | undefined;
      if (!existing || existing.ownerId !== ownerId) {
        await done;
        return false;
      }
      store.put({ deviceUuid, ownerId, expiresAt: now + safeTtl });
      await done;
      return true;
    } finally {
      db.close();
    }
  } catch {
    return false;
  }
};

export const releaseUploadReplayLease = async (ownerId: string): Promise<void> => {
  const deviceUuid = currentDeviceUuid();

  if (!canUseIndexedDb()) {
    const existing = memoryLeaseStore.get(deviceUuid);
    if (existing && existing.ownerId === ownerId) {
      memoryLeaseStore.delete(deviceUuid);
    }
    return;
  }

  try {
    const db = await openUploadQueueDb();
    try {
      const tx = db.transaction(UPLOAD_QUEUE_LEASE_STORE_NAME, 'readwrite');
      const done = transactionComplete(tx);
      const store = tx.objectStore(UPLOAD_QUEUE_LEASE_STORE_NAME);
      const existing = (await requestToPromise(store.get(deviceUuid))) as ReplayLeaseRecord | undefined;
      if (existing && existing.ownerId === ownerId) {
        store.delete(deviceUuid);
      }
      await done;
    } finally {
      db.close();
    }
  } catch {
    // Non-fatal; lease expires automatically via TTL.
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

export const __injectUploadQueueWriteFailureForTests = (error: Error | null): void => {
  injectedMemoryWriteFailure = error;
};

export const __resetUploadQueueForTests = (): void => {
  if (broadcastChannel) {
    try {
      broadcastChannel.close();
    } catch {
      // Ignore test teardown errors.
    }
    broadcastChannel = null;
  }
  memoryBlobStore.clear();
  memoryTaskStore.clear();
  memoryLeaseStore.clear();
  cachedCountByDevice.clear();
  legacyMigrationPromise = null;
  injectedMemoryWriteFailure = null;
  const storage = getStorage();
  storage?.removeItem(UPLOAD_QUEUE_KEY);
  storage?.removeItem(UPLOAD_QUEUE_PING_KEY);
  storage?.removeItem(UPLOAD_QUEUE_REPLAY_SUMMARY_KEY);
};
