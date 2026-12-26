import assert from 'node:assert/strict';
import test from 'node:test';

import {
  __resetUploadQueueForTests,
  enqueuePendingFileUpload,
  enqueuePendingLinkImport,
  enqueuePendingTextDraft,
  enqueuePendingVoiceUpload,
  markPendingFileUploadAsProcessing,
  readLatestReplaySummary,
  readPendingFileBlob,
  readPendingUploads,
  removePendingUploadById,
  writeLatestReplaySummary,
} from './uploadQueue';

const createLocalStorageMock = () => {
  const store = new Map<string, string>();
  return {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, value);
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
    clear: () => {
      store.clear();
    },
  };
};

test.beforeEach(() => {
  const localStorage = createLocalStorageMock();
  (globalThis as { window?: unknown }).window = { localStorage };
  __resetUploadQueueForTests();
});

test('a corrupt persisted queue is preserved instead of overwritten by a new draft', () => {
  const storage = (globalThis as { window: { localStorage: Storage } }).window.localStorage;
  storage.setItem('readverse.offline.upload-queue.v1', '{broken-json');
  assert.throws(() => enqueuePendingTextDraft({ title: 'new', raw_content: 'draft' }), /数据异常/);
  assert.equal(storage.getItem('readverse.offline.upload-queue.v1'), '{broken-json');
  storage.removeItem('readverse.offline.upload-queue.v1');
});

test.afterEach(async () => {
  const tasks = readPendingUploads();
  for (const task of tasks) {
    await removePendingUploadById(task.id);
  }
  __resetUploadQueueForTests();
});

test('enqueuePendingFileUpload stores file metadata and blob for later replay', async () => {
  const file = new File(['hello offline'], 'paper.pdf', { type: 'application/pdf' });

  const task = await enqueuePendingFileUpload(file);
  const queued = readPendingUploads();
  const restored = await readPendingFileBlob(task.id);

  assert.equal(task.kind, 'file');
  assert.equal(task.status, 'pending');
  assert.equal(queued.length, 1);
  assert.equal(queued[0]?.kind, 'file');
  if (queued[0]?.kind === 'file') {
    assert.equal(queued[0].payload.name, 'paper.pdf');
  }
  assert.ok(restored);
  assert.equal(restored?.name, 'paper.pdf');
  assert.equal(await restored?.text(), 'hello offline');
});

test('markPendingFileUploadAsProcessing updates remote task info and clears local blob', async () => {
  const file = new File(['queue me'], 'slides.pptx', {
    type: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  });

  const task = await enqueuePendingFileUpload(file);
  await markPendingFileUploadAsProcessing(task.id, {
    remoteTaskId: 'remote-task-1',
    remoteDocId: 'remote-doc-1',
  });

  const queued = readPendingUploads();
  const restored = await readPendingFileBlob(task.id);

  assert.equal(queued[0]?.status, 'processing');
  assert.equal(queued[0]?.kind, 'file');
  if (queued[0]?.kind === 'file') {
    assert.equal(queued[0].payload.remoteTaskId, 'remote-task-1');
    assert.equal(queued[0].payload.remoteDocId, 'remote-doc-1');
    assert.equal(queued[0].payload.blobKey, null);
  }
  assert.equal(restored, null);
});

test('enqueuePendingLinkImport reuses existing task for the same url', () => {
  const first = enqueuePendingLinkImport({ url: 'www.baidu.com' });
  const second = enqueuePendingLinkImport({ url: 'https://www.baidu.com:443/' });
  const queued = readPendingUploads();

  assert.equal(first.id, second.id);
  assert.equal(queued.length, 1);
  assert.equal(queued[0]?.kind, 'link');
  if (queued[0]?.kind === 'link') {
    assert.equal(queued[0].payload.url, 'https://www.baidu.com/');
  }
});

test('offline text is not reported queued when local storage rejects the write', () => {
  (globalThis as { window?: unknown }).window = {
    localStorage: {
      getItem: () => null,
      setItem: () => { throw new Error('quota exceeded'); },
      removeItem: () => undefined,
    },
  };
  assert.throws(
    () => enqueuePendingTextDraft({ title: '草稿', raw_content: '不能丢失的内容' }),
    /未加入待同步队列/,
  );
  assert.equal(readPendingUploads().length, 0);
});

test('full queue rejects a new task without silently dropping the oldest', () => {
  const first = enqueuePendingTextDraft({ title: 'first', raw_content: 'first' });
  for (let index = 1; index < 100; index += 1) {
    enqueuePendingTextDraft({ title: `item-${index}`, raw_content: 'content' });
  }
  assert.throws(
    () => enqueuePendingTextDraft({ title: 'overflow', raw_content: 'overflow' }),
    /队列已满/,
  );
  const tasks = readPendingUploads();
  assert.equal(tasks.length, 100);
  assert.ok(tasks.some((task) => task.id === first.id));
});

test('writeLatestReplaySummary persists per-item replay results', () => {
  writeLatestReplaySummary({
    updatedAt: '2026-04-15T10:00:00.000Z',
    successCount: 2,
    failedCount: 1,
    processingCount: 1,
    items: [
      {
        taskId: 'task-text',
        kind: 'text',
        label: '离线文本速记',
        outcome: 'success',
        message: '已同步',
      },
      {
        taskId: 'task-file',
        kind: 'file',
        label: 'paper.pdf',
        outcome: 'processing',
        message: '已上传，正在解析',
      },
    ],
  });

  const summary = readLatestReplaySummary();

  assert.ok(summary);
  assert.equal(summary?.successCount, 2);
  assert.equal(summary?.processingCount, 1);
  assert.equal(summary?.items[1]?.label, 'paper.pdf');
});

test('browser without IndexedDB rejects file queueing instead of claiming durable storage', async () => {
  Object.defineProperty(globalThis, 'document', { configurable: true, value: {} });
  const originalIndexedDb = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB');
  Reflect.deleteProperty(globalThis, 'indexedDB');
  try {
    await assert.rejects(
      enqueuePendingFileUpload(new File(['no idb'], 'no-idb.pdf', { type: 'application/pdf' })),
      /当前浏览器不支持持久化本地队列存储/,
    );
  } finally {
    if (originalIndexedDb) Object.defineProperty(globalThis, 'indexedDB', originalIndexedDb);
    else Reflect.deleteProperty(globalThis, 'indexedDB');
    Reflect.deleteProperty(globalThis, 'document');
  }
});

test('upload queue reads and updates only the current device while preserving other entries', () => {
  const storage = (globalThis as { window: { localStorage: Storage } }).window.localStorage;
  storage.setItem('readverse_device_uuid', '11111111-1111-4111-8111-111111111111');
  storage.setItem('readverse.offline.upload-queue.v1', JSON.stringify([
    {
      id: 'current',
      deviceUuid: '11111111-1111-4111-8111-111111111111',
      kind: 'text',
      payload: { title: 'current', raw_content: 'current' },
      createdAt: '2026-12-26T00:00:00Z',
      status: 'pending',
    },
    {
      id: 'other',
      deviceUuid: '22222222-2222-4222-8222-222222222222',
      kind: 'text',
      payload: { title: 'other', raw_content: 'other' },
      createdAt: '2026-12-26T00:00:01Z',
      status: 'pending',
    },
  ]));

  assert.deepEqual(readPendingUploads().map((task) => task.id), ['current']);
  return removePendingUploadById('current').then(() => {
    const persisted = JSON.parse(storage.getItem('readverse.offline.upload-queue.v1') || '[]') as Array<{ id: string }>;
    assert.deepEqual(persisted.map((task) => task.id), ['other']);
  });
});

test('queued document purpose survives storage for all four upload kinds', async () => {
  enqueuePendingTextDraft({ title: 'text', raw_content: 'draft', documentPurpose: 'record' });
  enqueuePendingLinkImport({ url: 'https://example.com/article', documentPurpose: 'study' });
  await enqueuePendingFileUpload(new File(['doc'], 'doc.pdf'), 'record');
  await enqueuePendingVoiceUpload({
    file: new File(['audio'], 'voice.wav'), durationSec: 2, note: '', documentPurpose: 'study',
  });
  assert.deepEqual(Object.fromEntries(readPendingUploads().map((task) => [task.kind, task.documentPurpose])),
    { text: 'record', link: 'study', file: 'record', voice: 'study' });
});
