import assert from 'node:assert/strict';
import test from 'node:test';

import {
  buildL2BriefBlocks,
  buildLocalFallbackStudyMap,
  extractCoreSentences,
} from './textFold';

test('extractCoreSentences trims prose to max sentences without rewriting', () => {
  const zh = '第一句定义核心问题。第二句给出关键结论。第三句是补充细节。第四句是实验备注。';
  assert.equal(extractCoreSentences(zh, 2), '第一句定义核心问题。 第二句给出关键结论。');

  const en = 'First sentence defines scope. Second sentence states result. Third sentence adds detail.';
  assert.equal(extractCoreSentences(en, 2), 'First sentence defines scope. Second sentence states result.');
});

test('extractCoreSentences preserves display math and fenced code intact', () => {
  const math = '$$\nW = W_0 + B \\cdot A\n$$';
  assert.equal(extractCoreSentences(math, 1), math);

  const code = '```python\ndef f(x):\n    return x + 1\n```';
  assert.equal(extractCoreSentences(code, 1), code);
});

test('buildL2BriefBlocks keeps exact anchor IDs and tracks heading path', () => {
  const blocks = [
    { id: 'rvp-h1', kind: 'heading', markdown: '## 1 研究问题', plainText: '1 研究问题' },
    {
      id: 'rvp-p1',
      kind: 'paragraph',
      markdown: '第一句说明背景。第二句提出方法。第三句展开实验细节。',
      plainText: '第一句说明背景。第二句提出方法。第三句展开实验细节。',
    },
    { id: 'rvp-m1', kind: 'paragraph', markdown: '$$\nE = mc^2\n$$', plainText: 'E = mc^2' },
  ];
  const brief = buildL2BriefBlocks(blocks);
  assert.deepEqual(
    brief.map((item) => item.anchor_id),
    ['rvp-h1', 'rvp-p1', 'rvp-m1'],
  );
  assert.equal(brief[1].heading_path, '1 研究问题');
  assert.equal(brief[2].brief_text, '$$\nE = mc^2\n$$');
});

test('buildLocalFallbackStudyMap extracts skeleton, formula difficulty, and acronyms', () => {
  const blocks = [
    { id: 'rvp-h1', kind: 'heading', markdown: '## 方法', plainText: '方法' },
    {
      id: 'rvp-p1',
      kind: 'paragraph',
      markdown: '使用 PEFT 与 LoRA 对 LLM 做低秩微调，并给出核心定理证明。',
      plainText: '使用 PEFT 与 LoRA 对 LLM 做低秩微调，并给出核心定理证明。',
    },
    { id: 'rvp-m1', kind: 'paragraph', markdown: '$$\n\\Delta W = BA\n$$', plainText: 'Delta W = BA' },
  ];
  const map = buildLocalFallbackStudyMap('LoRA 笔记', blocks);
  assert.equal(map.skeleton.length, 1);
  assert.equal(map.skeleton[0].anchor_id, 'rvp-h1');
  assert.equal(map.difficulty_items.some((item) => item.level === 'formula'), true);
  assert.equal(map.difficulty_items.some((item) => item.level === 'hard'), true);
  assert.equal(map.prerequisite_concepts.some((item) => item.concept === 'PEFT'), true);
});
