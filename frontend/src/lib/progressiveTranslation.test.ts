import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildDocTitleAnchorId,
  buildTranslationBatches,
  computeTranslationProgress,
  detectDominantDocumentLang,
  isBlockAlreadyInTargetLang,
  isDocTitleTranslationAnchorId,
  isSkippableTranslationBlock,
  pickDefaultTargetLang,
  pickSelectionTargetLang,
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

test('detectDominantDocumentLang and pickDefaultTargetLang handle zh/en/ja/mixed', () => {
  const zhDoc = [
    { id: '1', markdown: '这是一篇关于参数高效微调与知识图谱检索增强的技术笔记，介绍如何降低显存占用。' },
    { id: '2', markdown: '我们在 LoRA 与 Qwen 模型上进行了多组对比实验，并保留公式 $W = W_0 + BA$。' },
  ];
  const enDoc = [
    { id: '1', markdown: 'Parameter-efficient fine-tuning reduces memory cost while preserving downstream accuracy.' },
    { id: '2', markdown: 'We evaluate low-rank adaptation across multiple reasoning benchmarks and ablation studies.' },
  ];
  const jaDoc = [
    { id: '1', markdown: 'これは大規模言語モデルの効率的な微調整手法を解説する日本語の技術記事です。' },
    { id: '2', markdown: '実験結果から、少ない計算資源でも高い精度を維持できることが確認されました。' },
  ];
  const shortDoc = [{ id: '1', markdown: 'Hi 你好' }];
  const balancedMixedDoc = [
    { id: '1', markdown: '这是一段中文说明用于平衡测试语种比例。' },
    { id: '2', markdown: 'This English explanation balances the Chinese sentence carefully for detection testing.' },
  ];

  assert.equal(detectDominantDocumentLang(zhDoc), 'zh-CN');
  assert.equal(pickDefaultTargetLang('zh-CN'), 'en');
  assert.equal(detectDominantDocumentLang(enDoc), 'en');
  assert.equal(pickDefaultTargetLang('en'), 'zh-CN');
  assert.equal(detectDominantDocumentLang(jaDoc), 'ja');
  assert.equal(pickDefaultTargetLang('ja'), 'zh-CN');
  assert.equal(detectDominantDocumentLang(shortDoc), null);
  assert.equal(pickDefaultTargetLang(null), 'zh-CN');
  assert.equal(detectDominantDocumentLang(balancedMixedDoc), null);
});

test('isBlockAlreadyInTargetLang skips pure target-language blocks but keeps mixed/foreign text', () => {
  assert.equal(isBlockAlreadyInTargetLang('这是一个纯中文段落，介绍了 LoRA 与 Qwen 的配合。', 'zh-CN'), true);
  assert.equal(isBlockAlreadyInTargetLang('This is an English paragraph with $W_0$ and `nn.Linear`.', 'en'), true);
  assert.equal(isBlockAlreadyInTargetLang('これは日本語のテスト文章です。', 'ja'), true);

  assert.equal(
    isBlockAlreadyInTargetLang('这里引用了一句英文原文：Attention is all you need for sequence modeling tasks.', 'zh-CN'),
    false,
  );
  assert.equal(isBlockAlreadyInTargetLang('This English note quotes 中文结论 inside.', 'en'), false);
  assert.equal(isBlockAlreadyInTargetLang('自然言語処理研究', 'ja'), false);
  assert.equal(isBlockAlreadyInTargetLang('Les modèles génératifs sont très efficaces pour résumé.', 'en'), false);
});

test('buildTranslationBatches and computeTranslationProgress respect targetLang skip rules', () => {
  const blocks = [
    { id: 'zh1', markdown: '这是一段已经是中文的技术说明。' },
    { id: 'en1', markdown: 'This paragraph still needs translation into Chinese.' },
    { id: 'math', markdown: '$$x = 1$$' },
  ];
  const batches = buildTranslationBatches({
    blocks,
    activeIndex: 0,
    cachedAnchorIds: new Set(),
    targetLang: 'zh-CN',
  });
  assert.deepEqual(
    batches.map((b) => b.map((a) => a.anchor_id)),
    [['en1']],
  );
  assert.deepEqual(computeTranslationProgress(blocks, {}, 'zh-CN'), {
    totalTranslatable: 1,
    translatedCount: 0,
    skippedCount: 2,
  });
  assert.equal(
    resolveBlockTranslationText(
      blocks[0],
      { zh1: { anchor_id: 'zh1', target_lang: 'zh-CN', model_version: 'm1', translated_text: '重复译文' } },
      'zh-CN',
    ),
    null,
  );
});

test('pickSelectionTargetLang handles short zh/en/ja snippets', () => {
  assert.equal(pickSelectionTargetLang('注意力机制'), 'en');
  assert.equal(pickSelectionTargetLang('使用 LoRA 微调'), 'en');
  assert.equal(pickSelectionTargetLang('Agentic Memory'), 'zh-CN');
  assert.equal(pickSelectionTargetLang('これはテスト'), 'zh-CN');
});

test('buildTranslationBatches prioritizes document title and all headings ahead of distant body blocks', () => {
  const blocks = [
    { id: 'h0', kind: 'heading', markdown: '## Earlier Section' },
    { id: 'p0', kind: 'paragraph', markdown: 'First paragraph.' },
    { id: 'p1', kind: 'paragraph', markdown: 'Second paragraph.' },
    { id: 'p2', kind: 'paragraph', markdown: 'Third paragraph.' },
    { id: 'p3', kind: 'paragraph', markdown: 'Fourth paragraph.' },
    { id: 'p4', kind: 'paragraph', markdown: 'Fifth paragraph.' },
    { id: 'h1', kind: 'heading', markdown: '## Later Section One' },
    { id: 'p5', kind: 'paragraph', markdown: 'Sixth paragraph.' },
    { id: 'h2', kind: 'heading', markdown: '## Later Section Two' },
  ];

  const title = 'Paper Main Title';
  const titleAnchor = buildDocTitleAnchorId(title);
  assert.ok(isDocTitleTranslationAnchorId(titleAnchor));
  assert.ok(titleAnchor.length <= 128);
  assert.notEqual(titleAnchor, buildDocTitleAnchorId('Renamed Paper Title'));

  const batches = buildTranslationBatches({
    blocks,
    activeIndex: 3,
    cachedAnchorIds: new Set(),
    batchSize: 4,
    targetLang: 'zh-CN',
    prioritizeHeadings: true,
    documentTitle: title,
  });

  const flat = batches.flat().map((a) => a.anchor_id);
  // Title first -> viewport [2..6] (includes h1 at index 6) -> remaining headings (h0, h2) -> forward body (p5) -> backward body (p0)
  assert.deepEqual(flat, [titleAnchor, 'p1', 'p2', 'p3', 'p4', 'h1', 'h0', 'h2', 'p5', 'p0']);

  // Rename invalidates cache automatically because anchor ID includes title fingerprint.
  const renamedBatches = buildTranslationBatches({
    blocks: [],
    activeIndex: 0,
    cachedAnchorIds: new Set([titleAnchor]),
    targetLang: 'zh-CN',
    prioritizeHeadings: true,
    documentTitle: 'Renamed Paper Title',
  });
  assert.equal(renamedBatches.flat()[0].anchor_id, buildDocTitleAnchorId('Renamed Paper Title'));

  // 8000-char title accepted; 8001-char and whitespace titles excluded from batch & progress.
  const title8000 = 'A'.repeat(8000);
  const title8001 = 'A'.repeat(8001);
  assert.equal(
    buildTranslationBatches({ blocks: [], activeIndex: 0, cachedAnchorIds: new Set(), targetLang: 'zh-CN', documentTitle: title8000 }).flat().length,
    1,
  );
  assert.equal(
    buildTranslationBatches({ blocks: [], activeIndex: 0, cachedAnchorIds: new Set(), targetLang: 'zh-CN', documentTitle: title8001 }).flat().length,
    0,
  );
  assert.equal(
    buildTranslationBatches({ blocks: [], activeIndex: 0, cachedAnchorIds: new Set(), targetLang: 'zh-CN', documentTitle: '   ' }).flat().length,
    0,
  );

  // Heading-only single-block document must not emit duplicate title + heading anchors.
  const singleHeading = [{ id: 'rvp-1', kind: 'heading', plainText: 'Same Title', markdown: '# Same Title' }];
  assert.deepEqual(
    buildTranslationBatches({ blocks: singleHeading, activeIndex: 0, cachedAnchorIds: new Set(), targetLang: 'zh-CN', prioritizeHeadings: true, documentTitle: 'Same Title' }).flat().map((a) => a.anchor_id),
    ['rvp-1'],
  );
  assert.equal(computeTranslationProgress(singleHeading, {}, 'zh-CN', 'Same Title').totalTranslatable, 1);

  // Chinese title is skipped when targetLang is zh-CN and excluded from progress count.
  const zhBatches = buildTranslationBatches({
    blocks: [{ id: 'en1', kind: 'paragraph', markdown: 'Needs translation into Chinese.' }],
    activeIndex: 0,
    cachedAnchorIds: new Set(),
    targetLang: 'zh-CN',
    prioritizeHeadings: true,
    documentTitle: '中文主标题无需再翻',
  });
  assert.deepEqual(zhBatches.flat().map((a) => a.anchor_id), ['en1']);
  assert.deepEqual(computeTranslationProgress(blocks, {
    [titleAnchor]: {
      anchor_id: titleAnchor,
      target_lang: 'zh-CN',
      model_version: 'm1',
      translated_text: '论文主标题',
    },
  }, 'zh-CN', title), {
    totalTranslatable: 10,
    translatedCount: 1,
    skippedCount: 0,
  });
  assert.deepEqual(computeTranslationProgress(blocks, {}, 'zh-CN', '中文主标题'), {
    totalTranslatable: 9,
    translatedCount: 0,
    skippedCount: 0,
  });
});
