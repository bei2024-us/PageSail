import assert from 'node:assert/strict';
import test from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { MathRichText } from './MathRichText';

const render = (text: string, inline = false) =>
  renderToStaticMarkup(<MathRichText text={text} inline={inline} />);

test('MathRichText keeps currency and env vars literal without KaTeX', () => {
  for (const text of ['$100 to $200', '$100 至 $200', '价格从 $100 涨到 $200。', '$HOME and $PATH', '价格为 $100 左右。']) {
    const html = render(text);
    assert.equal((html.match(/class="katex"/g) || []).length, 0, text);
  }
  const mixed = render('价格 $100 至 $200，公式 $W_0 + A$ 成立');
  assert.equal((mixed.match(/class="katex"/g) || []).length, 1);
  assert.match(mixed, /\$100/);
  assert.match(mixed, /\$200/);
});

test('MathRichText renders math, GFM, and multiline environments in block mode', () => {
  const html = render([
    '$ W = W_0 + \\frac{\\alpha}{r}BA $',
    '\\(x^2\\)',
    '\\[a+b\\]',
    'Attention(Q, K, V) = softmax(QK^T / sqrt(d_k)) V',
    '\\begin{align} a &= b \\\\ c &= d \\end{align}',
    '',
    '| A | B |',
    '| --- | --- |',
    '| 1 | 2 |',
    '',
    '~~old~~',
    '',
    '- [x] done',
  ].join('\n'));
  assert.ok((html.match(/class="katex"/g) || []).length >= 5);
  assert.match(html, /<table>/);
  assert.match(html, /<del>old<\/del>/);
  assert.match(html, /<input type="checkbox"/);
});

test('MathRichText inline mode maps block markdown to inline-safe elements', () => {
  const html = render('##### h5\n\n---\n\n~~old~~\n\n| A | B |\n| --- | --- |\n| 1 | 2 |', true);
  assert.doesNotMatch(html, /<(?:h5|hr|table)(?:\s|>)/);
});

test('MathRichText forwards document image and paragraph renderers for translated Markdown', () => {
  const html = renderToStaticMarkup(
    <MathRichText text="![图一](images/1.png)" components={{
      p: ({ children }) => <div>{children}</div>,
      img: ({ src, alt }) => <figure data-asset={src}>{alt}</figure>,
    }} />,
  );
  assert.match(html, /<div><figure data-asset="images\/1.png">图一<\/figure><\/div>/);
});

test('MathRichText renders standalone single-line $$...$$ as katex-display', () => {
  const html = render('$$\\mathbf{M} = \\begin{pmatrix} a & b \\\\ c & d \\end{pmatrix}$$');
  assert.match(html, /class="katex-display"/);
});

test('MathRichText safely renders raw HTML sup/table with colSpan/rowSpan and strips script', () => {
  const html = render([
    'Author<sup>1</sup><script>alert(1)</script>',
    '',
    '<table><tr><td rowspan="2">A</td><td colspan="2">B</td></tr><tr><td>C</td><td>D</td></tr></table>',
  ].join('\n'));
  assert.match(html, /<sup>1<\/sup>/);
  assert.match(html, /<td[^>]*rowSpan="2"[^>]*>A<\/td>/i);
  assert.match(html, /<td[^>]*colSpan="2"[^>]*>B<\/td>/i);
  assert.doesNotMatch(html, /<script/i);
  assert.doesNotMatch(html, /alert\(1\)/);
});
