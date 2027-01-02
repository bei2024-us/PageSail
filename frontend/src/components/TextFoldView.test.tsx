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
  assert.match(toggleHtml, /L1 地图/);
  assert.match(toggleHtml, /L2 主线/);
  assert.match(toggleHtml, /L3 承重句/);
  assert.match(toggleHtml, /L4 原文/);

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
  assert.match(railHtml, /语义缩放层级/);
  assert.match(railHtml, /L1 地图/);
  assert.match(railHtml, /L2 主线/);
  assert.match(railHtml, /L3 承重句/);
  assert.match(railHtml, /L4 原文/);
  assert.match(railHtml, /键 1–4/);
});

test('TextFoldStreamBanner renders rule preview, AI cache, stale, override, and offline states', () => {
  const ruleHtml = renderToStaticMarkup(
    React.createElement(TextFoldStreamBanner, {
      level: 'l2_takeaway',
      aiCount: 0,
      foldableCount: 12,
      isStale: false,
      modelName: null,
      allowRemoteFetch: true,
      generatingFolds: false,
      overrideCount: 0,
      error: null,
      onGenerateFolds: () => {},
      onResetOverrides: () => {},
    }),
  );
  assert.match(ruleHtml, /规则预览（未调用 AI）/);
  assert.match(ruleHtml, /AI 语义分析/);

  const cachedHtml = renderToStaticMarkup(
    React.createElement(TextFoldStreamBanner, {
      level: 'l3_brief',
      aiCount: 12,
      foldableCount: 12,
      isStale: false,
      modelName: 'qwen-flash',
      allowRemoteFetch: true,
      generatingFolds: false,
      overrideCount: 2,
      error: null,
      onGenerateFolds: () => {},
      onResetOverrides: () => {},
    }),
  );
  assert.match(cachedHtml, /AI 已缓存 · qwen-flash · 12\/12 段/);
  assert.match(cachedHtml, /恢复统一 \(2\)/);
  assert.match(cachedHtml, /重新分析/);

  const offlineHtml = renderToStaticMarkup(
    React.createElement(TextFoldStreamBanner, {
      level: 'l2_takeaway',
      aiCount: 0,
      foldableCount: 5,
      isStale: false,
      modelName: null,
      allowRemoteFetch: false,
      generatingFolds: false,
      overrideCount: 0,
      error: null,
      onGenerateFolds: () => {},
      onResetOverrides: () => {},
    }),
  );
  assert.match(offlineHtml, /离线本地规则/);
  assert.doesNotMatch(offlineHtml, /AI 语义分析/);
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
  assert.match(l2Html, /承重句/);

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
  assert.match(l4ExpandedHtml, /收为承重句/);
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
  assert.match(html, /L1 骨架与难点地图/);
  assert.match(html, /进入 L2 主线/);
  assert.match(html, /进入 L3 承重句/);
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
