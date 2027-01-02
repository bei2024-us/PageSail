import assert from 'node:assert/strict';
import test from 'node:test';
import { mathAwareExcerpt, normalizeMathText } from './mathText';

test('normalizeMathText preserves existing inline LaTeX math untouched', () => {
  const input = 'LoRA 的核心公式为 $W = W_0 + \\frac{\\alpha}{r}BA$，其中 $W_0$ 是冻结的基础权重，$A$ 和 $B$ 是待训练的低秩矩阵。';
  assert.equal(normalizeMathText(input), input);
  assert.equal(normalizeMathText(input, { inline: true }), input);
});

test('normalizeMathText converts \\[...\\] and \\(...\\) and flattens block math in inline mode', () => {
  assert.equal(normalizeMathText('见 \\(x^2 + y^2 = r^2\\)。'), '见 $x^2 + y^2 = r^2$。');
  assert.equal(normalizeMathText('公式：\\[a + b\\]'), '公式：$$a + b$$');
  assert.equal(normalizeMathText('公式：\n$$\na +\nb\n$$', { inline: true }), '公式：\n$a + b$');
  assert.equal(normalizeMathText('公式：\\[\\frac{1}{2}\\]', { inline: true }), '公式：$\\frac{1}{2}$');
});

test('normalizeMathText upgrades bare Attention equation and standalone sqrt(d_k)', () => {
  const input = '核心公式为 Attention(Q, K, V) = softmax(QK^T / sqrt(d_k)) V。除以 sqrt(d_k) 可防止点积方差随维度增长而失控。';
  const output = normalizeMathText(input, { inline: true });
  assert.ok(
    output.includes('$Attention(Q, K, V) = \\operatorname{softmax}\\!\\left(\\frac{QK^\\top}{\\sqrt{d_k}}\\right) V$'),
    `Unexpected Attention output: ${output}`,
  );
  assert.ok(output.includes('除以 $\\sqrt{d_k}$ 可防止'), `Unexpected sqrt output: ${output}`);
});

test('normalizeMathText upgrades bare LoRA equation and Unicode set membership', () => {
  const input = 'LoRA 将权重增量表示为两个低秩矩阵的乘积：W = W_0 + (α/r)BA，其中 A ∈ ℝ^{r×k}，B ∈ ℝ^{d×r}。';
  const output = normalizeMathText(input, { inline: true });
  assert.ok(output.includes('$W = W_0 + (\\alpha/r)BA$'), `Unexpected LoRA equation: ${output}`);
  assert.ok(output.includes('$A \\in \\mathbb{R}^{r \\times k}$'), `Unexpected set A: ${output}`);
  assert.ok(output.includes('$B \\in \\mathbb{R}^{d \\times r}$'), `Unexpected set B: ${output}`);
});

test('normalizeMathText leaves code, config assignments, URLs, and currency untouched', () => {
  const cases = [
    '代码 `W = W_0 + (α/r)BA` 和 `sqrt(d_k)` 不应改写。',
    '```python\nW = W_0 + (α/r)BA\nval = sqrt(d_k)\n```',
    '配置 parse_status = ready，max_tokens = 3000，device_uuid = abc_123。',
    '链接 https://example.com/search?q=a_b&x=1 保持原样。',
    '价格为 \\$100 左右。',
  ];
  for (const input of cases) {
    assert.equal(normalizeMathText(input), input);
  }
});

test('normalizeMathText safely handles truncated and streaming math delimiters', () => {
  const danglingTrailing = '推导过程：$$ W = W_0 + \\frac{\\alpha}{r}BA';
  assert.ok(!normalizeMathText(danglingTrailing).includes('$$'), 'Should not leave dangling unclosed $$');

  const truncatedSuffix = '冻结 $W_0$，仅训练低秩矩阵 $A…';
  const normalized = normalizeMathText(truncatedSuffix, { inline: true });
  assert.ok(normalized.includes('$W_0$'), 'Complete $W_0$ must stay intact');
  assert.ok(normalized.includes('$A…'), 'Unclosed single $ remains literal');

  assert.equal(normalizeMathText(''), '');
});

test('normalizeMathText handles B7 URL parens, B8 Greek spacing, B9 English prose boundary, and B10 LaTeX backticks', () => {
  // B7: URL with balanced parentheses stays intact.
  const urlInput = '参考 https://example.org/a(b)/sqrt(x) 获取更多。';
  assert.equal(normalizeMathText(urlInput), urlInput);

  // B8: Greek letters followed immediately by Latin variables insert a separating space.
  assert.equal(normalizeMathText('W = αx + βy'), '$W = \\alpha x + \\beta y$');

  // B9: Bare equation stops before English prose connectors.
  assert.equal(
    normalizeMathText('y = x^2 where x is positive.'),
    '$y = x^2$ where x is positive.',
  );

  // B10: Inline backticks containing explicit LaTeX commands unwrap to KaTeX math; real code stays untouched.
  assert.equal(
    normalizeMathText('公式为 `W = W_0 + (\\alpha / r) B A`，其中 $W_0$ 冻结。'),
    '公式为 $W = W_0 + (\\alpha / r) B A$，其中 $W_0$ 冻结。',
  );
  assert.equal(normalizeMathText('代码 `const x = a_b` 与 `npm run build` 保持原样。'), '代码 `const x = a_b` 与 `npm run build` 保持原样。');
  assert.equal(normalizeMathText('价格从 $100 涨到 $200。'), '价格从 \\$100 涨到 \\$200。');

  // Spaced inline math delimiters emitted by live LLMs (`$ W = W_0 + (\alpha / r) B A $`).
  assert.equal(
    normalizeMathText('公式为 $ W = W_0 + (\\alpha / r) B A $，其中 $ W_0 $ 冻结，而 $ A $ 和 $ B $ 可训练。'),
    '公式为 $W = W_0 + (\\alpha / r) B A$，其中 $W_0$ 冻结，而 $A$ 和 $B$ 可训练。',
  );
  assert.equal(normalizeMathText('预算 $ 100 $ 元不变。'), '预算 \\$ 100 \\$ 元不变。');
});


test('normalizeMathText escapes currency and env vars without swallowing later math', () => {
  for (const input of ['$100 to $200', '$100 至 $200', '价格从 $100 涨到 $200。', '$HOME and $PATH']) {
    assert.match(normalizeMathText(input), /\\\$/);
  }
  assert.equal(
    normalizeMathText('价格 $100 至 $200，公式 $W_0 + A$ 成立'),
    '价格 \\$100 至 \\$200，公式 $W_0 + A$ 成立',
  );
});

test('normalizeMathText protects both fenced code styles and multiline environments', () => {
  assert.equal(normalizeMathText('```\n$100\n```'), '```\n$100\n```');
  assert.equal(normalizeMathText('~~~\n$HOME and $PATH\n~~~'), '~~~\n$HOME and $PATH\n~~~');
  const block = '\\begin{align}\na &= b \\\\ c &= d\n\\end{align}';
  assert.equal(normalizeMathText(block), `$$\n${block}\n$$`);
  assert.equal(normalizeMathText(block, { inline: true }), '$\\begin{align} a &= b \\\\ c &= d \\end{align}$');
});

test('normalizeMathText scans long spaced dollar runs linearly', () => {
  const start = performance.now();
  normalizeMathText(`$${' '.repeat(2000)}$`);
  assert.ok(performance.now() - start < 50);
});

test('mathAwareExcerpt avoids cutting math and code tokens', () => {
  assert.equal(mathAwareExcerpt('说明 $W_0 + A$ 后续内容', 8, ''), '说明 $W_0 + A$');
  const excerpt = mathAwareExcerpt('说明 $W_0$ 后续内容', 12, '');
  assert.ok(excerpt.startsWith('说明 $W_0$'));
  assert.equal(mathAwareExcerpt('说明 $' + 'x'.repeat(40) + '$ 后续', 12, ''), '说明');
  assert.equal(mathAwareExcerpt('前缀 `const x = 1` 后文', 10, ''), '前缀 `const x = 1`');
  assert.equal(mathAwareExcerpt('短文 $x$ 完整', 100), '短文 $x$ 完整');
});

test('normalizeMathText avoids double-wrapping set membership and preserves text after orphan backtick', () => {
  const combined = normalizeMathText('其中 A ∈ ℝ^{r×k} 且 W = W_0 + (α/r)BA。');
  assert.ok(combined.includes('$A \\in \\mathbb{R}^{r \\times k}$'), combined);
  assert.ok(combined.includes('$W = W_0 + (\\alpha/r)BA$'), combined);
  assert.ok(!combined.includes('$$'), combined);

  const orphan = normalizeMathText('孤立反引号 ` 之后仍有 $W_0$ 与 $100。');
  assert.ok(orphan.includes('$W_0$'), orphan);
  assert.ok(orphan.includes('\\$100'), orphan);

  const standaloneMatrix = '$$\\mathbf{M} = \\begin{pmatrix} a & b \\\\ c & d \\end{pmatrix}$$';
  assert.equal(
    normalizeMathText(standaloneMatrix),
    '$$\n\\mathbf{M} = \\begin{pmatrix} a & b \\\\ c & d \\end{pmatrix}\n$$',
  );
});

test('normalizeMathText converts xcolor optional models for KaTeX inside math spans only', () => {
  const cases: Array<[string, string]> = [
    ['${\\color[rgb]{0.25,0.1,1}\\text{LLM}}(x)$', '${\\color{#401aff}\\text{LLM}}(x)$'],
    ['$\\textcolor[RGB]{255, 0, 128}{y}$', '$\\textcolor{#ff0080}{y}$'],
    ['$\\colorbox[HTML]{0F8}{z}$', '$\\colorbox{#00ff88}{z}$'],
    ['$\\color[html]{#1A2B3C}w$', '$\\color{#1a2b3c}w$'],
    ['$\\color[gray]{0.5}g$', '$\\color{#808080}g$'],
    ['$\\color[cmyk]{0,1,1,0}r$', '$\\color{#ff0000}r$'],
    ['$\\color[named]{blue}b$', '$\\color{blue}b$'],
    ['$\\textcolor[unknown]{foo}{bar}$', '${bar}$'],
    ['$\\color[rgb]{bad}x$', '$x$'],
  ];
  for (const [input, expected] of cases) {
    assert.equal(normalizeMathText(input), expected, input);
    assert.equal(normalizeMathText(expected), expected, `idempotent: ${expected}`);
  }

  // Plain text and code blocks must remain untouched.
  const untouched = [
    '说明文字 \\color[rgb]{0.25,0.1,1} 与 \\penalty10000 保持原样。',
    '```tex\n\\color[rgb]{0.25,0.1,1}\\text{LLM}\n\\penalty\\ \n```',
    '行内代码 `\\color[rgb]{0.25,0.1,1}` 不改写。',
  ];
  for (const input of untouched) {
    assert.equal(normalizeMathText(input), input);
  }
});

test('normalizeMathText strips TeX \\penalty hints, separates adjacent math, and wraps math ops in \\text{}', () => {
  assert.equal(
    normalizeMathText('$$\nR_{t}=\\text{Top-}k_{m_{i}\\in M_{t}}\\penalty\\ \\phi(x_{t},m_{i}).\n$$'),
    '$$\nR_{t}=\\text{Top-}k_{m_{i}\\in M_{t}}\\ \\phi(x_{t},m_{i}).\n$$',
  );
  assert.equal(normalizeMathText('$a\\penalty0 + b\\penalty 10000 + c\\penalty\\@M$'), '$a + b + c$');
  assert.equal(normalizeMathText('$\\textbf{D}_{5}$$\\downarrow$'), '$\\textbf{D}_{5}$ $\\downarrow$');
  assert.equal(normalizeMathText('$a$$b$'), '$a$ $b$');
  assert.equal(normalizeMathText('$x$$$y$$'), '$x$ $$y$$');

  const amem = '$$\nB P = \\left\\{ \\begin{array}{l l} 1 & \\text {if c > r} \\\\ e ^ {1 - r / c} & \\text {if c\\leq r} \\end{array} \\right.\\tag{15}\n$$';
  const amemNorm = normalizeMathText(amem);
  assert.equal(
    amemNorm,
    '$$\nB P = \\left\\{ \\begin{array}{l l} 1 & \\text {if c > r} \\\\ e ^ {1 - r / c} & \\text {if c\\(\\leq\\) r} \\end{array} \\right.\\tag{15}\n$$',
  );
  assert.equal(normalizeMathText(amemNorm), amemNorm, 'idempotent math-in-text');
  assert.equal(normalizeMathText('${\\color[rgb]{0.25,0.1,1}{\\nabla}_{\\text{\\text{LLM}}}}$'), '${\\color{#401aff}{\\nabla}_{\\text{\\text{LLM}}}}$');
});

test('normalizeMathText handles Codex review edge cases: boundaries, empty math, escapes, deep nesting, and idempotency', () => {
  // P1-1: preserve TeX control-word boundaries when stripping \penalty or invalid \color.
  assert.equal(normalizeMathText('$\\alpha\\penalty0x$'), '$\\alpha x$');
  assert.equal(normalizeMathText('$x\\in\\penalty0t$'), '$x\\in t$');
  assert.equal(normalizeMathText('$\\alpha\\color[bad]{foo}x$'), '$\\alpha x$');
  assert.equal(normalizeMathText('$\\alpha\\penalty0\\color[bad]{foo}x$'), '$\\alpha x$');

  // P1-2: empty sanitized expressions must not emit dangling `$$`.
  assert.equal(normalizeMathText('$\\penalty0$\n\nFollowing text with $x$.'), '\n\nFollowing text with $x$.');
  assert.equal(normalizeMathText('$\\color[rgb]{bad}$'), '');
  assert.equal(normalizeMathText('$$\\penalty0$$'), '');

  // P1-3: deeply nested \text{} must stay linear & iterative (no stack overflow).
  const deep = `$${'\\text{'.repeat(8000)}a${'}'.repeat(8000)}$`;
  assert.equal(normalizeMathText(deep), deep);

  // P2-1: escaped backslashes (matrix row breaks) must NOT be treated as commands.
  assert.equal(
    normalizeMathText('$\\begin{matrix}a\\\\penalty0+b\\end{matrix}$'),
    '$\\begin{matrix}a\\\\penalty0+b\\end{matrix}$',
  );
  assert.equal(
    normalizeMathText('$\\begin{matrix}a\\\\color[rgb]{1,0,0}x\\end{matrix}$'),
    '$\\begin{matrix}a\\\\color[rgb]{1,0,0}x\\end{matrix}$',
  );

  // P2-2: prose connectors inside \text{} must not escape inline math delimiters.
  assert.equal(
    normalizeMathText('$\\text{if c\\leq r and b\\geq 0}$'),
    '$\\text{if c\\(\\leq\\) r and b\\(\\geq\\) 0}$',
  );

  // P2-3: empty color specs fall back safely across all three color commands.
  assert.equal(normalizeMathText('$\\color[rgb]{}x$'), '$x$');
  assert.equal(normalizeMathText('$\\textcolor[rgb]{}{y}$'), '${y}$');
  assert.equal(normalizeMathText('$\\colorbox[rgb]{}{z}$'), '${z}$');

  // P2-4: trim, fallback-to-plain digits, and adjacent generated bare math are idempotent.
  const idempotentCases = [
    '$\\penalty0 x$',
    '$\\color[rgb]{bad}1$',
    '$\\penalty0$',
    '$\\text{if x\\leq y}$sqrt(z)',
  ];
  for (const input of idempotentCases) {
    const once = normalizeMathText(input);
    const twice = normalizeMathText(once);
    assert.equal(twice, once, `not idempotent for ${input}: ${once} -> ${twice}`);
  }
  assert.equal(normalizeMathText('$\\penalty0 x$'), '$x$');
  assert.equal(normalizeMathText('$\\color[rgb]{bad}1$'), '1');
  assert.equal(normalizeMathText('$\\penalty0 1 + \\alpha$'), '$1 + \\alpha$');
  assert.equal(normalizeMathText('$\\penalty0 2 \\times 3$'), '$2 \\times 3$');
  assert.equal(normalizeMathText('$\\text{if x\\leq y}$sqrt(z)'), '$\\text{if x\\(\\leq\\) y}$ $\\sqrt{z}$');

  // Linear-time stress checks (previously quadratic).
  const t0 = performance.now();
  normalizeMathText(`$${'x\\penalty0'.repeat(8000)}$`);
  normalizeMathText(`$${'\\text{'.repeat(2000)}${'\\('.repeat(4000)}${'}'.repeat(2000)}$`);
  assert.ok(performance.now() - t0 < 200, 'sanitizeKatexLatex must stay linear');
});

test('normalizeMathText lifts low-contrast foreground colors only in dark mode', () => {
  const srgbToLin = (c: number) => {
    const n = c / 255;
    return n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4;
  };
  const lum = (hex: string) => {
    const r = parseInt(hex.slice(1, 3), 16);
    const g = parseInt(hex.slice(3, 5), 16);
    const b = parseInt(hex.slice(5, 7), 16);
    return 0.2126 * srgbToLin(r) + 0.7152 * srgbToLin(g) + 0.0722 * srgbToLin(b);
  };
  const contrastAgainstDarkCard = (hex: string) => {
    const a = lum(hex);
    const b = lum('#2a2721');
    return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
  };

  // Light mode (default and explicit false) preserves authored colors untouched.
  assert.equal(normalizeMathText('${\\color[rgb]{0.25,0.1,1}\\text{LLM}}$'), '${\\color{#401aff}\\text{LLM}}$');
  assert.equal(normalizeMathText('${\\color[rgb]{0.25,0.1,1}\\text{LLM}}$', { darkMode: false }), '${\\color{#401aff}\\text{LLM}}$');
  assert.equal(normalizeMathText('${\\color{blue}\\text{LLM}}$'), '${\\color{blue}\\text{LLM}}$');

  // Dark mode lifts low-contrast colors to >= 4.8:1 against #2A2721.
  const darkCases = [
    '${\\color[rgb]{0.25,0.1,1}\\text{LLM}}$',
    '${\\color[rgb]{0,0,0.5}\\text{TGD}}$',
    '${\\color[rgb]{0.132,0.545,0.132}\\text{Prompt}}$',
    '${\\color{blue}\\text{x}}$',
    '${\\color{red}\\text{r}}$',
    '$\\textcolor{navy}{y}$',
    '${\\color{#000000}z}$',
  ];
  for (const input of darkCases) {
    const out = normalizeMathText(input, { darkMode: true });
    const hexMatch = /#([0-9a-f]{6})/i.exec(out);
    assert.ok(hexMatch, `expected lifted hex in ${out}`);
    const ratio = contrastAgainstDarkCard(`#${hexMatch[1]}`);
    assert.ok(ratio >= 4.8, `${input} -> ${out} contrast ${ratio.toFixed(2)} < 4.8`);
    // Strictly idempotent in dark mode.
    assert.equal(normalizeMathText(out, { darkMode: true }), out, `idempotent dark: ${out}`);
  }

  // Already-bright colors (both >= 4.8 and between 4.5..4.8) stay untouched.
  assert.equal(normalizeMathText('$\\color{#7dd3fc}x$', { darkMode: true }), '$\\color{#7dd3fc}x$');
  assert.equal(normalizeMathText('$\\color{#facc15}x$', { darkMode: true }), '$\\color{#facc15}x$');
  // #909090 has ~4.6:1 contrast against #2a2721 (between 4.5 and 4.8).
  const midRatio = contrastAgainstDarkCard('#909090');
  assert.ok(midRatio >= 4.5 && midRatio < 4.8, `expected midRatio in [4.5, 4.8), got ${midRatio.toFixed(2)}`);
  assert.equal(normalizeMathText('$\\color{#909090}x$', { darkMode: true }), '$\\color{#909090}x$');

  // \colorbox background fill AND foreground inside explicit \colorbox are NOT lifted.
  assert.equal(
    normalizeMathText('$\\colorbox[rgb]{0.25,0.1,1}{x}$', { darkMode: true }),
    '$\\colorbox{#401aff}{x}$',
  );
  assert.equal(
    normalizeMathText('$\\colorbox{white}{\\textcolor{black}{X}}$', { darkMode: true }),
    '$\\colorbox{white}{\\textcolor{black}{X}}$',
  );

  // Nested math inside \text{...} still adapts foreground colors in dark mode.
  const nestedOut = normalizeMathText('$\\text{a \\(\\color{blue}x\\)}$', { darkMode: true });
  assert.doesNotMatch(nestedOut, /\\color\{blue\}/);
  assert.match(nestedOut, /\\color\{#[0-9a-f]{6}\}/i);

  // Inherited Object.prototype keys must NEVER crash lookup (Codex P1 regression).
  assert.equal(normalizeMathText('$\\color{constructor}x$', { darkMode: true }), '$\\color{constructor}x$');
  assert.equal(normalizeMathText('$\\color{__proto__}x$', { darkMode: true }), '$\\color{__proto__}x$');
  assert.equal(normalizeMathText('$\\color[named]{constructor}x$', { darkMode: true }), '$\\color{constructor}x$');
  assert.equal(normalizeMathText('$\\color{notacolor}x$', { darkMode: true }), '$\\color{notacolor}x$');

  // Malformed repeated plain \color{ stays linear in dark mode.
  const tMalformed = performance.now();
  normalizeMathText(`$$${'\\color{'.repeat(16000)}x$$`, { darkMode: true });
  assert.ok(performance.now() - tMalformed < 150, 'malformed plain \\color{ must stay linear');
});
