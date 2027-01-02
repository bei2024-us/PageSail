const ALLOWED_ENVIRONMENTS = new Set([
  'align',
  'align*',
  'equation',
  'equation*',
  'gather',
  'gather*',
  'cases',
  'matrix',
  'bmatrix',
  'pmatrix',
  'vmatrix',
]);

const UNICODE_LATEX_REPLACEMENTS: Array<[RegExp, string]> = [
  [/\s*∈\s*/g, ' \\in '],
  [/\s*×\s*/g, ' \\times '],
  [/\s*·\s*/g, ' \\cdot '],
  [/\s*≤\s*/g, ' \\le '],
  [/\s*≥\s*/g, ' \\ge '],
  [/\s*≈\s*/g, ' \\approx '],
  [/\s*≠\s*/g, ' \\neq '],
  [/ℝ(?=[A-Za-z])/g, '\\mathbb{R} '],
  [/ℝ/g, '\\mathbb{R}'],
  [/⊤(?=[A-Za-z])/g, '\\top '],
  [/⊤/g, '\\top'],
  [/α(?=[A-Za-z])/g, '\\alpha '],
  [/α/g, '\\alpha'],
  [/β(?=[A-Za-z])/g, '\\beta '],
  [/β/g, '\\beta'],
  [/γ(?=[A-Za-z])/g, '\\gamma '],
  [/γ/g, '\\gamma'],
  [/θ(?=[A-Za-z])/g, '\\theta '],
  [/θ/g, '\\theta'],
  [/λ(?=[A-Za-z])/g, '\\lambda '],
  [/λ/g, '\\lambda'],
  [/σ(?=[A-Za-z])/g, '\\sigma '],
  [/σ/g, '\\sigma'],
  [/Δ(?=[A-Za-z])/g, '\\Delta '],
  [/Δ/g, '\\Delta'],
  [/Σ(?=[A-Za-z])/g, '\\Sigma '],
  [/Σ/g, '\\Sigma'],
];

const SET_MEMBERSHIP_RE =
  /(?<![A-Za-z0-9_\\])([A-Za-z][A-Za-z0-9_]*\s*∈\s*(?:ℝ|[A-Za-zℕℤℚℂ])(?:\^\{[^}\n]+\}|\^[A-Za-z0-9_]+)?)(?![A-Za-z0-9_])/g;
const BARE_EQUATION_RE =
  /(?<![A-Za-z0-9_\\$])([A-Za-zα-ωΑ-ΩΔΣ][A-Za-z0-9_α-ωΑ-ΩΔΣ^]*(?:\s*\([^()\n]{1,40}\))?\s*=\s*[^。！？!?，；：、\n$`\u4e00-\u9fff]+)/g;
const ENGLISH_PROSE_BOUNDARY_RE =
  /\s+(?:where|when|while|with|for|and|or|which|that|if|is|are|was|were|prevents|reduces|denotes|represents|gives|shows|such|in|on|at|to|from|by|of|the)\b/i;
const STANDALONE_SQRT_RE = /(?<![A-Za-z0-9_\\])sqrt\(([^()\n]+)\)/g;
const SNAKE_CASE_RE = /[a-z]{2,}_[a-z]{2,}/;
const MATH_MARKER_RE =
  /[\^∈ℝ]|sqrt\(|softmax\(|[α-ωΑ-Ω]|\\frac|\\sqrt|\\alpha|\\beta|\\gamma|\\theta|\\lambda|\\sigma|\\Delta|\\Sigma|\\top|\\mathbb|\\operatorname|(?<![A-Za-z0-9_])[A-Za-z]_[A-Za-z0-9]{1,2}(?![A-Za-z0-9_])/;
const EXPLICIT_LATEX_CMD_RE =
  /\\(?:alpha|beta|gamma|theta|lambda|sigma|Delta|Sigma|frac|sqrt|sum|prod|int|top|mathbb|operatorname|text|cdot|times|le|ge|approx|neq|in)\b/;
const CODE_KEYWORD_RE =
  /\b(?:const|let|var|function|return|import|export|class|def|async|await|npm|git|pip|curl|SELECT|FROM)\b/;
const PATH_LIKE_RE = /(?:^\.\/|^\/[A-Za-z]|--|\.[a-z]{2,4}(?:\b|$))/;
const PROSE_CONNECTOR_RE =
  /\s+(?:to|and|or|from|is|are|with|for|the|in|on|at)\b/i;
const TEXT_COMMAND_NAMES = new Set(['text', 'textrm', 'textbf', 'textit']);
const COLOR_COMMAND_NAMES = new Set(['color', 'textcolor', 'colorbox']);
const DARK_FORMULA_SURFACE_RGB: [number, number, number] = [42, 39, 33]; // #2A2721 (worst-case dark formula card)
const DARK_MIN_CONTRAST = 4.5;
const DARK_TARGET_CONTRAST = 4.8;
const NAMED_COLOR_HEX = new Map<string, string>([
  ['black', '#000000'],
  ['navy', '#000080'],
  ['darkblue', '#00008b'],
  ['mediumblue', '#0000cd'],
  ['blue', '#0000ff'],
  ['darkgreen', '#006400'],
  ['green', '#008000'],
  ['forestgreen', '#228b22'],
  ['darkred', '#8b0000'],
  ['maroon', '#800000'],
  ['red', '#ff0000'],
  ['purple', '#800080'],
  ['indigo', '#4b0082'],
  ['midnightblue', '#191970'],
  ['teal', '#008080'],
  ['brown', '#a52a2a'],
  ['darkslateblue', '#483d8b'],
  ['darkviolet', '#9400d3'],
  ['crimson', '#dc143c'],
  ['olive', '#808000'],
  ['slate', '#708090'],
  ['gray', '#808080'],
  ['grey', '#808080'],
  ['dimgray', '#696969'],
  ['dimgrey', '#696969'],
]);

function readSimpleColorBraceSpec(latex: string, openBrace: number): { spec: string; closeBrace: number } | null {
  if (latex[openBrace] !== '{') return null;
  const maxLen = Math.min(latex.length, openBrace + 34);
  for (let i = openBrace + 1; i < maxLen; i += 1) {
    const ch = latex[i];
    if (ch === '}') {
      return i > openBrace + 1 ? { spec: latex.slice(openBrace + 1, i), closeBrace: i } : null;
    }
    if (ch === '{' || ch === '\\' || ch === '\n' || ch === '\r') {
      return null;
    }
  }
  return null;
}

function hexToRgb(hex: string): [number, number, number] | null {
  const cleaned = hex.trim().replace(/^#/, '');
  if (/^[0-9a-fA-F]{3}$/.test(cleaned)) {
    return [
      parseInt(cleaned[0] + cleaned[0], 16),
      parseInt(cleaned[1] + cleaned[1], 16),
      parseInt(cleaned[2] + cleaned[2], 16),
    ];
  }
  if (/^[0-9a-fA-F]{6}$/.test(cleaned)) {
    return [
      parseInt(cleaned.slice(0, 2), 16),
      parseInt(cleaned.slice(2, 4), 16),
      parseInt(cleaned.slice(4, 6), 16),
    ];
  }
  return null;
}

function srgbChannelToLinear(channel: number): number {
  const c = channel / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

function relativeLuminance([r, g, b]: [number, number, number]): number {
  return (
    0.2126 * srgbChannelToLinear(r) +
    0.7152 * srgbChannelToLinear(g) +
    0.0722 * srgbChannelToLinear(b)
  );
}

function contrastRatio(a: [number, number, number], b: [number, number, number]): number {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  const light = Math.max(la, lb);
  const dark = Math.min(la, lb);
  return (light + 0.05) / (dark + 0.05);
}

function rgbToHsl([r, g, b]: [number, number, number]): [number, number, number] {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = 0;
  if (max === rn) h = ((gn - bn) / d + (gn < bn ? 6 : 0)) / 6;
  else if (max === gn) h = ((bn - rn) / d + 2) / 6;
  else h = ((rn - gn) / d + 4) / 6;
  return [h, s, l];
}

function hueToRgb(p: number, q: number, tInput: number): number {
  let t = tInput;
  if (t < 0) t += 1;
  if (t > 1) t -= 1;
  if (t < 1 / 6) return p + (q - p) * 6 * t;
  if (t < 1 / 2) return q;
  if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
  return p;
}

function hslToRgb([h, s, l]: [number, number, number]): [number, number, number] {
  if (s === 0) {
    const v = clampByte(l * 255);
    return [v, v, v];
  }
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  return [
    clampByte(hueToRgb(p, q, h + 1 / 3) * 255),
    clampByte(hueToRgb(p, q, h) * 255),
    clampByte(hueToRgb(p, q, h - 1 / 3) * 255),
  ];
}

/**
 * Lifts low-contrast authored KaTeX foreground colors for dark surfaces while
 * preserving hue. Returns null if the color token is unrecognized.
 */
function liftColorForDarkMode(rawColor: string): string | null {
  const trimmed = rawColor.trim();
  const rgb = hexToRgb(trimmed) ?? hexToRgb(NAMED_COLOR_HEX.get(trimmed.toLowerCase()) || '');
  if (!rgb) return null;
  if (contrastRatio(rgb, DARK_FORMULA_SURFACE_RGB) >= DARK_MIN_CONTRAST) {
    return trimmed;
  }
  const [h, s, l] = rgbToHsl(rgb);
  let low = Math.max(l, 0);
  let high = 0.94;
  let best = hslToRgb([h, s, high]);
  for (let iter = 0; iter < 12; iter += 1) {
    const mid = (low + high) / 2;
    const candidate = hslToRgb([h, s, mid]);
    if (contrastRatio(candidate, DARK_FORMULA_SURFACE_RGB) >= DARK_TARGET_CONTRAST) {
      best = candidate;
      high = mid;
    } else {
      low = mid;
    }
  }
  return rgbToHex(best[0], best[1], best[2]);
}
const MATH_ONLY_IN_TEXT_NAMES = new Set([
  'leq', 'le', 'geq', 'ge', 'neq', 'ne', 'approx', 'equiv', 'sim', 'simeq',
  'times', 'cdot', 'pm', 'mp', 'in', 'notin', 'subset', 'subseteq',
  'supset', 'supseteq', 'rightarrow', 'leftarrow', 'leftrightarrow',
  'Rightarrow', 'Leftarrow', 'to', 'mapsto', 'infty',
]);

function clampByte(value: number): number {
  return Math.max(0, Math.min(255, Math.round(value)));
}

function rgbToHex(r: number, g: number, b: number): string {
  return `#${clampByte(r).toString(16).padStart(2, '0')}${clampByte(g).toString(16).padStart(2, '0')}${clampByte(b).toString(16).padStart(2, '0')}`;
}

function parseFiniteNumber(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const num = Number(trimmed);
  return Number.isFinite(num) ? num : null;
}

function resolveXcolorArg(modelRaw: string, specRaw: string): string | null {
  const model = modelRaw.trim();
  const spec = specRaw.trim();
  if (model === 'rgb') {
    const parts = spec.split(',').map(parseFiniteNumber);
    if (parts.length === 3 && parts.every((v) => v !== null)) {
      const [r, g, b] = parts as [number, number, number];
      return rgbToHex(
        Math.max(0, Math.min(1, r)) * 255,
        Math.max(0, Math.min(1, g)) * 255,
        Math.max(0, Math.min(1, b)) * 255,
      );
    }
    return null;
  }
  if (model === 'RGB') {
    const parts = spec.split(',').map(parseFiniteNumber);
    if (parts.length === 3 && parts.every((v) => v !== null)) {
      const [r, g, b] = parts as [number, number, number];
      return rgbToHex(r, g, b);
    }
    return null;
  }
  if (model.toLowerCase() === 'html') {
    const cleaned = spec.replace(/^#/, '');
    if (/^[0-9a-fA-F]{6}$/.test(cleaned)) {
      return `#${cleaned.toLowerCase()}`;
    }
    if (/^[0-9a-fA-F]{3}$/.test(cleaned)) {
      return `#${cleaned.split('').map((ch) => ch + ch).join('').toLowerCase()}`;
    }
    return null;
  }
  if (model.toLowerCase() === 'gray') {
    const g = parseFiniteNumber(spec);
    if (g !== null) {
      const clamped = Math.max(0, Math.min(1, g)) * 255;
      return rgbToHex(clamped, clamped, clamped);
    }
    return null;
  }
  if (model.toLowerCase() === 'cmyk') {
    const parts = spec.split(',').map(parseFiniteNumber);
    if (parts.length === 4 && parts.every((v) => v !== null)) {
      const [c, m, y, k] = parts.map((v) => Math.max(0, Math.min(1, v as number)));
      return rgbToHex(
        (1 - c) * (1 - k) * 255,
        (1 - m) * (1 - k) * 255,
        (1 - y) * (1 - k) * 255,
      );
    }
    return null;
  }
  if (model.toLowerCase() === 'named') {
    return /^[A-Za-z]+$/.test(spec) ? spec : null;
  }
  return null;
}

function stripTextCommandInteriors(latex: string): string {
  if (!latex.includes('\\text')) return latex;
  let out = '';
  let i = 0;
  let depth = 0;
  const textDepths: number[] = [];
  while (i < latex.length) {
    if (latex[i] === '\\' && i + 1 < latex.length) {
      let j = i + 1;
      while (j < latex.length && /[A-Za-z]/.test(latex[j])) j += 1;
      const cmd = latex.slice(i + 1, j);
      if (TEXT_COMMAND_NAMES.has(cmd)) {
        let k = j;
        while (k < latex.length && /[ \t]/.test(latex[k])) k += 1;
        if (latex[k] === '{') {
          depth += 1;
          textDepths.push(depth);
          i = k + 1;
          continue;
        }
      }
      if (textDepths.length === 0) out += latex.slice(i, j > i + 1 ? j : i + 2);
      i = j > i + 1 ? j : i + 2;
      continue;
    }
    if (latex[i] === '{') {
      depth += 1;
      if (textDepths.length === 0) out += '{';
      i += 1;
      continue;
    }
    if (latex[i] === '}') {
      if (textDepths.length > 0 && textDepths[textDepths.length - 1] === depth) {
        textDepths.pop();
        depth = Math.max(0, depth - 1);
        i += 1;
        continue;
      }
      depth = Math.max(0, depth - 1);
      if (textDepths.length === 0) out += '}';
      i += 1;
      continue;
    }
    if (textDepths.length === 0) out += latex[i];
    i += 1;
  }
  return out;
}

/**
 * Single-pass, iterative (zero recursion, O(n)) KaTeX compatibility pass
 * applied strictly inside math spans:
 * 1. Converts xcolor optional color models (\color[rgb]{...}, etc.) to KaTeX-safe colors;
 *    invalid/empty models drop the directive while preserving TeX control-word boundaries.
 * 2. Strips LaTeXML \penalty hints while preserving TeX control-word boundaries.
 * 3. Wraps leaked math-only operator commands inside \text{...} with \(...\) (never $...$).
 */
function sanitizeKatexLatex(latex: string, darkMode = false): string {
  if (!latex.includes('\\')) return latex;
  let out = '';
  let i = 0;
  let textDepth = 0;
  let inNestedTextParenMath = false;
  let braceDepth = 0;
  let lastWasControlWord = false;
  let dollarSearchFailed = false;
  const textDepthStack: number[] = [];
  const colorboxDepthStack: number[] = [];

  while (i < latex.length) {
    if (latex[i] === '\\' && i + 1 < latex.length) {
      const next = latex[i + 1];
      // Preserve escaped backslash (\\) and escaped braces/delimiters verbatim.
      if (next === '\\') {
        out += '\\\\';
        lastWasControlWord = false;
        i += 2;
        continue;
      }
      if (next === '(' && textDepth > 0 && !inNestedTextParenMath) {
        inNestedTextParenMath = true;
        out += '\\(';
        lastWasControlWord = false;
        i += 2;
        continue;
      }
      if (next === ')' && inNestedTextParenMath) {
        inNestedTextParenMath = false;
        out += '\\)';
        lastWasControlWord = false;
        i += 2;
        continue;
      }
      if (!/[A-Za-z]/.test(next)) {
        out += latex.slice(i, i + 2);
        lastWasControlWord = false;
        i += 2;
        continue;
      }

      let j = i + 1;
      while (j < latex.length && /[A-Za-z]/.test(latex[j])) j += 1;
      const cmd = latex.slice(i + 1, j);

      // Inside \text{...} (and NOT already inside nested \(...\)): wrap bare math-only operators.
      if (textDepth > 0 && !inNestedTextParenMath && MATH_ONLY_IN_TEXT_NAMES.has(cmd)) {
        out += `\\(\\${cmd}\\)`;
        lastWasControlWord = false;
        i = j;
        continue;
      }

      // Track \text / \textrm / \textbf / \textit groups iteratively.
      if (TEXT_COMMAND_NAMES.has(cmd)) {
        let k = j;
        while (k < latex.length && /[ \t]/.test(latex[k])) k += 1;
        if (latex[k] === '{') {
          braceDepth += 1;
          textDepthStack.push(braceDepth);
          textDepth = textDepthStack.length;
          out += latex.slice(i, k + 1);
          lastWasControlWord = false;
          i = k + 1;
          continue;
        }
      }

      // Strip LaTeXML \penalty hints safely by index (O(1) boundary check, zero slicing).
      if (cmd === 'penalty') {
        let k = j;
        let ws = k;
        while (ws < latex.length && /\s/.test(latex[ws])) ws += 1;
        if (ws < latex.length && ((latex[ws] === '-' || latex[ws] === '+') || (latex[ws] >= '0' && latex[ws] <= '9'))) {
          let d = ws;
          if (latex[d] === '-' || latex[d] === '+') d += 1;
          if (d < latex.length && latex[d] >= '0' && latex[d] <= '9') {
            while (d < latex.length && latex[d] >= '0' && latex[d] <= '9') d += 1;
            k = d;
          }
        } else if (
          latex.startsWith('\\@M', ws) &&
          (ws + 3 >= latex.length || !/[A-Za-z]/.test(latex[ws + 3]))
        ) {
          k = ws + 3;
        } else if (
          latex.startsWith('\\z@', ws) &&
          (ws + 3 >= latex.length || !/[A-Za-z]/.test(latex[ws + 3]))
        ) {
          k = ws + 3;
        }
        if (k < latex.length && /[A-Za-z]/.test(latex[k]) && lastWasControlWord) {
          out += ' ';
          lastWasControlWord = false;
        }
        i = k;
        continue;
      }

      // Convert xcolor optional color models (\color[model]{spec}, \textcolor, \colorbox)
      // and lift low-contrast foreground colors (\color, \textcolor) in dark mode when NOT inside a \colorbox.
      if (COLOR_COMMAND_NAMES.has(cmd)) {
        const isForeground = cmd === 'color' || cmd === 'textcolor';
        const allowLift = darkMode && isForeground && colorboxDepthStack.length === 0;
        let k = j;
        while (k < latex.length && /\s/.test(latex[k])) k += 1;
        if (latex[k] === '[') {
          const closeBracket = latex.indexOf(']', k + 1);
          if (closeBracket > k + 1) {
            const modelRaw = latex.slice(k + 1, closeBracket);
            if (/^\s*[A-Za-z]+\s*$/.test(modelRaw)) {
              let m = closeBracket + 1;
              while (m < latex.length && /\s/.test(latex[m])) m += 1;
              if (latex[m] === '{') {
                const closeBrace = latex.indexOf('}', m + 1);
                if (closeBrace >= m + 1) {
                  const specRaw = latex.slice(m + 1, closeBrace);
                  const resolved = resolveXcolorArg(modelRaw, specRaw);
                  if (resolved) {
                    const finalColor = allowLift
                      ? (liftColorForDarkMode(resolved) ?? resolved)
                      : resolved;
                    out += `\\${cmd}{${finalColor}}`;
                    lastWasControlWord = false;
                  } else if (
                    closeBrace + 1 < latex.length &&
                    /[A-Za-z]/.test(latex[closeBrace + 1]) &&
                    lastWasControlWord
                  ) {
                    out += ' ';
                    lastWasControlWord = false;
                  }
                  let afterColor = closeBrace + 1;
                  if (cmd === 'colorbox') {
                    while (afterColor < latex.length && /\s/.test(latex[afterColor])) afterColor += 1;
                    if (latex[afterColor] === '{') {
                      braceDepth += 1;
                      colorboxDepthStack.push(braceDepth);
                      out += latex.slice(closeBrace + 1, afterColor + 1);
                      lastWasControlWord = false;
                      i = afterColor + 1;
                      continue;
                    }
                  }
                  i = closeBrace + 1;
                  continue;
                }
              }
            }
          }
        } else if (darkMode && latex[k] === '{') {
          if (cmd === 'colorbox') {
            const parsedBg = readSimpleColorBraceSpec(latex, k);
            if (parsedBg) {
              out += latex.slice(i, parsedBg.closeBrace + 1);
              lastWasControlWord = false;
              let afterBg = parsedBg.closeBrace + 1;
              while (afterBg < latex.length && /\s/.test(latex[afterBg])) afterBg += 1;
              if (latex[afterBg] === '{') {
                braceDepth += 1;
                colorboxDepthStack.push(braceDepth);
                out += latex.slice(parsedBg.closeBrace + 1, afterBg + 1);
                i = afterBg + 1;
                continue;
              }
              i = parsedBg.closeBrace + 1;
              continue;
            }
          } else if (allowLift) {
            const parsed = readSimpleColorBraceSpec(latex, k);
            if (parsed) {
              const lifted = liftColorForDarkMode(parsed.spec);
              if (lifted !== null) {
                out += `\\${cmd}{${lifted}}`;
                lastWasControlWord = false;
                i = parsed.closeBrace + 1;
                continue;
              }
            }
          }
        }
      }

      out += latex.slice(i, j);
      lastWasControlWord = true;
      i = j;
      continue;
    }

    if (textDepth > 0 && latex[i] === '$' && !isEscaped(latex, i) && !dollarSearchFailed) {
      const close = findUnescaped(latex, '$', i + 1);
      if (close >= 0) {
        out += latex.slice(i, close + 1);
        lastWasControlWord = false;
        i = close + 1;
        continue;
      }
      dollarSearchFailed = true;
    }

    if (latex[i] === '{') {
      braceDepth += 1;
      out += '{';
      lastWasControlWord = false;
      i += 1;
      continue;
    }
    if (latex[i] === '}') {
      if (textDepthStack.length > 0 && textDepthStack[textDepthStack.length - 1] === braceDepth) {
        textDepthStack.pop();
        textDepth = textDepthStack.length;
      }
      if (colorboxDepthStack.length > 0 && colorboxDepthStack[colorboxDepthStack.length - 1] === braceDepth) {
        colorboxDepthStack.pop();
      }
      braceDepth = Math.max(0, braceDepth - 1);
      out += '}';
      lastWasControlWord = false;
      i += 1;
      continue;
    }

    out += latex[i];
    lastWasControlWord = false;
    i += 1;
  }

  return out;
}

function appendMathToken(result: string, token: string): string {
  if (!token) return result;
  if (token.startsWith('$') && result.endsWith('$') && !isEscaped(result, result.length - 1)) {
    return `${result} ${token}`;
  }
  return `${result}${token}`;
}

function formatSanitizedInlineMath(rawInner: string, ensureGenuine = false, darkMode = false): string {
  const sanitized = sanitizeKatexLatex(rawInner, darkMode).trim();
  if (!sanitized) return '';
  if (ensureGenuine && /^\d[\d,.]*$/.test(sanitized)) return sanitized;
  return `$${sanitized}$`;
}

function formatBareLatex(expr: string): string {
  let out = expr.trim();
  out = out.replace(/\b(sqrt)\(([^()\n]+)\)/g, (_m, _name: string, inner: string) => `\\sqrt{${inner.trim()}}`);
  out = out.replace(/\^T(?![A-Za-z0-9_])/g, '^\\top');
  out = out.replace(
    /\bsoftmax\(\s*([^()/\n]+?)\s*\/\s*([^()\n]+?)\s*\)/g,
    (_m, num: string, den: string) => `\\operatorname{softmax}\\!\\left(\\frac{${num.trim()}}{${den.trim()}}\\right)`,
  );
  out = out.replace(/\bsoftmax\(/g, '\\operatorname{softmax}(');
  for (const [pattern, replacement] of UNICODE_LATEX_REPLACEMENTS) out = out.replace(pattern, replacement);
  return out.replace(/[ \t]{2,}/g, ' ').trim();
}

function isSafeBareEquation(candidate: string): boolean {
  return candidate.includes('=') &&
    !candidate.includes('://') &&
    !/\bwww\./i.test(candidate) &&
    !SNAKE_CASE_RE.test(candidate) &&
    MATH_MARKER_RE.test(candidate);
}

function trimEquationTrailing(raw: string): string {
  let s = raw.trimEnd();
  const proseMatch = ENGLISH_PROSE_BOUNDARY_RE.exec(s);
  if (proseMatch && proseMatch.index > s.indexOf('=')) {
    const candidate = s.slice(0, proseMatch.index).trimEnd();
    if (candidate.length > s.indexOf('=') + 1) s = candidate;
  }
  while (/[.,;: ]$/.test(s)) s = s.slice(0, -1);

  // Count parenthesis balance once, then remove only trailing unmatched closers.
  let balance = 0;
  for (const ch of s) {
    if (ch === '(') balance += 1;
    else if (ch === ')') balance -= 1;
  }
  while (balance < 0 && s.endsWith(')')) {
    s = s.slice(0, -1).trimEnd();
    balance += 1;
  }
  return s.trim();
}

function tryUnwrapInlineCodeMath(codeToken: string, darkMode = false): string | null {
  if (!codeToken.startsWith('`') || !codeToken.endsWith('`') || codeToken.length < 3) return null;
  const inner = codeToken.slice(1, -1).trim();
  if (!inner || inner.includes('\n') || inner.includes('://') || /\bwww\./i.test(inner)) return null;
  if (inner.includes('"') || inner.includes("'") || CODE_KEYWORD_RE.test(inner) || PATH_LIKE_RE.test(inner)) return null;
  if (SNAKE_CASE_RE.test(inner) || !EXPLICIT_LATEX_CMD_RE.test(inner)) return null;
  return formatSanitizedInlineMath(formatBareLatex(inner), false, darkMode) || null;
}

function transformPlainGaps(text: string, transformer: (gap: string) => string): string {
  const parts = text.split(/(\$\$[\s\S]*?\$\$|\$(?!\s)(?:[^$\n]*?[^\s$])\$|\$(?=[^\s$\d])[^\s$]\$)/g);
  return parts.map((part, index) => (index % 2 === 1 ? part : transformer(part))).join('');
}

function upgradeBareMathInPlainText(raw: string): string {
  let out = raw;
  out = transformPlainGaps(out, (gap) => gap.replace(SET_MEMBERSHIP_RE, (match) => `$${formatBareLatex(match)}$`));
  out = transformPlainGaps(out, (gap) => gap.replace(BARE_EQUATION_RE, (match) => {
    const cleaned = trimEquationTrailing(match);
    if (!isSafeBareEquation(cleaned)) return match;
    return `$${formatBareLatex(cleaned)}$${match.slice(cleaned.length)}`;
  }));
  out = transformPlainGaps(out, (gap) => gap.replace(STANDALONE_SQRT_RE, (match) => `$${formatBareLatex(match)}$`));
  return out;
}

function hasCjkOutsideText(inner: string): boolean {
  let textDepth = 0;
  for (let i = 0; i < inner.length; i += 1) {
    if (inner.startsWith('\\text{', i)) {
      textDepth += 1;
      i += 5;
      continue;
    }
    if (textDepth > 0 && inner[i] === '}') {
      textDepth -= 1;
      continue;
    }
    if (textDepth === 0 && /[\u3400-\u9fff]/.test(inner[i])) return true;
  }
  return false;
}

function isGenuineInlineMath(inner: string): boolean {
  const value = inner.trim();
  if (!value || hasCjkOutsideText(value)) return false;
  if (/^\d[\d,.]*(?:\s|$)/.test(value)) return false;
  if (
    /^[A-Z][A-Z0-9_]{2,}(?:\s|$)/.test(value) &&
    /\s/.test(value) &&
    !/[\\^_=+\-*/(){}]/.test(value)
  ) return false;
  if (PROSE_CONNECTOR_RE.test(stripTextCommandInteriors(value))) return false;
  if (/^[A-Za-z]$/.test(value)) return true;
  return /[\\^_=+\-*/(){}]|[α-ωΑ-ΩΔΣ]|\d/.test(value) || MATH_MARKER_RE.test(value);
}

function isEscaped(text: string, index: number): boolean {
  let slashCount = 0;
  for (let i = index - 1; i >= 0 && text[i] === '\\'; i -= 1) slashCount += 1;
  return slashCount % 2 === 1;
}

function findUnescaped(text: string, needle: string, start: number, sameLine = false): number {
  for (let i = start; i <= text.length - needle.length; i += 1) {
    if (sameLine && text[i] === '\n') return -1;
    if (text.startsWith(needle, i) && !isEscaped(text, i)) return i;
  }
  return -1;
}

function readFence(text: string, start: number): number {
  const marker = text.slice(start, start + 3);
  const lineStart = text.lastIndexOf('\n', start - 1) + 1;
  if (
    (marker !== '```' && marker !== '~~~') ||
    !/^[ \t]*$/.test(text.slice(lineStart, start))
  ) return -1;
  const close = new RegExp(`^\\s*${marker}\\s*$`, 'm');
  const rest = text.slice(start + 3);
  const match = close.exec(rest);
  return match ? start + 3 + match.index + match[0].length : text.length;
}

function readInlineCode(text: string, start: number): number {
  const end = findUnescaped(text, '`', start + 1);
  return end < 0 ? -1 : end + 1;
}

function readEnvironment(text: string, start: number): number {
  const match = /^\\begin\{([^}]+)\}/.exec(text.slice(start));
  if (!match || !ALLOWED_ENVIRONMENTS.has(match[1])) return -1;
  const close = `\\end{${match[1]}}`;
  const end = findUnescaped(text, close, start + match[0].length);
  return end < 0 ? -1 : end + close.length;
}

function normalizeScannedText(raw: string, inline: boolean, darkMode: boolean): string {
  if (!raw) return '';
  let result = '';
  let plainStart = 0;
  const flushPlain = (end: number) => {
    if (end > plainStart) {
      result = appendMathToken(result, upgradeBareMathInPlainText(raw.slice(plainStart, end)));
    }
  };
  let i = 0;
  while (i < raw.length) {
    let end = -1;
    let token = '';
    if (raw.startsWith('```', i) || raw.startsWith('~~~', i)) end = readFence(raw, i);
    else if (raw[i] === '`') end = readInlineCode(raw, i);
    else if (raw.startsWith('http://', i) || raw.startsWith('https://', i) || raw.startsWith('www.', i)) {
      const match = /(?:https?:\/\/|www\.)[^\s"'<>]+/.exec(raw.slice(i));
      end = i + (match?.[0].length || 0);
    } else if (raw.startsWith('$$', i)) {
      const close = findUnescaped(raw, '$$', i + 2);
      if (close < 0) {
        flushPlain(i);
        i += 2;
        plainStart = i;
        continue;
      }
      end = close + 2;
    } else if (raw.startsWith('\\[', i)) {
      const close = findUnescaped(raw, '\\]', i + 2);
      end = close < 0 ? -1 : close + 2;
    } else if (raw.startsWith('\\(', i)) {
      const close = findUnescaped(raw, '\\)', i + 2);
      end = close < 0 ? -1 : close + 2;
    }
    else if (raw.startsWith('\\begin{', i)) end = readEnvironment(raw, i);

    if (end > i) {
      flushPlain(i);
      token = raw.slice(i, end);
      if (token.startsWith('`')) {
        const unwrapped = tryUnwrapInlineCodeMath(token, darkMode);
        result = unwrapped ? appendMathToken(result, unwrapped) : `${result}${token}`;
      } else if (token.startsWith('$$') || token.startsWith('\\[')) {
        const inner = sanitizeKatexLatex(token.slice(2, -2), darkMode);
        if (!inner.trim()) {
          // Skip empty sanitized display math blocks instead of emitting dangling `$$`.
        } else if (inline) {
          result = appendMathToken(result, formatSanitizedInlineMath(inner.replace(/\s*\n\s*/g, ' '), false, darkMode));
        } else {
          const lineStart = raw.lastIndexOf('\n', i - 1) + 1;
          const nextNewline = raw.indexOf('\n', end);
          const lineEnd = nextNewline < 0 ? raw.length : nextNewline;
          const standalone =
            /^[ \t]*$/.test(raw.slice(lineStart, i)) &&
            /^[ \t]*$/.test(raw.slice(end, lineEnd));
          if (standalone && !inner.includes('\n')) {
            result = appendMathToken(result, `$$\n${inner.trim()}\n$$`);
          } else {
            result = appendMathToken(result, `$$${inner}$$`);
          }
        }
      } else if (token.startsWith('\\(')) {
        result = appendMathToken(result, formatSanitizedInlineMath(token.slice(2, -2), false, darkMode));
      } else if (token.startsWith('\\begin{')) {
        const sanitized = sanitizeKatexLatex(token, darkMode);
        const content = sanitized.replace(/\s*\n\s*/g, ' ').trim();
        result = appendMathToken(result, inline ? (content ? `$${content}$` : '') : `$$\n${sanitized}\n$$`);
      } else result += token;
      i = end;
      plainStart = i;
      continue;
    }

    if (raw[i] === '$' && !isEscaped(raw, i)) {
      const next = raw[i + 1];
      if (next === '$') {
        i += 2;
        continue;
      }
      const close = findUnescaped(raw, '$', i + 1, true);
      if (close >= 0) {
        const inner = raw.slice(i + 1, close);
        if (isGenuineInlineMath(inner)) {
          flushPlain(i);
          result = appendMathToken(result, formatSanitizedInlineMath(inner, true, darkMode));
          i = close + 1;
          plainStart = i;
          continue;
        }
        flushPlain(i);
        result += '\\$';
        i += 1;
        plainStart = i;
        continue;
      }
      if (
        /^\$?\d/.test(raw.slice(i)) ||
        /^[A-Z][A-Z0-9_]{2,}(?![A-Za-z0-9_])/.test(raw.slice(i + 1)) ||
        (/\s/.test(raw[i + 1] || '') && /\d/.test(raw.slice(Math.max(0, i - 8), i)))
      ) {
        flushPlain(i);
        result += '\\$';
        i += 1;
        plainStart = i;
        continue;
      }
    }
    i += 1;
  }
  flushPlain(raw.length);
  return result;
}

export function normalizeMathText(raw: string, options?: { inline?: boolean; darkMode?: boolean }): string {
  if (!raw) return '';
  return normalizeScannedText(raw, Boolean(options?.inline), Boolean(options?.darkMode));
}

function protectedTokenEnd(text: string, start: number): number {
  if (text.startsWith('```', start) || text.startsWith('~~~', start)) return readFence(text, start);
  if (text[start] === '`') return readInlineCode(text, start);
  if (text.startsWith('$$', start)) {
    const end = findUnescaped(text, '$$', start + 2);
    return end < 0 ? text.length : end + 2;
  }
  if (text.startsWith('\\(', start)) {
    const end = findUnescaped(text, '\\)', start + 2);
    return end < 0 ? text.length : end + 2;
  }
  if (text.startsWith('\\[', start)) {
    const end = findUnescaped(text, '\\]', start + 2);
    return end < 0 ? text.length : end + 2;
  }
  if (text[start] === '$' && !text.startsWith('$$', start) && !isEscaped(text, start)) {
    const end = findUnescaped(text, '$', start + 1);
    return end < 0 ? -1 : end + 1;
  }
  return -1;
}

export function mathAwareExcerpt(text: string, maxLen: number, suffix = '…'): string {
  const limit = Math.max(0, Math.floor(maxLen));
  if (text.length <= limit) return text;
  if (limit === 0) return suffix;
  let position = 0;
  let output = '';
  while (position < text.length && output.length < limit) {
    const tokenEnd = protectedTokenEnd(text, position);
    if (tokenEnd > position) {
      if (tokenEnd <= limit + 24) {
        output += text.slice(position, tokenEnd);
        position = tokenEnd;
        continue;
      }
      break;
    }
    const codePoint = text.codePointAt(position);
    const step = codePoint !== undefined && codePoint > 0xffff ? 2 : 1;
    output += text.slice(position, position + step);
    position += step;
  }
  if (position >= text.length) return output;
  return `${output.trimEnd()}${suffix}`;
}
