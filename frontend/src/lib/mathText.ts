const CODE_OR_MATH_TOKEN_RE =
  /(```[\s\S]*?```|`[^`\n]+`|https?:\/\/[^\s"'<>)\]]+|\bwww\.[^\s"'<>)\]]+|\$\$[\s\S]*?\$\$|\\\[[\s\S]*?\\\]|\\\([\s\S]*?\\\)|\$(?!\s)(?:[^$\n]*?[^\s$])\$|\$(?=[^\s$\d])[^\s$]\$)/g;

const DANGLING_MATH_SPLIT_RE = /(\$\$[\s\S]*?\$\$|\$(?!\s)(?:[^$\n]*?[^\s$])\$|\$(?=[^\s$\d])[^\s$]\$)/g;

const UNICODE_LATEX_REPLACEMENTS: Array<[RegExp, string]> = [
  [/\s*∈\s*/g, ' \\in '],
  [/\s*×\s*/g, ' \\times '],
  [/\s*·\s*/g, ' \\cdot '],
  [/\s*≤\s*/g, ' \\le '],
  [/\s*≥\s*/g, ' \\ge '],
  [/\s*≈\s*/g, ' \\approx '],
  [/\s*≠\s*/g, ' \\neq '],
  [/ℝ/g, '\\mathbb{R}'],
  [/⊤/g, '\\top'],
  [/α/g, '\\alpha'],
  [/β/g, '\\beta'],
  [/γ/g, '\\gamma'],
  [/θ/g, '\\theta'],
  [/λ/g, '\\lambda'],
  [/σ/g, '\\sigma'],
  [/Δ/g, '\\Delta'],
  [/Σ/g, '\\Sigma'],
];

const SET_MEMBERSHIP_RE =
  /(?<![A-Za-z0-9_\\])([A-Za-z][A-Za-z0-9_]*\s*∈\s*(?:ℝ|[A-Za-zℕℤℚℂ])(?:\^\{[^}\n]+\}|\^[A-Za-z0-9_]+)?)(?![A-Za-z0-9_])/g;

// Match a plausible mathematical equation starting at a math token LHS (e.g. `W`, `W_0`, `Attention(Q, K, V)`)
// and continuing through math/ASCII characters until CJK text, sentence punctuation, or `$`/backtick.
const BARE_EQUATION_RE =
  /(?<![A-Za-z0-9_\\$])([A-Za-zα-ωΑ-ΩΔΣ][A-Za-z0-9_α-ωΑ-ΩΔΣ^]*(?:\s*\([^()\n]{1,40}\))?\s*=\s*[^。！？!?，；：、\n$`\u4e00-\u9fff]+)/g;

const STANDALONE_SQRT_RE = /(?<![A-Za-z0-9_\\])sqrt\(([^()\n]+)\)/g;

const SNAKE_CASE_RE = /[a-z]{2,}_[a-z]{2,}/;
const MATH_MARKER_RE =
  /[\^∈ℝ]|sqrt\(|softmax\(|[α-ωΑ-Ω]|\\frac|\\sqrt|(?<![A-Za-z0-9_])[A-Za-z]_[A-Za-z0-9]{1,2}(?![A-Za-z0-9_])/;

function hasUnbalancedClosingParen(text: string): boolean {
  let depth = 0;
  for (const ch of text) {
    if (ch === '(') depth += 1;
    else if (ch === ')') {
      depth -= 1;
      if (depth < 0) return true;
    }
  }
  return false;
}

function trimEquationTrailing(raw: string): string {
  let s = raw.trimEnd();
  // Drop trailing prose punctuation or unmatched closing parentheses.
  while (s.length > 0) {
    const last = s[s.length - 1];
    if (last === '.' || last === ',' || last === ';' || last === ':' || last === ' ') {
      s = s.slice(0, -1);
      continue;
    }
    if (last === ')' && hasUnbalancedClosingParen(s)) {
      s = s.slice(0, -1);
      continue;
    }
    break;
  }
  return s.trim();
}

function formatBareLatex(expr: string): string {
  let out = expr.trim();

  // Step 1: convert `sqrt(...)` first so `softmax(a / sqrt(b))` has no nested parens.
  out = out.replace(STANDALONE_SQRT_RE, (_m, inner: string) => `\\sqrt{${inner.trim()}}`);

  // Step 2: convert transpose `^T` (when not followed by another identifier character).
  out = out.replace(/\^T(?![A-Za-z0-9_])/g, '^\\top');

  // Step 3: convert `softmax(num / den)` or generic `softmax(`.
  out = out.replace(
    /\bsoftmax\(\s*([^()/\n]+?)\s*\/\s*([^()\n]+?)\s*\)/g,
    (_m, num: string, den: string) => `\\operatorname{softmax}\\!\\left(\\frac{${num.trim()}}{${den.trim()}}\\right)`,
  );
  out = out.replace(/\bsoftmax\(/g, '\\operatorname{softmax}(');

  // Step 4: convert Unicode math symbols and Greek letters.
  for (const [pattern, replacement] of UNICODE_LATEX_REPLACEMENTS) {
    out = out.replace(pattern, replacement);
  }

  return out.replace(/[ \t]{2,}/g, ' ').trim();
}

function isSafeBareEquation(candidate: string): boolean {
  if (!candidate.includes('=')) return false;
  if (candidate.includes('://') || /\bwww\./i.test(candidate)) return false;
  if (SNAKE_CASE_RE.test(candidate)) return false;
  if (!MATH_MARKER_RE.test(candidate)) return false;
  return true;
}

function transformPlainGaps(text: string, transformer: (gap: string) => string): string {
  // Split around existing `$...$` / `$$...$$` created by earlier passes so we never double-wrap.
  const parts = text.split(DANGLING_MATH_SPLIT_RE);
  return parts
    .map((part, idx) => (idx % 2 === 1 ? part : transformer(part)))
    .join('');
}

function escapeDanglingDoubleDollar(text: string): string {
  if (!text.includes('$$')) return text;
  // If `$$` is strictly trailing at the end of a truncated/streaming chunk, strip it cleanly;
  // otherwise escape it so remark-math does not swallow subsequent prose.
  const stripped = text.replace(/\$\$\s*$/, '');
  return stripped.replace(/\$\$/g, '\\$\\$');
}

function upgradeBareMathInPlainText(raw: string): string {
  let out = escapeDanglingDoubleDollar(raw);

  // Rule A: set/matrix membership expressions like `A ∈ ℝ^{r×k}`, `B ∈ ℝ^{d×r}`.
  out = transformPlainGaps(out, (gap) =>
    gap.replace(SET_MEMBERSHIP_RE, (match) => `$${formatBareLatex(match)}$`),
  );

  // Rule B: explicit mathematical equations with `=` and unmistakable math tokens.
  out = transformPlainGaps(out, (gap) =>
    gap.replace(BARE_EQUATION_RE, (match) => {
      const cleaned = trimEquationTrailing(match);
      if (!isSafeBareEquation(cleaned)) {
        return match;
      }
      const trailing = match.slice(cleaned.length);
      return `$${formatBareLatex(cleaned)}$${trailing}`;
    }),
  );

  // Rule C: standalone `sqrt(...)` outside already-wrapped math.
  out = transformPlainGaps(out, (gap) =>
    gap.replace(STANDALONE_SQRT_RE, (match) => `$${formatBareLatex(match)}$`),
  );

  return out;
}

function isCurrencyDollarPair(token: string): boolean {
  // Guard against matching `$100 ... $200` style text if both sides look like bare numbers.
  return /^\$\d[\d,.]*\s+.*\s*\$$/.test(token);
}

/**
 * Normalize LaTeX delimiters and safely upgrade obvious bare ASCII/Unicode math formulas
 * so KaTeX can render formulas consistently inside small cards, snippets, and QA answers.
 */
export function normalizeMathText(raw: string, options?: { inline?: boolean }): string {
  if (!raw) return '';
  const inline = Boolean(options?.inline);

  let result = '';
  let lastIndex = 0;
  CODE_OR_MATH_TOKEN_RE.lastIndex = 0;

  let match: RegExpExecArray | null;
  while ((match = CODE_OR_MATH_TOKEN_RE.exec(raw)) !== null) {
    if (match.index > lastIndex) {
      result += upgradeBareMathInPlainText(raw.slice(lastIndex, match.index));
    }

    const token = match[0];
    if (
      token.startsWith('```') ||
      token.startsWith('`') ||
      token.startsWith('http://') ||
      token.startsWith('https://') ||
      token.startsWith('www.')
    ) {
      result += token;
    } else if (token.startsWith('$$') && token.endsWith('$$') && token.length >= 4) {
      const inner = token.slice(2, -2);
      result += inline ? `$${inner.replace(/\s*\n\s*/g, ' ').trim()}$` : token;
    } else if (token.startsWith('\\[') && token.endsWith('\\]') && token.length >= 4) {
      const inner = token.slice(2, -2);
      result += inline ? `$${inner.replace(/\s*\n\s*/g, ' ').trim()}$` : `$$${inner}$$`;
    } else if (token.startsWith('\\(') && token.endsWith('\\)') && token.length >= 4) {
      const inner = token.slice(2, -2);
      result += `$${inner.trim()}$`;
    } else if (isCurrencyDollarPair(token)) {
      result += upgradeBareMathInPlainText(token);
    } else {
      result += token;
    }

    lastIndex = CODE_OR_MATH_TOKEN_RE.lastIndex;
  }

  if (lastIndex < raw.length) {
    result += upgradeBareMathInPlainText(raw.slice(lastIndex));
  }

  return result;
}
