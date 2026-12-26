import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildTranslationBatches,
  computeTranslationProgress,
  isSkippableTranslationBlock,
  resolveBlockTranslationText,
  splitTranslationBlockSegments,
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

test('splitTranslationBlockSegments handles 7999/8000/8001/17000 chars without truncation or false progress', () => {
  const mkText = (len: number) => {
    const base = 'A sentence about low rank adaptation. '.repeat(Math.ceil(len / 38) + 1).slice(0, len);
    return base.endsWith(' ') ? `${base.slice(0, -1)}x` : base;
  };

  for (const len of [7999, 8000]) {
    const segs = splitTranslationBlockSegments({ id: 'blk', markdown: mkText(len) });
    assert.equal(segs.length, 1);
    assert.equal(segs[0].anchor_id, 'blk');
    assert.equal(segs[0].text.length, len);
  }

  for (const len of [8001, 17000]) {
    const raw = mkText(len);
    const block = { id: 'long-block', markdown: raw };
    const segs = splitTranslationBlockSegments(block);
    assert.ok(segs.length >= (len > 16000 ? 3 : 2));
    for (const seg of segs) {
      assert.ok(seg.anchor_id.length <= 128);
      assert.ok(seg.text.length <= 8000);
    }
    const batches = buildTranslationBatches({ blocks: [block], activeIndex: 0, cachedAnchorIds: new Set() });
    assert.equal(batches.flat().length, segs.length);

    // Partial completion must NOT return truncated text or mark block translated.
    const partialMap = {
      [segs[0].anchor_id]: {
        anchor_id: segs[0].anchor_id,
        target_lang: 'zh-CN' as const,
        model_version: 'm1',
        translated_text: '仅第一段译文',
      },
    };
    assert.equal(resolveBlockTranslationText(block, partialMap), null);
    assert.deepEqual(computeTranslationProgress([block], partialMap), {
      totalTranslatable: 1,
      translatedCount: 0,
      skippedCount: 0,
    });

    // Full completion reassembles all parts in order and reports translatedCount=1.
    const fullMap = Object.fromEntries(
      segs.map((seg, i) => [
        seg.anchor_id,
        {
          anchor_id: seg.anchor_id,
          target_lang: 'zh-CN' as const,
          model_version: 'm1',
          translated_text: `第 ${i + 1} 段`,
        },
      ]),
    );
    assert.equal(
      resolveBlockTranslationText(block, fullMap),
      segs.map((_, i) => `第 ${i + 1} 段`).join('\n\n'),
    );
    assert.deepEqual(computeTranslationProgress([block], fullMap), {
      totalTranslatable: 1,
      translatedCount: 1,
      skippedCount: 0,
    });
  }
});

test('句号位于 8000 边界时仍严格限制分段长度并保留全文', () => {
  const raw = `${'A'.repeat(7999)}。${'B'.repeat(7999)}. ${'C'.repeat(20)}`;
  const segments = splitTranslationBlockSegments({ id: 'boundary', markdown: raw });
  assert.ok(segments.length >= 2);
  assert.ok(segments.every((segment) => segment.text.length <= 8000));
  assert.equal(segments.map((segment) => segment.text).join(''), raw);
});
