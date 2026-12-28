import assert from 'node:assert/strict';
import test from 'node:test';

import {
  buildParagraphAnchor,
  buildStableParagraphId,
  buildStableParagraphIds,
  paragraphIdFromIndex,
  paragraphIndexFromId,
  parseChunkIndexFromChunkId,
  resolveParagraphIndexByContent,
  splitMarkdownBlockSegments,
  stripMarkdownSyntax,
} from './readerAnchor';

test('paragraphId 与 paragraph_index 双向换算稳定', () => {
  assert.equal(paragraphIdFromIndex(0), 'p1');
  assert.equal(paragraphIdFromIndex(11), 'p12');
  assert.equal(paragraphIndexFromId('p1'), 0);
  assert.equal(paragraphIndexFromId('p12'), 11);
  assert.equal(paragraphIndexFromId(paragraphIdFromIndex(7)), 7);
});

test('paragraphIndexFromId 对非法 id 返回 null', () => {
  assert.equal(paragraphIndexFromId(null), null);
  assert.equal(paragraphIndexFromId(''), null);
  assert.equal(paragraphIndexFromId('p0'), null);
  assert.equal(paragraphIndexFromId('paragraph-3'), null);
});

test('parseChunkIndexFromChunkId 解析云端 chunk_id 约定', () => {
  assert.equal(parseChunkIndexFromChunkId('a1b2c3_chunk_0'), 0);
  assert.equal(parseChunkIndexFromChunkId('doc-uuid_chunk_17'), 17);
  assert.equal(parseChunkIndexFromChunkId('local-only-id'), null);
  assert.equal(parseChunkIndexFromChunkId(null), null);
  // safe-int 守卫：超长数字串会丢精度，判为非法返回 null（WF-Q4）。
  assert.equal(parseChunkIndexFromChunkId('doc_chunk_999999999999999999999'), null);
});

test('buildParagraphAnchor 组装四字段锚点', () => {
  const anchor = buildParagraphAnchor({
    docId: 'doc-1',
    paragraphId: 'rvp-abc1234',
    paragraphIndex: 4,
    chunkId: 'doc-1_chunk_2',
    sectionTitle: '  量化基础  ',
  });
  assert.deepEqual(anchor, {
    doc_id: 'doc-1',
    paragraph_id: 'rvp-abc1234',
    paragraph_index: 4,
    chunk_index: 2,
    section_title: '量化基础',
  });

  const minimal = buildParagraphAnchor({ docId: 'doc-2', paragraphIndex: -3 });
  assert.equal(minimal.paragraph_id, null);
  assert.equal(minimal.paragraph_index, 0);
  assert.equal(minimal.chunk_index, null);
  assert.equal(minimal.section_title, null);
});

test('buildStableParagraphIds 基于段落内容生成稳定短 id 并处理重复段落', () => {
  const ids = buildStableParagraphIds([
    '移动端长文阅读需要兼顾性能与电量。',
    '新增在前面的段落不会改变后文内容 hash。',
    '移动端长文阅读需要兼顾性能与电量。',
  ]);

  assert.match(ids[0], /^rvp-[0-9a-z]{7}$/);
  assert.match(ids[2], /^rvp-[0-9a-z]{7}-2$/);
  assert.equal(ids[0], buildStableParagraphId('移动端长文阅读需要兼顾性能与电量。'));
  assert.equal(ids[0], buildStableParagraphIds(['前置段落', '移动端长文阅读需要兼顾性能与电量。'])[1]);
});

const paragraphs = [
  '移动端长文阅读需要兼顾性能与电量。',
  '量化是把高精度权重压缩为低位宽表示的常见手段，可显著降低内存占用。',
  '部署时还要考虑算子覆盖率与回退路径。',
];

test('resolveParagraphIndexByContent 按 chunk 开头文本定位段落', () => {
  const chunk = '量化是把高精度权重压缩为低位宽表示的常见手段，可显著降低内存占用。在端侧尤其重要。';
  assert.equal(resolveParagraphIndexByContent(paragraphs, chunk), 1);
});

test('resolveParagraphIndexByContent 忽略标点与空白差异', () => {
  const chunk = '量化，是把高精度权重压缩为低位宽表示的常见手段';
  assert.equal(resolveParagraphIndexByContent(paragraphs, chunk), 1);
});

test('resolveParagraphIndexByContent 无匹配或文本过短返回 null', () => {
  assert.equal(resolveParagraphIndexByContent(paragraphs, '完全无关的内容片段不存在于文中'), null);
  assert.equal(resolveParagraphIndexByContent(paragraphs, '太短'), null);
  assert.equal(resolveParagraphIndexByContent(paragraphs, null), null);
  assert.equal(resolveParagraphIndexByContent([], '量化是把高精度权重压缩为低位宽'), null);
});

test('resolveParagraphIndexByContent 不被靠前的短小标题误命中（WD-Q2）', () => {
  const paras = [
    '概述',
    '概述本节介绍量化的基本原理与端侧部署的关键考量与回退路径。',
  ];
  const chunk = '概述本节介绍量化的基本原理与端侧部署的关键考量与回退路径。后文展开细节。';
  // 旧逻辑 probe.includes('概述') 会误命中 index 0；新逻辑反向需段落 ≥8 字且为探针前缀，
  // 故正向在 index 1 命中正确段。
  assert.equal(resolveParagraphIndexByContent(paras, chunk), 1);
});

test('splitMarkdownBlockSegments 与后端 M-04 稳定段落 ID 严格一致', () => {
  const markdown = [
    '开场 😀',
    '',
    '```python',
    'x = 1',
    '',
    'print(x)',
    '```',
    '',
    '$$',
    'a + b',
    '',
    '= c',
    '$$',
    '',
    '开场 😀',
  ].join('\n');

  const segments = splitMarkdownBlockSegments(markdown);
  assert.equal(segments.length, 4);
  assert.deepEqual(
    buildStableParagraphIds(segments.map(stripMarkdownSyntax)),
    ['rvp-016p6na', 'rvp-03jhkbz', 'rvp-0ywmzi9', 'rvp-016p6na-2'],
  );
});

test('stripMarkdownSyntax preserves math span interiors', () => {
  assert.equal(stripMarkdownSyntax('公式 $W_0$ 与 $a_i * b_j > c$'), '公式 $W_0$ 与 $a_i * b_j > c$');
});

test('splitMarkdownBlockSegments keeps multiline HTML algorithm and table blocks intact across blank lines', () => {
  const markdown = [
    'Before paragraph.',
    '',
    '<div class="mineru-algorithm" style="white-space: pre-wrap;">',
    'Input: D',
    '',
    'Output: S',
    '</div>',
    '',
    'After paragraph.',
  ].join('\n');

  const segments = splitMarkdownBlockSegments(markdown);
  assert.equal(segments.length, 3);
  assert.equal(segments[0], 'Before paragraph.');
  assert.match(segments[1], /^<div class="mineru-algorithm"/);
  assert.match(segments[1], /Input: D\n\nOutput: S/);
  assert.match(segments[1], /<\/div>$/);
  assert.equal(segments[2], 'After paragraph.');
});

test('golden math span IDs align with backend paragraph_anchors.py', () => {
  const sample = '公式 $W_0$ 与 $a_i * b_j > c$';
  const stripped = stripMarkdownSyntax(sample);
  assert.equal(stripped, sample);
  assert.deepEqual(buildStableParagraphIds([stripped]), buildStableParagraphIds([sample]));
});
