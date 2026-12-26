import assert from 'node:assert/strict';
import test from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { ReaderOutlineContents } from './ReaderOutlineContents';

test('outline uses tabular figures for both the rounded percentage and one-based block count', () => {
  const blocks = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
  const html = renderToStaticMarkup(
    <ReaderOutlineContents items={[]} blocks={blocks} currentIndex={1} activeId="b" onJump={() => {}} />,
  );
  assert.match(html, /role="progressbar" aria-label="阅读进度"[^>]*aria-valuenow="67"/);
  assert.match(html, /<b class="tabular-nums">67%<\/b>/);
  assert.match(html, /<small class="tabular-nums">2 \/ 3 段<\/small>/);
});
