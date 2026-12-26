import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ReactMarkdown from 'react-markdown';
import rehypeKatex from 'rehype-katex';
import rehypeRaw from 'rehype-raw';
import rehypeSanitize from 'rehype-sanitize';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import { MathRichText } from '../components/MathRichText';
import { readerSanitizeSchema } from './readerSanitizeSchema';
import { sanitizeExternalHref } from './safeUrl';

const renderReader = (markdown: string, inspectAnchor?: (id?: string, name?: string) => void) =>
  renderToStaticMarkup(createElement(ReactMarkdown, {
    children: markdown,
    remarkPlugins: [remarkGfm, remarkMath],
    rehypePlugins: [
      rehypeRaw,
      [rehypeSanitize, readerSanitizeSchema],
      [rehypeKatex, { strict: false, throwOnError: false }],
    ],
    components: {
      a: ({ href, children, id, node }) => {
        // Reader discards these attributes, so inspect them before the safe-link renderer.
        const name = node?.properties.name;
        inspectAnchor?.(id, typeof name === 'string' ? name : undefined);
        const safeHref = sanitizeExternalHref(href);
        return safeHref
          ? createElement('a', { href: safeHref, target: '_blank', rel: 'noopener noreferrer' }, children)
          : createElement('span', null, children);
      },
    },
  }));

test('Reader removes executable markup, unsafe URLs and imported positioning styles', () => {
  for (const input of [
    '<script>alert(1)</script>',
    '<img src=x onerror=alert(1)>',
    '<svg onload=alert(1)>',
    '<iframe src="javascript:alert(1)">',
    '[click](javascript:alert(1))',
    '<a href="data:text/html,<script>alert(1)</script>">x</a>',
  ]) {
    assert.doesNotMatch(renderReader(input), /<script|<svg|<iframe|onerror|onload|javascript:|data:|alert\(|<a\b/i, input);
  }
  const span = renderReader('<span style="position:fixed;background:url(https://evil.example/leak)">hi</span>');
  assert.match(span, /<span>hi<\/span>/);
  assert.doesNotMatch(span, /style=|evil\.example/);
  assert.deepEqual(readerSanitizeSchema.protocols.href, ['http', 'https', 'mailto']);
  assert.deepEqual(readerSanitizeSchema.protocols.src, ['http', 'https']);
});

test('Reader keeps only semantic and code class allowlists', () => {
  const html = renderReader(
    '<div class="language-js evil">code</div><span class="footnotes">notes</span><span class="math-inline">x</span>' +
    '<table class="evil"><tr class="evil"><td class="evil">1</td></tr></table>',
  );
  assert.match(html, /<div(?: class="")?>code<\/div>/);
  assert.match(html, /<span class="footnotes">notes<\/span>/);
  assert.doesNotMatch(html, /class="evil"/);
  assert.doesNotMatch(html, /language-js/);
});

test('Reader prefixes clobbering anchor attributes before dropping them', () => {
  const anchors: unknown[] = [];
  const html = renderReader('<a id="location" name="location">x</a>', (id, name) => anchors.push([id, name]));
  assert.deepEqual(anchors, [['user-content-location', 'user-content-location']]);
  assert.match(html, /<span>x<\/span>/);
});

test('Reader preserves KaTeX positioning after sanitizing inline and display math', () => {
  const inline = renderReader(String.raw`$W = W_0 + \frac{\alpha}{r}BA$`);
  assert.match(inline, /class="katex"/);
  assert.match(inline, /<math\b/);
  assert.match(inline, /<span[^>]+style="[^"]*height:/);
  const block = renderReader('$$\n\\text{Attention}(Q,K,V)\n$$');
  assert.match(block, /class="katex-display"/);
  assert.match(block, /<math\b/);
  const structured = renderReader(String.raw`$\sqrt{x}$ $$\begin{matrix}1 & 2 \\ 3 & 4\end{matrix}$$`);
  assert.match(structured, /class="katex"/);
  assert.match(structured, /<mtable\b/);
});

test('Reader preserves GFM tables, safe links and figures', () => {
  const html = renderReader('| A | B |\n| --- | --- |\n| 1 | 2 |\n\n[go](https://example.org/path)\n\n' +
    '<figure><img src="https://example.org/a.png"><figcaption>Caption</figcaption></figure>');
  assert.match(html, /<table>[\s\S]*<td>2<\/td>/);
  assert.match(html, /href="https:\/\/example.org\/path" target="_blank" rel="noopener noreferrer"/);
  assert.match(html, /<figure><img [^>]*src="https:\/\/example.org\/a.png"[^>]*><figcaption>Caption<\/figcaption>/);
});

test('MathRichText guards block links and keeps inline links non-clickable', () => {
  const text = '[bad](javascript:alert(1)) [go](https://example.org/path) [other](//example.org/path)';
  const block = renderToStaticMarkup(createElement(MathRichText, { text }));
  assert.match(block, /<span>bad<\/span>/);
  assert.match(block, /<span>other<\/span>/);
  assert.doesNotMatch(block, /javascript:/i);
  assert.match(block, /href="https:\/\/example.org\/path" target="_blank" rel="noopener noreferrer"/);
  assert.doesNotMatch(renderToStaticMarkup(createElement(MathRichText, { text, inline: true })), /<a\b/);
});
