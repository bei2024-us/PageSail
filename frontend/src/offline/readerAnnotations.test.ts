import assert from 'node:assert/strict';
import test from 'node:test';

import {
  __clearReaderAnnotationsCacheForTests,
  __resetReaderAnnotationsForTests,
  UNARCHIVED_SOURCE_LABEL,
  addReaderAnnotation, attachMemorySource, listReadingMemories,
  countReaderAnnotations,
  formatAnnotationSourceLabel,
  isReaderAnnotationLimitReached,
  isUnarchivedAnnotation,
  listReaderAnnotationsByDoc,
  listStandaloneExcerpts,
  removeReaderAnnotation,
  removeReaderAnnotationsByDoc,
} from './readerAnnotations';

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
  __resetReaderAnnotationsForTests();
});

test.afterEach(() => {
  __resetReaderAnnotationsForTests();
});

test('高亮批注按文档与段落保存并可读回', () => {
  const created = addReaderAnnotation({
    docId: 'doc-1',
    paragraphId: 'rvp-stable1',
    paragraphIndex: 3,
    paragraphPreview: '量化是端侧部署的关键手段，可降低内存占用。',
    kind: 'highlight',
    selectedText: '量化是端侧部署的关键手段',
  });
  assert.ok(created);

  const list = listReaderAnnotationsByDoc('doc-1');
  assert.equal(list.length, 1);
  assert.equal(list[0].paragraphIndex, 3);
  assert.equal(list[0].paragraphId, 'rvp-stable1');
  assert.equal(list[0].paragraphPreview, '量化是端侧部署的关键手段，可降低内存占用。');
  assert.equal(list[0].kind, 'highlight');
  assert.equal(list[0].selectedText, '量化是端侧部署的关键手段');
  assert.deepEqual(listReaderAnnotationsByDoc('doc-other'), []);
});

test('一句话笔记与 QA 摘录关联文章与段落', () => {
  addReaderAnnotation({
    docId: 'doc-1',
    paragraphIndex: 2,
    kind: 'note',
    selectedText: '原文片段',
    note: '这一段解释了回退路径',
  });
  addReaderAnnotation({
    docId: 'doc-1',
    paragraphIndex: 5,
    kind: 'qa_excerpt',
    question: '什么是弱打扰提示？',
    note: '弱打扰提示通过低对比度波浪线减少认知负荷……',
  });

  const list = listReaderAnnotationsByDoc('doc-1');
  assert.equal(list.length, 2);
  assert.equal(list[0].kind, 'note');
  assert.equal(list[0].note, '这一段解释了回退路径');
  assert.equal(list[1].kind, 'qa_excerpt');
  assert.equal(list[1].question, '什么是弱打扰提示？');
  assert.equal(list[1].paragraphIndex, 5);
});

test('缺少必要内容的批注被拒绝', () => {
  assert.equal(
    addReaderAnnotation({ docId: 'doc-1', paragraphIndex: 0, kind: 'highlight' }),
    null,
  );
  assert.equal(
    addReaderAnnotation({ docId: 'doc-1', paragraphIndex: 0, kind: 'note', selectedText: 'x' }),
    null,
  );
  assert.equal(
    addReaderAnnotation({ docId: '', paragraphIndex: 0, kind: 'note', note: 'y' }),
    null,
  );
  assert.equal(countReaderAnnotations(), 0);
});

test('删除批注后刷新读取不再存在', () => {
  const created = addReaderAnnotation({
    docId: 'doc-1',
    paragraphIndex: 1,
    kind: 'highlight',
    selectedText: '片段',
  });
  assert.ok(created);
  removeReaderAnnotation(created.id);
  assert.deepEqual(listReaderAnnotationsByDoc('doc-1'), []);
});

test('permanent document deletion removes only that document annotations', () => {
  addReaderAnnotation({ docId: 'doc-1', paragraphIndex: 0, kind: 'note', note: 'delete me' });
  addReaderAnnotation({ docId: 'doc-2', paragraphIndex: 0, kind: 'note', note: 'keep me' });
  removeReaderAnnotationsByDoc('doc-1');
  assert.equal(countReaderAnnotations('doc-1'), 0);
  assert.equal(countReaderAnnotations('doc-2'), 1);
});

test('列表按段落序排序且损坏数据被过滤', () => {
  addReaderAnnotation({ docId: 'doc-1', paragraphIndex: 7, kind: 'note', note: 'b' });
  addReaderAnnotation({ docId: 'doc-1', paragraphIndex: 2, kind: 'note', note: 'a' });

  const list = listReaderAnnotationsByDoc('doc-1');
  assert.deepEqual(
    list.map((item) => item.paragraphIndex),
    [2, 7],
  );

  const windowRef = (globalThis as { window?: { localStorage: Storage } }).window!;
  // 写入损坏 JSON 后读取应回退为空，不抛错
  const scopedKey = `readverse.offline.reader-annotations.v1:${windowRef.localStorage.getItem('readverse_device_uuid')}`;
  windowRef.localStorage.setItem(scopedKey, '{broken');
  assert.doesNotThrow(() => listReaderAnnotationsByDoc('doc-1'));
});

test('超长文本被钳制到上限', () => {
  const created = addReaderAnnotation({
    docId: 'doc-1',
    paragraphIndex: 0,
    kind: 'note',
    note: '长'.repeat(1000),
  });
  assert.ok(created);
  assert.equal(created.note.length, 600);
});

test('clampText 按码点截断，不在边界切断 emoji（WF-Q4）', () => {
  // 599 个 BMP 字符 + 1 个 emoji（代理对，占 2 码元）→ 共 600 码点，应完整保留 emoji，不切出半个乱码。
  const created = addReaderAnnotation({
    docId: 'doc-emoji',
    paragraphIndex: 0,
    kind: 'note',
    note: '字'.repeat(599) + '😀',
  });
  assert.ok(created);
  assert.equal(Array.from(created.note).length, 600);
  assert.ok(created.note.endsWith('😀'));
});

test('localStorage 写满时 addReaderAnnotation 返回 null 且不持久化（WD-Q1）', () => {
  const store = new Map<string, string>();
  (globalThis as { window?: unknown }).window = {
    localStorage: {
      getItem: (key: string) => store.get(key) ?? null,
      // 仅对批注 key 模拟配额已满；device_uuid 等其它写入仍正常。
      setItem: (key: string, value: string) => {
        if (key.includes('reader-annotations')) {
          throw new Error('QuotaExceededError');
        }
        store.set(key, value);
      },
      removeItem: (key: string) => store.delete(key),
      clear: () => store.clear(),
    },
  };

  const result = addReaderAnnotation({
    docId: 'doc-quota',
    paragraphIndex: 0,
    kind: 'highlight',
    selectedText: '存储写满时不应伪装保存成功',
  });

  assert.equal(result, null);
  assert.deepEqual(listReaderAnnotationsByDoc('doc-quota'), []);
});

test('isReaderAnnotationLimitReached 未达上限时为 false（WD-Q4）', () => {
  assert.equal(isReaderAnnotationLimitReached('doc-empty'), false);
  addReaderAnnotation({
    docId: 'doc-lim',
    paragraphIndex: 0,
    kind: 'highlight',
    selectedText: '一条高亮',
  });
  assert.equal(isReaderAnnotationLimitReached('doc-lim'), false);
});

test('解析结果按 raw 缓存：raw 未变时不重复 JSON.parse（WE-Q3）', () => {
  addReaderAnnotation({ docId: 'doc-cache', paragraphIndex: 0, kind: 'note', note: 'x' });
  // addReaderAnnotation 内部 writeState 已用新 raw/state 预热缓存。
  const originalParse = JSON.parse;
  let parseCalls = 0;
  JSON.parse = ((text: string) => {
    parseCalls += 1;
    return originalParse(text);
  }) as typeof JSON.parse;
  try {
    listReaderAnnotationsByDoc('doc-cache');
    countReaderAnnotations('doc-cache');
    listReaderAnnotationsByDoc('doc-cache');
  } finally {
    JSON.parse = originalParse;
  }
  // 三次读，localStorage 内容未变 → 命中缓存，零解析。
  assert.equal(parseCalls, 0);
});

test('外部写入（模拟另一标签页）使缓存失效，读到最新数据（WE-Q3 跨标签页安全）', () => {
  addReaderAnnotation({ docId: 'doc-x', paragraphIndex: 0, kind: 'note', note: 'a' });
  assert.equal(countReaderAnnotations('doc-x'), 1); // 预热缓存

  const windowRef = (globalThis as { window?: { localStorage: Storage } }).window!;
  const deviceUuid = windowRef.localStorage.getItem('readverse_device_uuid');
  const scopedKey = `readverse.offline.reader-annotations.v1:${deviceUuid}`;
  const isoNow = new Date().toISOString();
  windowRef.localStorage.setItem(
    scopedKey,
    JSON.stringify({
      deviceUuid,
      annotations: [
        { id: 'ext-1', docId: 'doc-x', paragraphIndex: 1, kind: 'note', note: 'b', selectedText: '', question: '', createdAt: isoNow },
        { id: 'ext-2', docId: 'doc-x', paragraphIndex: 4, kind: 'note', note: 'c', selectedText: '', question: '', createdAt: isoNow },
      ],
    }),
  );
  // 缓存以 raw 为键 → 外部改写后自动失效，读到外部写入的 2 条而非旧缓存的 1 条。
  assert.equal(countReaderAnnotations('doc-x'), 2);
  assert.deepEqual(
    listReaderAnnotationsByDoc('doc-x').map((item) => item.paragraphIndex),
    [1, 4],
  );
});

test('旧批注记录缺少稳定段落字段时仍兼容读取', () => {
  const windowRef = (globalThis as { window?: { localStorage: Storage } }).window!;
  const deviceUuid = windowRef.localStorage.getItem('readverse_device_uuid');
  const scopedKey = `readverse.offline.reader-annotations.v1:${deviceUuid}`;
  const isoNow = new Date().toISOString();
  windowRef.localStorage.setItem(
    scopedKey,
    JSON.stringify({
      deviceUuid,
      annotations: [
        {
          id: 'legacy-1',
          docId: 'doc-legacy',
          paragraphIndex: 2,
          kind: 'highlight',
          selectedText: '旧批注片段',
          note: '',
          question: '',
          createdAt: isoNow,
        },
      ],
    }),
  );

  const list = listReaderAnnotationsByDoc('doc-legacy');
  assert.equal(list.length, 1);
  assert.equal(list[0].paragraphId, null);
  assert.equal(list[0].paragraphPreview, '');
  assert.equal(list[0].paragraphIndex, 2);
});

test('联想保留问题、选区、来源和原句，删除当前文档后清除', () => {
  const input = {
    docId: 'exercise', paragraphIndex: 1, paragraphId: 'p2', kind: 'recall' as const,
    selectedText: '传统文化', question: '以前的英文例句？', note: 'Traditional culture matters.',
    sourceDocId: 'notes', sourceTitle: '英语写作',
  };
  assert.equal(addReaderAnnotation({ ...input, sourceDocId: '' }), null);
  const saved = addReaderAnnotation(input);
  assert.ok(saved);
  assert.deepEqual(listReaderAnnotationsByDoc('exercise'), [saved]);
  removeReaderAnnotationsByDoc('exercise');
  assert.equal(countReaderAnnotations(), 0);
});

test('从待查问题补连原文，保留问题和最初的想法，隐藏的起点不出现', () => {
  const item = addReaderAnnotation({kind:'qa_excerpt',docId:'one',paragraphId:'para',paragraphIndex:0,
    paragraphPreview:'具体的事',question:'怎么写？',note:'记录细节'});
  assert.ok(item);
  const source = {docId:'two',title:'课堂',excerpt:'第一只粽子留给谁'};
  assert.equal(attachMemorySource(item.id,{...source,docId:'one'}),false);
  assert.ok(attachMemorySource(item.id,source));
  assert.equal(attachMemorySource(item.id,source),false);
  assert.deepEqual(listReadingMemories(new Set(['two'])),[]);
  const [linked] = listReadingMemories(new Set(['one']));
  assert.equal(linked.originalIdea,'记录细节');
  assert.equal(linked.note,source.excerpt);
  assert.equal(linked.question,'怎么写？');
  assert.equal(linked.sourceDocId,'two');
});

test('独立摘录（原件未保存）支持空 docId 与来源元数据，刷新后仍可在 listReadingMemories 查回', () => {
  const provenance = {
    fileName: 'teacher-peft-paper.pdf',
    pageIndex: 3,
    section: '2.1 Parameter-Efficient Fine-Tuning',
    contentHash: 'sha256:abc123def456',
  };

  const highlight = addReaderAnnotation({
    docId: '',
    paragraphIndex: 0,
    kind: 'highlight',
    sourceUnarchived: true,
    sourceProvenance: provenance,
    selectedText: 'PEFT freezes most pretrained parameters.',
  });
  const note = addReaderAnnotation({
    paragraphIndex: 1,
    kind: 'note',
    sourceUnarchived: true,
    sourceProvenance: provenance,
    selectedText: 'PEFT reduces memory footprint.',
    note: '核心优势是降低显存开销',
  });
  const qa = addReaderAnnotation({
    docId: '',
    paragraphIndex: 2,
    kind: 'qa_excerpt',
    sourceUnarchived: true,
    sourceProvenance: { ...provenance, pageIndex: null },
    question: '为什么不微调全部参数？',
    note: '仅更新少量适配器参数即可接近全量微调效果。',
  });

  assert.ok(highlight && note && qa);
  assert.equal(isUnarchivedAnnotation(highlight), true);
  assert.equal(highlight.docId, '');
  assert.deepEqual(highlight.sourceProvenance, provenance);
  assert.equal(qa.sourceProvenance?.pageIndex, null);
  assert.equal(formatAnnotationSourceLabel(highlight, new Map()), UNARCHIVED_SOURCE_LABEL);
  assert.equal(formatAnnotationSourceLabel(highlight, new Map([['', '不应匹配']])), '原件未保存');

  // 模拟关闭/刷新页面：清空内存解析缓存，仅保留 localStorage
  __clearReaderAnnotationsCacheForTests();

  const memories = listReadingMemories(new Set());
  assert.equal(memories.length, 3);
  assert.ok(memories.every((item) => item.sourceUnarchived === true));
  assert.ok(memories.every((item) => formatAnnotationSourceLabel(item, new Map()) === '原件未保存'));

  const standalone = listStandaloneExcerpts();
  assert.equal(standalone.length, 3);
  assert.deepEqual(standalone.find((item) => item.id === highlight.id)?.sourceProvenance, provenance);

  // 普通按文档读取与删除不会混入或误删独立摘录
  assert.deepEqual(listReaderAnnotationsByDoc(''), []);
  assert.equal(countReaderAnnotations(''), 0);
  addReaderAnnotation({ docId: 'doc-1', paragraphIndex: 0, kind: 'note', note: '归档笔记' });
  removeReaderAnnotationsByDoc('');
  removeReaderAnnotationsByDoc('doc-1');
  assert.equal(listStandaloneExcerpts().length, 3);
  assert.equal(listReaderAnnotationsByDoc('doc-1').length, 0);
});

test('未标记 sourceUnarchived 的批注仍拒绝空 docId 且不污染旧格式键名', () => {
  assert.equal(
    addReaderAnnotation({ docId: '', paragraphIndex: 0, kind: 'highlight', selectedText: 'test' }),
    null,
  );
  const archived = addReaderAnnotation({
    docId: 'doc-archived',
    paragraphIndex: 0,
    kind: 'note',
    note: '普通归档笔记',
  });
  assert.ok(archived);
  assert.equal('sourceUnarchived' in archived, false);
  assert.equal('sourceProvenance' in archived, false);
  assert.equal(isUnarchivedAnnotation(archived), false);
  assert.equal(formatAnnotationSourceLabel(archived, new Map([['doc-archived', '测试文档']])), '测试文档');
});
