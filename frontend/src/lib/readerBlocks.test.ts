import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildReaderBlocks,
  extractHighlightTerms,
  normalizeForMatch,
  pickHighlightPhrase,
  splitMarkdownBlockSegments,
} from './readerBlocks';

test('matching ignores punctuation and whitespace but preserves case', () => {
  assert.equal(normalizeForMatch('【A-b】\n中文， (测试)! '), 'Ab中文测试');
});

test('only a redundant leading title is removed before assigning paragraph IDs', () => {
  const blocks = buildReaderBlocks('# A-B\r\n\r\n## Next\n\nBody\n\nBody', 'A B');
  assert.deepEqual(blocks.map(b => b.legacyId), ['p1', 'p2', 'p3']);
  assert.equal(blocks[0].kind, 'heading');
  assert.equal(blocks[0].level, 2);
  assert.equal(blocks[2].id, `${blocks[1].id}-2`);
  assert.equal(buildReaderBlocks('# Only', 'Only')[0].plainText, 'Only');
});

test('duplicate stable paragraph IDs are disambiguated within one document', () => {
  const blocks = buildReaderBlocks('008i8ly3\n\n0-rzasge\n\n008i8ly3', '');
  const ids = blocks.map((block) => block.id);
  assert.equal(ids[0], buildReaderBlocks('008i8ly3', '')[0].id);
  assert.equal(ids[1], `${ids[0]}-2`);
  assert.equal(new Set(ids).size, 3);
});

test('lists retain item order and GFM tables retain alignment syntax', () => {
  const table = '| A | B |\n| :--- | ---: |\n| 1 | 2 |';
  const blocks = buildReaderBlocks(`- a\n* b\n\n1. x\n2. y\n\n${table}`, '');
  assert.deepEqual(blocks.map(b => b.kind), ['unordered-list', 'ordered-list', 'table']);
  assert.deepEqual(blocks[0].items, ['a', 'b']);
  assert.deepEqual(blocks[1].items, ['x', 'y']);
  assert.equal(blocks[2].markdown, table);
});

test('blank lines inside display math and fenced code do not split blocks', () => {
  const segments = ['$$x$$', 'before', '$$\nx +\n\ny\n$$', '```js\na\n\nb\n```', 'after'];
  const raw = segments.join('\r\n\r\n');
  assert.deepEqual(splitMarkdownBlockSegments(raw), segments);
  assert.deepEqual(buildReaderBlocks(raw, '').map(b => b.kind),
    ['paragraph', 'paragraph', 'paragraph', 'code', 'paragraph']);
});

test('empty documents support default, custom and explicitly empty fallbacks', () => {
  assert.ok(buildReaderBlocks('', '').length > 0);
  assert.deepEqual(buildReaderBlocks('  ', '', ['First', 'Second']).map(b => b.plainText), ['First', 'Second']);
  assert.deepEqual(buildReaderBlocks('', '', []), []);
});

test('highlight candidates exclude stopwords and short terms and prefer longer phrases', () => {
  assert.deepEqual(extractHighlightTerms('用户，系统，方法，AI，检索增强，Reader   mode'), ['Reader mode', '检索增强']);
  assert.equal(pickHighlightPhrase('检索增强', '检索增强技术'), '检索增强');
  assert.equal(pickHighlightPhrase('检索，增强', '检索增强'), null);
});
