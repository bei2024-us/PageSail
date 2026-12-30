import assert from 'node:assert/strict';
import test from 'node:test';

import { buildReaderOutline } from './readerOutline';

const blocks = [
  { id: 'p1', kind: 'heading', plainText: '模型量化基础', level: 1 },
  { id: 'p2', kind: 'paragraph', plainText: '正文段落不进目录' },
  { id: 'p3', kind: 'heading', plainText: '  量化  误差 来源 ', level: 2 },
  { id: 'p4', kind: 'code', plainText: 'const x = 1;' },
  { id: 'p5', kind: 'heading', plainText: '部署实践', level: 3 },
  { id: 'p6', kind: 'heading', plainText: '', level: 2 },
];

test('buildReaderOutline 只收标题块并保留段落锚点', () => {
  const outline = buildReaderOutline(blocks);
  assert.deepEqual(
    outline.map((item) => item.paragraphId),
    ['p1', 'p3', 'p5'],
  );
  assert.deepEqual(
    outline.map((item) => item.level),
    [1, 2, 3],
  );
});

test('buildReaderOutline 归一化空白并跳过空标题', () => {
  const outline = buildReaderOutline(blocks);
  assert.equal(outline[1].title, '量化 误差 来源');
  assert.ok(!outline.some((item) => item.title === ''));
});

test('buildReaderOutline 截断超长标题并钳制层级', () => {
  const outline = buildReaderOutline([
    { id: 'p1', kind: 'heading', plainText: '长'.repeat(60), level: 9 },
    { id: 'p2', kind: 'heading', plainText: '无层级标题' },
  ]);
  assert.equal(outline[0].title.length, 49);
  assert.ok(outline[0].title.endsWith('…'));
  assert.equal(outline[0].level, 6);
  assert.equal(outline[1].level, 1);
});

test('buildReaderOutline 对无标题文档返回空数组', () => {
  assert.deepEqual(
    buildReaderOutline([{ id: 'p1', kind: 'paragraph', plainText: '只有正文' }]),
    [],
  );
});

test('buildReaderOutline 在译文和双语模式下同步已译标题并保留数学公式', () => {
  const source = [
    { id: 'h1', kind: 'heading', plainText: '1 Introduction', level: 2 },
    { id: 'h2', kind: 'heading', plainText: '2 Method with $W_0$', level: 2 },
    { id: 'h3', kind: 'heading', plainText: '3 Long Heading Untranslated', level: 2 },
  ];
  const translated = new Map<string, string>([
    ['h1', '## **1 引言**'],
    ['h2', '### 2 基于 $W_0$ 的[方法](https://example.com)'],
  ]);

  assert.deepEqual(
    buildReaderOutline(source, { viewMode: 'original', translatedTextByParagraphId: translated }).map((i) => i.title),
    ['1 Introduction', '2 Method with $W_0$', '3 Long Heading Untranslated'],
  );
  assert.deepEqual(
    buildReaderOutline(source, { viewMode: 'translated', translatedTextByParagraphId: translated }).map((i) => i.title),
    ['1 引言', '2 基于 $W_0$ 的方法', '3 Long Heading Untranslated'],
  );
  assert.deepEqual(
    buildReaderOutline(source, { viewMode: 'bilingual', translatedTextByParagraphId: translated }).map((i) => i.title),
    ['1 引言', '2 基于 $W_0$ 的方法', '3 Long Heading Untranslated'],
  );
});

test('buildReaderOutline 对超长已译标题仍按码点截断到 48 字', () => {
  const outline = buildReaderOutline(
    [{ id: 'h1', kind: 'heading', plainText: 'Original', level: 1 }],
    {
      viewMode: 'translated',
      translatedTextByParagraphId: new Map([['h1', `## ${'译'.repeat(55)}`]]),
    },
  );
  assert.equal(Array.from(outline[0].title).length, 49);
  assert.ok(outline[0].title.endsWith('…'));
});
