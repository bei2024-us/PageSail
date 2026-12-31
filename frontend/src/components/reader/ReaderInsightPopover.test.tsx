import assert from 'node:assert/strict';
import test from 'node:test';
import { createRef } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ReaderInsightPopover } from './ReaderInsightPopover';

test('ReaderInsightPopover renders editorial card with cleaned excerpt, valid markup, and actions', () => {
  const triggerRef = createRef<HTMLElement | null>();
  const html = renderToStaticMarkup(
    <ReaderInsightPopover
      open
      anchorRect={null}
      triggerRef={triggerRef}
      onClose={() => {}}
      onOpenSourceDoc={() => {}}
      onMissingSourceDoc={() => {}}
      onOpenAllClues={() => {}}
      inspectorOpen={false}
      insight={{
        text: '## Related Note\nA-Mem: Agentic Memory<sup>1</sup> for LLM Agents has $x^2 + y$ and a<b and c>d.',
        docId: 'main-doc',
        chunkId: 'c-1',
        phrase: 'Skill Library',
        sourceLabel: '云端增强',
        relatedCount: 3,
        paragraphId: 'p-1',
        citations: [
          {
            id: 'c-1',
            title: 'A-Mem: Agentic Memory for LLM Agents',
            docId: 'doc-123',
            content: 'raw snippet',
            sectionTitle: '3.1 Memory Evolution',
            sourceLabel: '云端增强',
          },
        ],
      }}
    />,
  );

  assert.match(html, /role="dialog"/);
  assert.match(html, /aria-label="思跃关联洞察"/);
  assert.match(html, /思跃关联/);
  assert.match(html, /云端增强/);
  assert.match(html, /关于.*Skill Library.*的跨文线索/);
  // No escaped raw `<sup>` text; valid semantic `<sup>` element renders properly.
  assert.doesNotMatch(html, /&lt;sup/i);
  assert.match(html, /<sup>1<\/sup>/);
  assert.match(html, /A-Mem: Agentic Memory for LLM Agents/);
  assert.match(html, /3\.1 Memory Evolution/);
  assert.match(html, /aria-label="关闭关联洞察"/);
  assert.match(html, /跳转原文/);
  assert.match(html, /在研读栏查看全部 3 条线索/);
  assert.match(html, /min-h-11/);
  // No legacy bottom-sheet classes or hardcoded backdrop color.
  assert.doesNotMatch(html, /h-\[55vh\]/);
  assert.doesNotMatch(html, /rounded-t-\[32px\]/);
  assert.doesNotMatch(html, /bg-white\/90/);
  assert.doesNotMatch(html, /bg-black\/25/);
  // Citation button contains phrasing-only elements (no nested <div>).
  const buttons = html.match(/<button\b[\s\S]*?<\/button>/g) || [];
  const citationBtn = buttons.find((btn) => btn.includes('跳转原文'));
  assert.ok(citationBtn);
  assert.doesNotMatch(citationBtn, /<div\b/i);
});

test('ReaderInsightPopover uses same-doc phrasing and hides all-clues CTA when appropriate', () => {
  const triggerRef = createRef<HTMLElement | null>();
  const baseInsight = {
    text: 'Single related passage with x<sup>2</sup> + y.',
    phrase: 'Memory',
    sourceLabel: '本地联想',
    relatedCount: 3,
    citations: [{ id: 'c-1', title: 'Doc One', docId: 'doc-1', content: 'Single related passage.' }],
  };

  const openInspectorHtml = renderToStaticMarkup(
    <ReaderInsightPopover
      open
      anchorRect={null}
      triggerRef={triggerRef}
      onClose={() => {}}
      onOpenSourceDoc={() => {}}
      onMissingSourceDoc={() => {}}
      onOpenAllClues={() => {}}
      inspectorOpen
      insight={baseInsight}
    />,
  );
  assert.doesNotMatch(openInspectorHtml, /在研读栏查看全部/);

  const sameDocHtml = renderToStaticMarkup(
    <ReaderInsightPopover
      open
      anchorRect={null}
      triggerRef={triggerRef}
      onClose={() => {}}
      onOpenSourceDoc={() => {}}
      onMissingSourceDoc={() => {}}
      inspectorOpen={false}
      insight={{ ...baseInsight, isSameDoc: true, relatedCount: 1 }}
    />,
  );
  assert.match(sameDocHtml, /的文内呼应/);
  assert.doesNotMatch(sameDocHtml, /的跨文线索/);
  assert.doesNotMatch(sameDocHtml, /在研读栏查看全部/);
  assert.match(sameDocHtml, /<sup>2<\/sup>/);
});

test('ReaderInsightPopover renders nothing when closed', () => {
  const triggerRef = createRef<HTMLElement | null>();
  const html = renderToStaticMarkup(
    <ReaderInsightPopover
      open={false}
      anchorRect={null}
      triggerRef={triggerRef}
      onClose={() => {}}
      onOpenSourceDoc={() => {}}
      onMissingSourceDoc={() => {}}
      insight={null}
    />,
  );
  assert.equal(html, '');
});
