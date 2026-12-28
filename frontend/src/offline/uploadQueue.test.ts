import assert from 'node:assert/strict';
import test from 'node:test';

import {
  __injectUploadQueueWriteFailureForTests,
  __resetUploadQueueForTests,
  acquireUploadReplayLease,
  enqueuePendingFileUpload,
  enqueuePendingLinkImport,
  enqueuePendingTextDraft,
  enqueuePendingVoiceUpload,
  getPendingUploadCount,
  markPendingFileUploadAsProcessing,
  readLatestReplaySummary,
  readPendingFileBlob,
  readPendingUploads,
  releaseUploadReplayLease,
  removePendingUploadById,
  renewUploadReplayLease,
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

test.afterEach(async () => {
  __injectUploadQueueWriteFailureForTests(null);
  const tasks = await readPendingUploads();
  for (const task of tasks) {
    await removePendingUploadById(task.id);
  }
  __resetUploadQueueForTests();
});

test('a corrupt legacy queue is preserved instead of overwritten by a new draft', async () => {
  const storage = (globalThis as { window: { localStorage: Storage } }).window.localStorage;
  storage.setItem('readverse.offline.upload-queue.v1', '{broken-json');
  await assert.rejects(() => enqueuePendingTextDraft({ title: 'new', raw_content: 'draft' }), /数据异常/);
  assert.equal(storage.getItem('readverse.offline.upload-queue.v1'), '{broken-json');
  storage.removeItem('readverse.offline.upload-queue.v1');
});

test('enqueuePendingFileUpload stores file metadata and blob for later replay', async () => {
  const file = new File(['hello offline'], 'paper.pdf', { type: 'application/pdf' });

  const task = await enqueuePendingFileUpload(file);
  const queued = await readPendingUploads();
  const restored = await readPendingFileBlob(task.id);

  assert.equal(task.kind, 'file');
  assert.equal(task.status, 'pending');
  assert.equal(task.revision, 1);
  assert.equal(queued.length, 1);
  assert.equal(getPendingUploadCount(), 1);
  assert.equal(queued[0]?.kind, 'file');
  if (queued[0]?.kind === 'file') {
    assert.equal(queued[0].payload.name, 'paper.pdf');
  }
  assert.ok(restored);
  assert.equal(restored?.name, 'paper.pdf');
  assert.equal(await restored?.text(), 'hello offline');
});

test('markPendingFileUploadAsProcessing bumps revision, updates remote task info, and clears local blob', async () => {
  const file = new File(['queue me'], 'slides.pptx', {
    type: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  });

  const task = await enqueuePendingFileUpload(file);
  const updated = await markPendingFileUploadAsProcessing(
    task.id,
    {
      remoteTaskId: 'remote-task-1',
      remoteDocId: 'remote-doc-1',
    },
    { expectedRevision: 1, expectedStatus: 'pending' },
  );
  assert.equal(updated, true);

  const queued = await readPendingUploads();
  const restored = await readPendingFileBlob(task.id);

  assert.equal(queued[0]?.status, 'processing');
  assert.equal(queued[0]?.revision, 2);
  assert.equal(queued[0]?.kind, 'file');
  if (queued[0]?.kind === 'file') {
    assert.equal(queued[0].payload.remoteTaskId, 'remote-task-1');
    assert.equal(queued[0].payload.remoteDocId, 'remote-doc-1');
    assert.equal(queued[0].payload.blobKey, null);
  }
  assert.equal(restored, null);
});

test('stale revision or status delete is rejected so concurrent replay cannot drop processing task', async () => {
  const file = new File(['important'], 'report.pdf', { type: 'application/pdf' });
  const task = await enqueuePendingFileUpload(file);

  assert.equal(
    await markPendingFileUploadAsProcessing(task.id, { remoteTaskId: 't1', remoteDocId: 'd1' }, { expectedRevision: 1 }),
    true,
  );
  assert.equal(
    await removePendingUploadById(task.id, { expectedRevision: 1, expectedStatus: 'pending' }),
    false,
  );
  assert.equal((await readPendingUploads()).length, 1);

  assert.equal(
    await removePendingUploadById(task.id, { expectedRevision: 2, expectedStatus: 'processing' }),
    true,
  );
  assert.equal((await readPendingUploads()).length, 0);
});

test('concurrent multi-tab enqueues do not lose any tasks', async () => {
  const results = await Promise.all(
    Array.from({ length: 12 }, (_, index) =>
      enqueuePendingTextDraft({ title: `tab-${index}`, raw_content: `body-${index}` }),
    ),
  );
  const queued = await readPendingUploads();
  assert.equal(new Set(results.map((item) => item.id)).size, 12);
  assert.equal(queued.length, 12);
  assert.equal(getPendingUploadCount(), 12);
});

test('replay lease enforces mutual exclusion, renewal, and release', async () => {
  assert.equal(await acquireUploadReplayLease('tab-a', 10_000), true);
  assert.equal(await acquireUploadReplayLease('tab-b', 10_000), false);
  assert.equal(await renewUploadReplayLease('tab-b', 10_000), false);
  assert.equal(await renewUploadReplayLease('tab-a', 20_000), true);
  await releaseUploadReplayLease('tab-b');
  assert.equal(await acquireUploadReplayLease('tab-b', 10_000), false);
  await releaseUploadReplayLease('tab-a');
  assert.equal(await acquireUploadReplayLease('tab-b', 10_000), true);
  await releaseUploadReplayLease('tab-b');
});

test('enqueuePendingLinkImport reuses existing task for the same url', async () => {
  const first = await enqueuePendingLinkImport({ url: 'www.baidu.com' });
  const second = await enqueuePendingLinkImport({ url: 'https://www.baidu.com:443/' });
  const queued = await readPendingUploads();

  assert.equal(first.id, second.id);
  assert.equal(queued.length, 1);
  assert.equal(queued[0]?.kind, 'link');
  if (queued[0]?.kind === 'link') {
    assert.equal(queued[0].payload.url, 'https://www.baidu.com/');
  }
});

test('offline write failure leaves queue and count unchanged', async () => {
  __injectUploadQueueWriteFailureForTests(new Error('quota exceeded'));
  await assert.rejects(
    () => enqueuePendingTextDraft({ title: '草稿', raw_content: '不能丢失的内容' }),
    /quota exceeded/,
  );
  assert.equal((await readPendingUploads()).length, 0);
  assert.equal(getPendingUploadCount(), 0);
});

test('full queue rejects a new task without silently dropping the oldest', async () => {
  const first = await enqueuePendingTextDraft({ title: 'first', raw_content: 'first' });
  for (let index = 1; index < 100; index += 1) {
    await enqueuePendingTextDraft({ title: `item-${index}`, raw_content: 'content' });
  }
  await assert.rejects(
    () => enqueuePendingTextDraft({ title: 'overflow', raw_content: 'overflow' }),
    /队列已满/,
  );
  const tasks = await readPendingUploads();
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

test('legacy localStorage queue migrates cleanly while isolating devices and preserving other entries', async () => {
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

  const currentTasks = await readPendingUploads();
  assert.deepEqual(currentTasks.map((task) => task.id), ['current']);
  assert.equal(storage.getItem('readverse.offline.upload-queue.v1'), null);

  await removePendingUploadById('current');
  assert.deepEqual(await readPendingUploads(), []);

  storage.setItem('readverse_device_uuid', '22222222-2222-4222-8222-222222222222');
  assert.deepEqual((await readPendingUploads()).map((task) => task.id), ['other']);
});

test('queued document purpose survives storage for all four upload kinds', async () => {
  await enqueuePendingTextDraft({ title: 'text', raw_content: 'draft', documentPurpose: 'record' });
  await enqueuePendingLinkImport({ url: 'https://example.com/article', documentPurpose: 'study' });
  await enqueuePendingFileUpload(new File(['doc'], 'doc.pdf'), 'record');
  await enqueuePendingVoiceUpload({
    file: new File(['audio'], 'voice.wav'), durationSec: 2, note: '', documentPurpose: 'study',
  });
  assert.deepEqual(
    Object.fromEntries((await readPendingUploads()).map((task) => [task.kind, task.documentPurpose])),
    { text: 'record', link: 'study', file: 'record', voice: 'study' },
  );
});
