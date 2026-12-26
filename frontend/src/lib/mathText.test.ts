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
