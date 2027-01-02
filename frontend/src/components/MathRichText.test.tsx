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

test('MathRichText renders real-world arXiv/LaTeXML and MinerU formulas without katex-error', () => {
  const formulas: Array<[string, number]> = [
    ['$$\n\\theta_{\\text{new}}={\\color[rgb]{0.25,0.1,1}\\text{GradientDescent.step}}(\\theta,\\frac{\\partial\\mathcal{L}}{\\partial\\theta})=\\theta-\\frac{\\partial\\mathcal{L}}{\\partial\\theta}.\n$$', 1],
    ['Mean dose [Gy] $\\downarrow$ | $\\textbf{D}_{5}$$\\downarrow$ | $\\textbf{D}_{50}$$\\downarrow$', 5],
    ['$$\nR_{t}=\\text{Top-}k_{m_{i}\\in M_{t}}\\penalty\\ \\phi(x_{t},m_{i}).\n$$', 1],
    ['$$\nB P = \\left\\{ \\begin{array}{l l} 1 & \\text {if c > r} \\\\ e ^ {1 - r / c} & \\text {if c\\leq r} \\end{array} \\right.\\tag{15}\n$$', 1],
    ['where $s_{i,t}^{k}=\\frac{\\pi_{\\theta}(o_{i,t}^{k}|q^{k},{\\color[rgb]{1,0,0}\\mathcal{M}_{i}^{k}},o_{i,<t}^{k})}{\\pi_{\\theta_{old}}(o_{i,t}^{k}|q^{k},{\\color[rgb]{1,0,0}\\mathcal{M}_{i}^{k}},o_{i,<t}^{k}))}$', 1],
    ['$\\text{if c\\leq r and b\\geq 0}$', 1],
  ];
  for (const [formula, expectedCount] of formulas) {
    const html = render(formula);
    assert.equal((html.match(/class="katex"/g) || []).length, expectedCount, formula);
    assert.doesNotMatch(html, /katex-error/, formula);
    assert.doesNotMatch(html, /#cc0000/i, formula);
  }

  // Ensure stripping \penalty does not turn \in into \int (semantic corruption check).
  const membership = render('$x\\in\\penalty0t$');
  assert.doesNotMatch(membership, /katex-error/);
  assert.doesNotMatch(membership, /\\int/);
  assert.match(membership, /\\in t/);

  // Ensure empty sanitized math does not swallow the following paragraph.
  const following = render('$\\penalty0$\n\nFollowing text with $x$.');
  assert.equal((following.match(/class="katex"/g) || []).length, 1);
  assert.match(following, /Following text with/);

  // Ensure inline mode also renders cleanly without katex-error.
  const inlineHtml = render('$\\alpha\\penalty0x$ and $\\color[rgb]{0.25,0.1,1}y$', true);
  assert.equal((inlineHtml.match(/class="katex"/g) || []).length, 2);
  assert.doesNotMatch(inlineHtml, /katex-error/);

  // Ensure numeric-starting math after stripped \penalty stays rendered as KaTeX.
  const numericMath = render('$\\penalty0 1 + \\alpha$ and $\\penalty0 2 \\times 3$');
  assert.equal((numericMath.match(/class="katex"/g) || []).length, 2);
  assert.doesNotMatch(numericMath, /katex-error/);

  // Ensure backend-emitted literal dollar before inline math keeps math rendering intact.
  const usdMath = render('USD$ $x$');
  assert.equal((usdMath.match(/class="katex"/g) || []).length, 1);
  assert.match(usdMath, /USD\$/);
});

test('MathRichText lifts dark-mode authored colors while preserving light-mode originals', () => {
  const sample = '$$\\theta_{\\text{new}}={\\color[rgb]{0.25,0.1,1}\\text{GradientDescent.step}}(\\theta) + {\\color[rgb]{0,0,0.5}\\text{TGD}}$$';
  const lightHtml = renderToStaticMarkup(<MathRichText text={sample} darkMode={false} />);
  const darkHtml = renderToStaticMarkup(<MathRichText text={sample} darkMode={true} />);

  const lightVisible = lightHtml.replace(/<span class="katex-mathml">[\s\S]*?<\/span>/g, '');
  const darkVisible = darkHtml.replace(/<span class="katex-mathml">[\s\S]*?<\/span>/g, '');

  assert.match(lightVisible, /#401aff/i);
  assert.match(lightVisible, /#000080/i);
  assert.doesNotMatch(darkVisible, /#401aff/i);
  assert.doesNotMatch(darkVisible, /#000080/i);
  assert.match(darkHtml, /class="katex"/);
  assert.doesNotMatch(darkHtml, /katex-error/);
});
