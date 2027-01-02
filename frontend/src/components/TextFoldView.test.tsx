import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import { ReaderBlockView } from './ReaderContentBlocks';
import { TextFoldToggle, TextFoldView } from './TextFoldView';
import { ReaderStructureRail } from './reader/ReaderStructureRail';
import { TextFoldStreamBanner } from './reader/TextFoldStreamBanner';
import type { ReaderBlock } from '../lib/readerBlocks';
import type { ResolvedParagraphFold } from '../lib/textFold';

const SAMPLE_BLOCK: ReaderBlock = {
  id: 'rvp-abc1234',
  legacyId: 'p1',
  kind: 'paragraph',
  markdown: 'Background sentence one. Core claim sentence two. Detail sentence three.',
  plainText: 'Background sentence one. Core claim sentence two. Detail sentence three.',
};

const SAMPLE_FOLD: ResolvedParagraphFold = {
  anchor_id: 'rvp-abc1234',
  heading_path: 'Intro',
  takeaway: '本段阐述核心观点及其实验意义。',
  brief_text: 'Core claim sentence two.',
  brief_indices: [1],
  sentence_count: 3,
  source_mode: 'ai',
  foldable: true,
  page_index: 0,
};

test('TextFoldToggle and ReaderStructureRail render all 4 semantic zoom levels', () => {
  const toggleHtml = renderToStaticMarkup(
    React.createElement(TextFoldToggle, {
      level: 'l2_takeaway',
      onChange: () => {},
    }),
  );
  const toggleLabels = [...toggleHtml.matchAll(/<button[^>]*>([^<]+)<\/button>/g)].map((m) => m[1]);
  assert.deepEqual(toggleLabels, ['导览', '要点', '关键句', '原文']);

  const railHtml = renderToStaticMarkup(
    React.createElement(ReaderStructureRail, {
      open: true,
      onClose: () => {},
      showFoldToggle: true,
      textFoldLevel: 'l3_brief',
      onChangeFoldLevel: () => {},
      outlineContent: React.createElement('div', null, 'outline'),
      wordCount: 1000,
      estMinutes: 4,
    }),
  );
  assert.match(railHtml, /阅读层次/);
  const railButtons = [...railHtml.matchAll(/<button[^>]*>([^<]+)<\/button>/g)]
    .map((m) => m[1])
    .filter((label) => ['导览', '要点', '关键句', '原文'].includes(label));
  assert.deepEqual(railButtons, ['导览', '要点', '关键句', '原文']);
  assert.match(railHtml, /键 1–4/);
});

test('TextFoldStreamBanner renders rule preview, AI cache, stale, override, and offline states', () => {
  const ruleHtml = renderToStaticMarkup(
    React.createElement(TextFoldStreamBanner, {
      level: 'l2_takeaway',
      aiCount: 0,
      foldableCount: 12,
      isStale: false,
      allowRemoteFetch: true,
      generatingFolds: false,
      overrideCount: 0,
      error: null,
      onGenerateFolds: () => {},
      onResetOverrides: () => {},
    }),
  );
  assert.match(ruleHtml, /快速预览/);
  assert.match(ruleHtml, /联网梳理要点/);
  assert.doesNotMatch(ruleHtml, /rule-v1/);

  const cachedHtml = renderToStaticMarkup(
    React.createElement(TextFoldStreamBanner, {
      level: 'l3_brief',
      aiCount: 12,
      foldableCount: 12,
      isStale: false,
      allowRemoteFetch: true,
      generatingFolds: false,
      overrideCount: 2,
      error: null,
      onGenerateFolds: () => {},
      onResetOverrides: () => {},
    }),
  );
  assert.match(cachedHtml, /已梳理 12\/12 段/);
  assert.doesNotMatch(cachedHtml, /qwen-flash|rule-v1/);
  assert.match(cachedHtml, /恢复统一 \(2\)/);
  assert.match(cachedHtml, /重新梳理/);

  const offlineHtml = renderToStaticMarkup(
    React.createElement(TextFoldStreamBanner, {
      level: 'l2_takeaway',
      aiCount: 0,
      foldableCount: 5,
      isStale: false,
      allowRemoteFetch: false,
      generatingFolds: false,
      overrideCount: 0,
      error: null,
      onGenerateFolds: () => {},
      onResetOverrides: () => {},
    }),
  );
  assert.match(offlineHtml, /离线预览/);
  assert.doesNotMatch(offlineHtml, /联网梳理要点/);
});

test('ReaderBlockView renders L2 takeaway, L3 verbatim brief, and L4 translated in-place expansion', () => {
  const baseProps = {
    block: SAMPLE_BLOCK,
    isDarkMode: false,
    isDeferred: false,
    isWormholeHit: false,
    shouldShowRagVisibility: false,
    ragRenderKey: '',
    ragVisibilityStatus: null,
    annotationItems: undefined,
    documentImageAssetsVersion: '',
    renderBlockBody: (b: ReaderBlock) => React.createElement('p', null, b.markdown),
    renderRagVisibilityStatus: () => null,
    onRecallJump: () => {},
    onRemoveAnnotation: () => {},
    paragraphFoldData: SAMPLE_FOLD,
    onChangeParagraphFoldLevel: () => {},
  };

  const l2Html = renderToStaticMarkup(
    React.createElement(ReaderBlockView, {
      ...baseProps,
      globalFoldLevel: 'l2_takeaway',
      paragraphFoldLevel: 'l2_takeaway',
    }),
  );
  assert.match(l2Html, /data-testid="reader-fold-takeaway"/);
  assert.match(l2Html, /本段阐述核心观点及其实验意义。/);
  assert.match(l2Html, /关键句/);
  assert.doesNotMatch(l2Html, /AI 挑句|规则摘句|rule-v1/);

  const l3Html = renderToStaticMarkup(
    React.createElement(ReaderBlockView, {
      ...baseProps,
      globalFoldLevel: 'l3_brief',
      paragraphFoldLevel: 'l3_brief',
    }),
  );
  assert.match(l3Html, /data-testid="reader-fold-brief"/);
  assert.match(l3Html, /Core claim sentence two\./);
  assert.match(l3Html, /展开原文（共 3 句）/);
  assert.doesNotMatch(l3Html, /AI 挑句|规则摘句|rule-v1/);

  const l4ExpandedHtml = renderToStaticMarkup(
    React.createElement(ReaderBlockView, {
      ...baseProps,
      globalFoldLevel: 'l2_takeaway',
      paragraphFoldLevel: 'l4_full',
      isParagraphFoldOverridden: true,
      translationViewMode: 'bilingual',
      translatedText: '这是译文内容。',
    }),
  );
  assert.match(l4ExpandedHtml, /Background sentence one/);
  assert.match(l4ExpandedHtml, /这是译文内容。/);
  assert.match(l4ExpandedHtml, /已就地展开原文/);
  assert.match(l4ExpandedHtml, /收为关键句/);
});

test('TextFoldView renders L1 map with bridge to semantic zoom L2/L3', () => {
  const html = renderToStaticMarkup(
    React.createElement(TextFoldView, {
      title: 'Test Paper',
      blocks: [SAMPLE_BLOCK],
      documentPurpose: 'study',
      guide: null,
      generatingMap: false,
      generatingFolds: false,
      aiFoldCount: 1,
      foldableCount: 1,
      foldsStale: false,
      error: null,
      allowRemoteFetch: true,
      onGenerateMap: () => {},
      onGenerateFolds: () => {},
      onJumpToAnchor: () => {},
      onSwitchLevel: () => {},
    }),
  );
  assert.match(html, /全文导览/);
  assert.match(html, /查看要点/);
  assert.match(html, /查看关键句/);
});

test('ReaderBlockView blocks remote images inside AI-generated takeaway', () => {
  const html = renderToStaticMarkup(
    React.createElement(ReaderBlockView, {
      block: SAMPLE_BLOCK,
      isDarkMode: false,
      isDeferred: false,
      isWormholeHit: false,
      shouldShowRagVisibility: false,
      ragRenderKey: '',
      ragVisibilityStatus: null,
      annotationItems: undefined,
      documentImageAssetsVersion: '',
      renderBlockBody: (b: ReaderBlock) => React.createElement('p', null, b.markdown),
      renderRagVisibilityStatus: () => null,
      onRecallJump: () => {},
      onRemoveAnnotation: () => {},
      paragraphFoldData: {
        ...SAMPLE_FOLD,
        takeaway: '摘要 ![track](https://evil.invalid/pixel.png) 结尾',
      },
      globalFoldLevel: 'l2_takeaway',
      paragraphFoldLevel: 'l2_takeaway',
      onChangeParagraphFoldLevel: () => {},
    }),
  );
  assert.doesNotMatch(html, /<img/i);
  assert.doesNotMatch(html, /evil\.invalid/i);
});

test('TextFoldView recovers cached chopped rule-v1 formulas into KaTeX cards without leaking raw LaTeX', () => {
  const f1 =
    '$$\n\\displaystyle={\\color[rgb]{0.25,0.1,1}\\text{LLM}}({\\color[rgb]{0.132,0.545,0.132}\\textbf{\\text{Prompt}}}+\\text{Question}),\n$$';
  const f2 =
    '$$\n\\theta_{\\text{new}}={\\color[rgb]{0.25,0.1,1}\\text{GradientDescent.step}}(\\theta,\\frac{\\partial\\mathcal{L}}{\\partial\\theta})=\\theta-\\frac{\\partial\\mathcal{L}}{\\partial\\theta}.\n$$';
  const f3 =
    '$$\nv={\\color[rgb]{0.25,0.1,1}f_{v}}(\\text{PredecessorsOf}(v))\\ \\ \\forall v\\in\\mathcal{V}\n$$';
  const blocks: ReaderBlock[] = [
    { id: 'rvp-h1', legacyId: 'p1', kind: 'heading', markdown: '#### Example optimizer.', plainText: 'Example optimizer.' },
    { id: 'rvp-f1', legacyId: 'p2', kind: 'paragraph', markdown: f1, plainText: f1 },
    { id: 'rvp-f2', legacyId: 'p3', kind: 'paragraph', markdown: f2, plainText: f2 },
    { id: 'rvp-f3', legacyId: 'p4', kind: 'paragraph', markdown: f3, plainText: f3 },
  ];
  const html = renderToStaticMarkup(
    React.createElement(TextFoldView, {
      title: 'TextGrad',
      blocks,
      documentPurpose: 'study',
      guide: {
        id: 'g1',
        device_uuid: 'd1',
        doc_id: 'doc1',
        guide_version: 'v1',
        model_name: 'rule-v1',
        skeleton: [
          {
            heading: 'Intro',
            summary: 'Summary ending with chopped math $x_{new} + \\frac{1',
            anchor_id: 'rvp-h1',
            page_index: null,
          },
        ],
        difficulty_items: [
          {
            title: '$$\n\\displaystyle={\\color[rgb]{0.25,0.1,1}\\text{LLM}}({\\color[rgb]{0.132,0.545,0.132}\\textb',
            reason: '核对公式中的变量、条件与推导。',
            anchor_id: 'rvp-f1',
            page_index: null,
            level: 'formula',
          },
          {
            title: '$$\n\\theta_{\\text{new}}={\\color[rgb]{0.25,0.1,1}\\text{GradientDescent.step}}(\\theta,\\frac{\\',
            reason: '核对公式中的变量、条件与推导。',
            anchor_id: 'rvp-f2',
            page_index: null,
            level: 'formula',
          },
          {
            title: '$$\nv={\\color[rgb]{0.25,0.1,1}f_{v}}(\\text{PredecessorsOf}(v))\\ \\ \\forall v\\in\\mathcal{V}\n$',
            reason: '核对公式中的变量、条件与推导。',
            anchor_id: 'rvp-f3',
            page_index: null,
            level: 'formula',
          },
        ],
        prerequisite_concepts: [],
        status: 'ready',
        l2_brief: [],
      },
      generatingMap: false,
      generatingFolds: false,
      aiFoldCount: 0,
      foldableCount: 3,
      foldsStale: false,
      error: null,
      allowRemoteFetch: true,
      onGenerateMap: () => {},
      onGenerateFolds: () => {},
      onJumpToAnchor: () => {},
      onSwitchLevel: () => {},
    }),
  );
  assert.equal((html.match(/class="katex"/g) || []).length, 3);
  assert.doesNotMatch(html, /katex-error/);
  assert.doesNotMatch(html, /#cc0000/i);
  const visibleHtml = html.replace(/<span class="katex-mathml">[\s\S]*?<\/span>/g, '');
  assert.doesNotMatch(visibleHtml, /\\displaystyle=/);
  assert.doesNotMatch(visibleHtml, /\\color\[rgb\]/);
  assert.doesNotMatch(visibleHtml, /\\textb/);
  assert.doesNotMatch(visibleHtml, /x_\{new\}/);
  assert.match(visibleHtml, /公式 · Example optimizer\./);
});
