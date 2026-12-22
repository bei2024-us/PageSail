import assert from 'node:assert/strict';
import test from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import ReactMarkdown from 'react-markdown';

import { ReaderMarkdownParagraph } from './ReaderMarkdownParagraph';

const render = (markdown: string) => renderToStaticMarkup(
  <ReactMarkdown components={{
    p: ({ children, node }) => (
      <ReaderMarkdownParagraph node={node} isDarkMode={false}>{children}</ReaderMarkdownParagraph>
    ),
    img: ({ alt }) => <figure data-reader-image="true"><img alt={alt || ''} /></figure>,
  }}>
    {markdown}
  </ReactMarkdown>,
);

test('MinerU image and adjacent caption remain in order without nesting a figure in p', () => {
  const html = render('![](images/figure-2.jpg)\nFigure 2. Overview of the architecture.');
  assert.match(html, /<div[^>]*><figure data-reader-image="true">/);
  assert.ok(html.indexOf('<figure') < html.indexOf('Figure 2. Overview'));
  assert.doesNotMatch(html, /<p[^>]*>\s*<figure/);
});

test('ordinary Markdown paragraphs retain paragraph markup', () => {
  const html = render('The method improves the baseline.');
  assert.match(html, /^<p[^>]*>The method improves the baseline\.<\/p>$/);
});
