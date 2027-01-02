import assert from 'node:assert/strict';
import test from 'node:test';

import type { StudyGuideItem } from '../api/studyGuides';
import {
  buildL2BriefBlocks,
  buildLocalFallbackStudyMap,
  buildLocalParagraphFoldMap,
  extractCoreSentences,
  isBlockFoldable,
  mergeParagraphFoldsForBlocks,
  resolveParagraphFoldLevel,
  splitLocalParagraphSentences,
  stepParagraphFoldLevel,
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

test('splitLocalParagraphSentences protects math, abbreviations, decimals, and lists', () => {
  const en =
    'We follow et al. in Fig. 1 with lr 3.14 and $a = 1.0 + b$ as baseline. Check [docs](https://example.com/a.b) now! Finally, accuracy improves.';
  const { sentences, joinSep } = splitLocalParagraphSentences(en);
  assert.equal(joinSep, ' ');
  assert.equal(sentences.length, 3);
  assert.ok(sentences[0].includes('Fig. 1'));
  assert.ok(sentences[0].includes('$a = 1.0 + b$'));
  assert.equal(sentences[2], 'Finally, accuracy improves.');

  const zh = '第一句提出问题。第二句推导公式 $x = 1.5$！第三句给出结论。';
  const zhRes = splitLocalParagraphSentences(zh);
  assert.equal(zhRes.joinSep, '');
  assert.equal(zhRes.sentences.length, 3);

  const list = '- Point A.\n- Point B.\n- Point C.';
  const listRes = splitLocalParagraphSentences(list);
  assert.equal(listRes.joinSep, '\n');
  assert.deepEqual(listRes.sentences, ['- Point A.', '- Point B.', '- Point C.']);
});

test('isBlockFoldable excludes structure and short prose blocks', () => {
  assert.equal(isBlockFoldable({ id: 'h', kind: 'heading', markdown: '## Title', plainText: 'Title' }), false);
  assert.equal(isBlockFoldable({ id: 'c', kind: 'code', markdown: '```js\n1\n```', plainText: '1' }), false);
  assert.equal(isBlockFoldable({ id: 'm', kind: 'paragraph', markdown: '$$\nx=1\n$$', plainText: 'x=1' }), false);
  assert.equal(isBlockFoldable({ id: 't', kind: 'table', markdown: '| a | b |\n| - | - |\n| 1 | 2 |', plainText: 'a b' }), false);
  assert.equal(isBlockFoldable({ id: 'i', kind: 'paragraph', markdown: '![alt](https://example.com/a.png)', plainText: '' }), false);
  assert.equal(isBlockFoldable({ id: 's', kind: 'paragraph', markdown: 'Short note.', plainText: 'Short note.' }), false);
  assert.equal(
    isBlockFoldable({
      id: 'p',
      kind: 'paragraph',
      markdown: 'First sentence introduces context. Second sentence gives the main claim. Third sentence summarizes evidence.',
      plainText: 'First sentence introduces context. Second sentence gives the main claim. Third sentence summarizes evidence.',
    }),
    true,
  );
});

test('resolveParagraphFoldLevel and stepParagraphFoldLevel handle in-place zooming', () => {
  assert.equal(resolveParagraphFoldLevel('l2_takeaway', 'b1', {}), 'l2_takeaway');
  assert.equal(resolveParagraphFoldLevel('l2_takeaway', 'b1', { b1: 'l4_full' }), 'l4_full');
  assert.equal(resolveParagraphFoldLevel('l1_map', 'b1', {}), 'l4_full');
  assert.equal(stepParagraphFoldLevel('l2_takeaway', 'expand'), 'l3_brief');
  assert.equal(stepParagraphFoldLevel('l3_brief', 'expand'), 'l4_full');
  assert.equal(stepParagraphFoldLevel('l4_full', 'expand'), 'l4_full');
  assert.equal(stepParagraphFoldLevel('l4_full', 'collapse'), 'l3_brief');
  assert.equal(stepParagraphFoldLevel('l3_brief', 'collapse'), 'l2_takeaway');
  assert.equal(stepParagraphFoldLevel('l2_takeaway', 'collapse'), 'l2_takeaway');
});

test('mergeParagraphFoldsForBlocks prefers fresh AI cache and falls back cleanly when stale', () => {
  const blocks = [
    { id: 'rvp-h', kind: 'heading', markdown: '## Intro', plainText: 'Intro' },
    {
      id: 'rvp-p1',
      kind: 'paragraph',
      markdown: 'Background sentence one. Core claim sentence two. Concluding sentence three.',
      plainText: 'Background sentence one. Core claim sentence two. Concluding sentence three.',
    },
  ];
  const local = buildLocalParagraphFoldMap(blocks);
  assert.equal(local.get('rvp-h')?.foldable, false);
  assert.equal(local.get('rvp-p1')?.source_mode, 'rule');

  const freshGuide: StudyGuideItem = {
    id: 'g1',
    device_uuid: 'd1',
    doc_id: 'doc1',
    guide_version: 'v1',
    skeleton: [],
    difficulty_items: [],
    prerequisite_concepts: [],
    status: 'ready',
    l2_brief: [],
    folds_model_name: 'qwen-flash',
    folds_stale: false,
    paragraph_folds: [
      {
        anchor_id: 'rvp-p1',
        heading_path: 'Intro',
        takeaway: '本段提出核心论点。',
        brief_text: 'Core claim sentence two.',
        brief_indices: [1],
        sentence_count: 3,
        source_mode: 'ai',
        foldable: true,
        page_index: 0,
      },
    ],
  };

  const merged = mergeParagraphFoldsForBlocks(blocks, freshGuide);
  assert.equal(merged.aiCount, 1);
  assert.equal(merged.foldableCount, 1);
  assert.equal(merged.isStale, false);
  assert.equal(merged.byAnchor.get('rvp-p1')?.source_mode, 'ai');
  assert.equal(merged.byAnchor.get('rvp-p1')?.takeaway, '本段提出核心论点。');
  assert.equal(merged.byAnchor.get('rvp-p1')?.brief_text, 'Core claim sentence two.');

  const staleMerged = mergeParagraphFoldsForBlocks(blocks, { ...freshGuide, folds_stale: true });
  assert.equal(staleMerged.aiCount, 0);
  assert.equal(staleMerged.isStale, true);
  assert.equal(staleMerged.byAnchor.get('rvp-p1')?.source_mode, 'rule');
});

test('splitLocalParagraphSentences handles nested protected spans without leaking placeholders', () => {
  const nested = 'See [`x`](https://example.com/a.b) and [$a=1.5$](https://example.com/m). Second sentence follows.';
  const { sentences } = splitLocalParagraphSentences(nested);
  assert.equal(sentences.length, 2);
  assert.equal(sentences[0].includes('\u0001'), false);
  assert.ok(sentences[0].includes('[`x`](https://example.com/a.b)'));
  assert.ok(sentences[0].includes('[$a=1.5$](https://example.com/m)'));
});

test('buildReaderBlocks aligns leading-title case-insensitive stripping with backend', async () => {
  const { buildReaderBlocks } = await import('./readerBlocks');
  const blocks = buildReaderBlocks('# Paper\n\nPaper\n\nBody sentence one.', 'PAPER');
  assert.equal(blocks.length, 2);
  assert.equal(blocks[0].plainText, 'Paper');
  assert.equal(blocks[1].plainText, 'Body sentence one.');
});
