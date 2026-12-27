import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildSkyModeCacheKey,
  loadReadingModePreference,
  recommendQaTier,
  resolveEffectiveReadingMode,
  resolveReaderFolderScope,
  sanitizeReaderQaDisplayAnswer,
  saveReadingModePreference,
  selectSkyWhisperHits,
} from './readerTieredQa';
import type { DocumentItem } from '../types/document';
import type { RagInlineHit } from '../types/rag';

const doc = (id: string, title = id): DocumentItem => ({
  id,
  device_uuid: 'dev-1',
  title,
  raw_content: 'content',
  created_at: '2026-12-24T00:00:00Z',
});

test('recommendQaTier routes selection, hybrid, and comparison queries', () => {
  assert.equal(recommendQaTier('selection', '这段什么意思'), 'tier1_selection');
  assert.equal(recommendQaTier('document', '定义是什么'), 'tier2_hybrid');
  assert.equal(recommendQaTier('library', '对比 A 和 B 的区别'), 'tier3_rcs');
  assert.equal(recommendQaTier('folder', 'compare method X vs Y'), 'tier3_rcs');
  assert.equal(
    recommendQaTier('library', '这是一段非常长而且跨越多篇文献需要仔细综合分析的问题描述用来触发深度筛选'),
    'tier3_rcs',
  );
});

test('resolveEffectiveReadingMode locks non-library sessions to immersive', () => {
  assert.equal(resolveEffectiveReadingMode('sky', 'temp_view'), 'immersive');
  assert.equal(resolveEffectiveReadingMode('sky', 'read_later'), 'immersive');
  assert.equal(resolveEffectiveReadingMode('sky', 'library'), 'sky');
  assert.equal(resolveEffectiveReadingMode('immersive', 'library'), 'immersive');
});

test('reading mode preference persists per device and defaults to immersive', () => {
  const store = new Map<string, string>();
  const storage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, value);
    },
  };
  assert.equal(loadReadingModePreference('dev-a', storage), 'immersive');
  saveReadingModePreference('sky', 'dev-a', storage);
  assert.equal(loadReadingModePreference('dev-a', storage), 'sky');
  assert.equal(loadReadingModePreference('dev-b', storage), 'immersive');
});

test('resolveReaderFolderScope returns members of the current doc folder or inbox', () => {
  const docs = [doc('d1'), doc('d2'), doc('d3')];
  const filing = {
    folders: [{ id: 'f1', name: 'ML' }],
    locations: { d1: 'f1', d2: 'f1' },
  };
  assert.deepEqual(resolveReaderFolderScope('d1', docs, filing), {
    folderId: 'f1',
    folderName: 'ML',
    docIds: ['d1', 'd2'],
  });
  assert.deepEqual(resolveReaderFolderScope('d3', docs, filing), {
    folderId: 'inbox',
    folderName: '待整理',
    docIds: ['d3'],
  });
});

test('buildSkyModeCacheKey distinguishes punctuation and library revision', () => {
  const base = {
    deviceUuid: 'dev-1',
    docId: 'd1',
    paragraphId: 'p1',
    paragraphText: '参数高效微调？',
    libraryRevision: 'v1',
  };
  assert.notEqual(
    buildSkyModeCacheKey(base),
    buildSkyModeCacheKey({ ...base, paragraphText: '参数高效微调！' }),
  );
  assert.notEqual(
    buildSkyModeCacheKey(base),
    buildSkyModeCacheKey({ ...base, libraryRevision: 'v2' }),
  );
});

test('selectSkyWhisperHits enforces per-doc diversity and respects dismissals', () => {
  const hits: RagInlineHit[] = [
    { doc_id: 'd1', chunk_id: 'c1', content: 'A', score: 0.9 },
    { doc_id: 'd1', chunk_id: 'c2', content: 'B', score: 0.85 },
    { doc_id: 'd2', chunk_id: 'c3', content: 'C', score: 0.8 },
    { doc_id: 'd3', chunk_id: 'c4', content: 'D', score: 0.7 },
  ];
  assert.deepEqual(
    selectSkyWhisperHits(hits, new Set(), 2).map((item) => item.chunk_id),
    ['c1', 'c3'],
  );
  assert.deepEqual(
    selectSkyWhisperHits(hits, new Set(['chunk:c1']), 2).map((item) => item.chunk_id),
    ['c2', 'c3'],
  );
  assert.deepEqual(
    selectSkyWhisperHits(hits, new Set(), 2, 'd1').map((item) => item.doc_id),
    ['d2', 'd3'],
  );
});

test('sanitizeReaderQaDisplayAnswer removes leaked internal anchor markers cleanly', () => {
  assert.equal(
    sanitizeReaderQaDisplayAnswer(
      '缩放可以避免 softmax 饱和。来源：论文 （锚点=<<<rvp-0yy3wzn>>>）；讲义（锚点=<<<rvp-0hz19va>>>）。',
    ),
    '缩放可以避免 softmax 饱和。来源：论文；讲义。',
  );
  assert.equal(
    sanitizeReaderQaDisplayAnswer('参见 <<<rvp-abc1234>>>，且 $a < b$ 不受影响。'),
    '参见，且 $a < b$ 不受影响。',
  );
});

test('sanitizeReaderQaDisplayAnswer preserves ordinary parentheses and fenced-code indentation', () => {
  assert.equal(sanitizeReaderQaDisplayAnswer('$f() = 2$ and def foo():'), '$f() = 2$ and def foo():');
  assert.equal(sanitizeReaderQaDisplayAnswer('（锚点=<<<rvp-abc1234>>>）'), '');
  assert.equal(
    sanitizeReaderQaDisplayAnswer('答案：\n```python\n  def foo():\n    return 1\n```'),
    '答案：\n```python\n  def foo():\n    return 1\n```',
  );
});
