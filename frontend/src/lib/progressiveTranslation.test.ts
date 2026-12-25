import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildTranslationBatches,
  computeTranslationProgress,
  isSkippableTranslationBlock,
} from './progressiveTranslation';

test('isSkippableTranslationBlock skips formulas, code fences, images, and punctuation only', () => {
  assert.equal(isSkippableTranslationBlock(''), true);
  assert.equal(isSkippableTranslationBlock('$$\nAttention(Q, K, V) = V\n$$'), true);
  assert.equal(isSkippableTranslationBlock('\\[a + b = c\\]'), true);
  assert.equal(isSkippableTranslationBlock('```python\nprint("hi")\n```'), true);
  assert.equal(isSkippableTranslationBlock('![figure](https://example.com/a.png)'), true);
  assert.equal(isSkippableTranslationBlock('--- 123 ---'), true);

  assert.equal(isSkippableTranslationBlock('LoRA freezes $W_0$ and updates $A$ and $B$.'), false);
  assert.equal(isSkippableTranslationBlock('## 01 Transformer Self-Attention'), false);
  assert.equal(isSkippableTranslationBlock('参数高效微调降低了显存开销。'), false);
});

test('buildTranslationBatches prioritizes viewport window, skips cached and non-translatable blocks', () => {
  const blocks = [
    { id: 'b0', markdown: 'Paragraph zero.' },
    { id: 'b1', markdown: 'Paragraph one.' },
    { id: 'b2', markdown: '$$x = 1$$' },
    { id: 'b3', markdown: 'Paragraph three.' },
    { id: 'b4', markdown: 'Paragraph four.' },
    { id: 'b5', markdown: 'Paragraph five.' },
    { id: 'b6', markdown: 'Paragraph six.' },
    { id: 'b7', markdown: 'Paragraph seven.' },
  ];

  const batches = buildTranslationBatches({
    blocks,
    activeIndex: 4,
    cachedAnchorIds: new Set(['b5']),
    batchSize: 3,
  });

  // activeIndex=4 -> viewport window is [3..7], minus b5 (cached) => b3,b4,b6,b7, then backfill b0,b1 (b2 skipped)
  assert.deepEqual(
    batches.map((batch) => batch.map((a) => a.anchor_id)),
    [
      ['b3', 'b4', 'b6'],
      ['b7', 'b1', 'b0'],
    ],
  );
});

test('computeTranslationProgress counts only translatable blocks', () => {
  const blocks = [
    { id: 'p1', markdown: 'Hello world.' },
    { id: 'f1', markdown: '$$E=mc^2$$' },
    { id: 'p2', markdown: 'Another sentence.' },
  ];
  const progress = computeTranslationProgress(blocks, {
    p1: {
      anchor_id: 'p1',
      target_lang: 'zh-CN',
      model_version: 'qwen-flash',
      translated_text: '你好世界。',
    },
  });
  assert.deepEqual(progress, {
    totalTranslatable: 2,
    translatedCount: 1,
    skippedCount: 1,
  });
});
