import assert from 'node:assert/strict';
import test from 'node:test';

import type { DocumentItem } from '../types/document';
import type { Filing } from './folders';
import {
  __clearReaderAnnotationsCacheForTests,
  __resetReaderAnnotationsForTests,
  addReaderAnnotation,
  formatAnnotationSourceLabel,
  listReadingMemories,
} from '../offline/readerAnnotations';
import {
  __resetTerminologyStoreForTests,
  upsertConfirmedTerm,
} from '../offline/terminologyStore';
import {
  clearShelfSearchCache,
  matchMemories,
  runShelfSemanticSearch,
} from './libraryLookup';
import { MAX_SHARE_FILE_BYTES } from './shareFile';
import {
  buildStandaloneExcerptInput,
  buildTempViewLookupOptions,
  createWebTempReadingSession,
  formatByteSize,
  isImageMime,
  isPdfMime,
} from './tempReadingBridge';

const DEVICE_UUID = '22222222-2222-4222-8222-222222222222';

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
  (globalThis as { window?: unknown }).window = { localStorage: createLocalStorageMock() };
  clearShelfSearchCache();
  __resetTerminologyStoreForTests(DEVICE_UUID);
  __resetReaderAnnotationsForTests();
});

test.afterEach(() => {
  clearShelfSearchCache();
  __resetTerminologyStoreForTests(DEVICE_UUID);
  __resetReaderAnnotationsForTests();
});

test('MIME 判断与体积格式化辅助函数', () => {
  assert.equal(isPdfMime('application/pdf'), true);
  assert.equal(isPdfMime('application/x-pdf; charset=binary'), true);
  assert.equal(isPdfMime('image/png'), false);
  assert.equal(isImageMime('image/png'), true);
  assert.equal(isImageMime('application/pdf'), false);
  assert.equal(formatByteSize(0), '0 B');
  assert.equal(formatByteSize(512), '512 B');
  assert.equal(formatByteSize(2048), '2.0 KB');
  assert.equal(formatByteSize(2 * 1024 * 1024), '2.00 MB');
});

test('buildTempViewLookupOptions 强制 allowCloud 为 false（契约 3 铁律）', () => {
  const unsafe = {
    docs: [],
    filing: { folders: [], locations: {} },
    query: 'PEFT',
    mode: 'combined' as const,
    tab: '全部',
    scopeMode: 'all' as const,
    deviceUuid: DEVICE_UUID,
    allowCloud: true,
  };
  const guarded = buildTempViewLookupOptions(unsafe);
  assert.equal(guarded.allowCloud, false);
});

test('旗舰闭环：临时打开 PDF → 查本机旧讲义零云端外发 → 只存这一句 → 关闭刷新可找回（原件未保存）', async () => {
  const docs: DocumentItem[] = [
    {
      id: 'lecture-peft',
      device_uuid: DEVICE_UUID,
      title: '中文深度学习讲义',
      raw_content: '参数高效微调旨在减少训练参数量，同时保持下游任务效果。',
      content_preview: '参数高效微调旨在减少训练参数量。',
      parse_status: 'ready',
      quality_status: 'ready',
      rag_status: 'ready',
      created_at: '2026-12-20T00:00:00Z',
    },
  ];
  const filing: Filing = { folders: [], locations: {} };
  upsertConfirmedTerm(
    { left: 'PEFT', right: '参数高效微调', sourceDocId: 'lecture-peft' },
    DEVICE_UUID,
  );

  let cloudCalls = 0;
  const searchResult = await runShelfSemanticSearch(
    buildTempViewLookupOptions({
      docs,
      filing,
      query: 'PEFT',
      mode: 'combined',
      tab: '全部',
      scopeMode: 'all',
      deviceUuid: DEVICE_UUID,
      deps: {
        isLocalEmbeddingAvailable: () => false,
        retrieveLocalRag: () => [],
        fetchCloudRag: async () => {
          cloudCalls += 1;
          return { hits: [] };
        },
      },
    }),
  );

  assert.equal(cloudCalls, 0);
  assert.equal(searchResult.cloudQueried, false);
  assert.equal(searchResult.groups.length, 1);
  assert.equal(searchResult.groups[0].docId, 'lecture-peft');
  assert.equal(searchResult.groups[0].primaryHit.matchType, 'confirmed_term');

  const tempPdf = new File([new Uint8Array([37, 80, 68, 70])], 'teacher-peft.pdf', {
    type: 'application/pdf',
  });
  const session = await createWebTempReadingSession(tempPdf, 'temp_view');
  assert.equal(session.openMode, 'temp_view');
  assert.equal(session.fileName, 'teacher-peft.pdf');
  assert.ok(session.contentHash.startsWith('sha256:') || session.contentHash.startsWith('fnv1a:'));

  const saved = addReaderAnnotation(
    buildStandaloneExcerptInput(
      {
        selectedText: 'PEFT freezes most pretrained parameters.',
        pageIndex: 2,
        fileName: 'teacher-peft.pdf',
      },
      session,
      '只需微调少量参数',
    ),
  );
  assert.ok(saved);
  assert.equal(saved.sourceUnarchived, true);
  assert.equal(saved.docId, '');

  // 模拟关闭临时原件并刷新页面
  __clearReaderAnnotationsCacheForTests();
  const memories = listReadingMemories(new Set());
  assert.equal(memories.length, 1);
  assert.equal(formatAnnotationSourceLabel(memories[0], new Map()), '原件未保存');
  assert.equal(matchMemories(memories, new Map(), 'teacher-peft.pdf').length, 1);
  assert.equal(matchMemories(memories, new Map(), 'PEFT').length, 1);
});

test('createWebTempReadingSession 拒收空文件、超限与不支持类型', async () => {
  await assert.rejects(
    createWebTempReadingSession(new File([], 'empty.pdf', { type: 'application/pdf' })),
    /empty/,
  );
  await assert.rejects(
    createWebTempReadingSession(new File([new Uint8Array([1, 2, 3])], 'clip.mp4', { type: 'video/mp4' })),
    /unsupported/,
  );
  const oversize = new File([new Uint8Array(MAX_SHARE_FILE_BYTES + 1)], 'huge.pdf', {
    type: 'application/pdf',
  });
  await assert.rejects(createWebTempReadingSession(oversize), /oversize/);
});
