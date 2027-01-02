import type {
  L2BriefSegment,
  ParagraphFoldItem,
  PrerequisiteConceptItem,
  StudyDifficultyItem,
  StudyGuideItem,
  StudySkeletonItem,
} from '../api/studyGuides';
import { mathAwareExcerpt } from './mathText';

export type TextFoldLevel = 'l1_map' | 'l2_takeaway' | 'l3_brief' | 'l4_full';
export type ParagraphFoldLevel = Exclude<TextFoldLevel, 'l1_map'>;

export const TEXTFOLD_LEVEL_META: {
  id: TextFoldLevel;
  label: string;
  desc: string;
  keyHint: string;
}[] = [
  { id: 'l1_map', label: 'L1 地图', desc: '骨架与难点雷达', keyHint: '1' },
  { id: 'l2_takeaway', label: 'L2 主线', desc: '每段中文一句话主线', keyHint: '2' },
  { id: 'l3_brief', label: 'L3 承重句', desc: '逐字原文承重句', keyHint: '3' },
  { id: 'l4_full', label: 'L4 原文', desc: '完整正文与译文', keyHint: '4' },
];

export type FoldReaderBlock = {
  id: string;
  kind: string;
  markdown: string;
  plainText: string;
};

export type ResolvedParagraphFold = {
  anchor_id: string;
  heading_path: string;
  takeaway: string;
  brief_text: string;
  brief_indices: number[];
  sentence_count: number;
  source_mode: 'ai' | 'rule';
  foldable: boolean;
  page_index?: number | null;
};

export type MergedParagraphFoldsResult = {
  byAnchor: Map<string, ResolvedParagraphFold>;
  aiCount: number;
  foldableCount: number;
  isStale: boolean;
  modelName: string | null;
};

const PARAGRAPH_LEVEL_ORDER: ParagraphFoldLevel[] = ['l2_takeaway', 'l3_brief', 'l4_full'];

const DISPLAY_MATH_RE = /\$\$[\s\S]+?\$\$/;
const DISPLAY_MATH_FULL_RE = /^\$\$[\s\S]*\$\$$/;
const FENCED_CODE_RE = /^```[\s\S]*?```$/;
const PURE_IMAGE_RE = /^!\[[^\]]*\]\([^)]+\)$/;
const TABLE_SEP_RE = /^\s*\|?[-:\s|]+\|?\s*$/;
const UNORDERED_LINE_RE = /^\s*[-*+]\s+/;
const ORDERED_LINE_RE = /^\s*\d+\.\s+/;
const HEADING_LINE_RE = /^#{1,6}\s+/;
const CJK_RE = /[\u4e00-\u9fff]/g;

// Single-pass alternation regex prevents nested placeholder corruption (e.g. [`x`](url)).
const PROTECT_SPAN_RE =
  /\$\$[\s\S]*?\$\$|\$(?!\$)[^$\n]+?\$(?!\$)|\\\([\s\S]*?\\\)|\\\[[\s\S]*?\\\]|\[[^\]]+\]\([^)]+\)|`[^`\n]+`|https?:\/\/\S+|\b(?:e\.g\.|i\.e\.|et\s+al\.|Fig\.|Figs\.|Eq\.|Eqs\.|Sec\.|Secs\.|Tab\.|Tabs\.|vs\.|Dr\.|Prof\.|No\.|Ref\.|Refs\.|al\.|etc\.|cf\.|Ch\.)|\d+\.\d+/gi;
const SENTENCE_SPLIT_RE = /(?<=[。！？!?；;])|(?<=\.)(?=\s+|$)|\n+/;

export const toParagraphFoldLevel = (level: TextFoldLevel): ParagraphFoldLevel =>
  level === 'l1_map' ? 'l4_full' : level;

export const resolveParagraphFoldLevel = (
  globalLevel: TextFoldLevel,
  blockId: string,
  overrides: Record<string, ParagraphFoldLevel>,
): ParagraphFoldLevel => {
  const override = overrides[blockId];
  if (override) {
    return override;
  }
  return toParagraphFoldLevel(globalLevel);
};

export const stepParagraphFoldLevel = (
  current: ParagraphFoldLevel,
  direction: 'expand' | 'collapse',
): ParagraphFoldLevel => {
  const idx = PARAGRAPH_LEVEL_ORDER.indexOf(current);
  if (idx < 0) return 'l4_full';
  if (direction === 'expand') {
    return PARAGRAPH_LEVEL_ORDER[Math.min(PARAGRAPH_LEVEL_ORDER.length - 1, idx + 1)];
  }
  return PARAGRAPH_LEVEL_ORDER[Math.max(0, idx - 1)];
};

const isTableBlock = (lines: string[]): boolean =>
  lines.length >= 2 && lines[0].includes('|') && TABLE_SEP_RE.test(lines[1]);

const isListBlock = (lines: string[]): boolean =>
  lines.length > 1 &&
  (lines.every((line) => UNORDERED_LINE_RE.test(line)) ||
    lines.every((line) => ORDERED_LINE_RE.test(line)));

const chooseJoinSep = (sentences: string[]): string => {
  const sample = sentences.join('');
  if (!sample) return ' ';
  const cjkMatches = sample.match(CJK_RE);
  const cjkRatio = (cjkMatches ? cjkMatches.length : 0) / Math.max(1, sample.length);
  if (
    cjkRatio >= 0.25 &&
    sentences.slice(0, -1).some((s) => /[。！？；：!?;]$/.test(s))
  ) {
    return '';
  }
  return ' ';
};

export const splitLocalParagraphSentences = (
  rawText: string,
): { sentences: string[]; joinSep: string } => {
  const trimmed = (rawText || '').trim();
  if (!trimmed) {
    return { sentences: [], joinSep: ' ' };
  }
  const lines = trimmed.split('\n').map((line) => line.trimEnd()).filter((line) => line.trim().length > 0);
  if (lines.length === 0) {
    return { sentences: [], joinSep: ' ' };
  }
  if (
    HEADING_LINE_RE.test(lines[0].trim()) ||
    DISPLAY_MATH_FULL_RE.test(trimmed) ||
    FENCED_CODE_RE.test(trimmed) ||
    PURE_IMAGE_RE.test(trimmed) ||
    isTableBlock(lines)
  ) {
    return { sentences: [trimmed], joinSep: '\n' };
  }
  if (isListBlock(lines)) {
    return { sentences: lines.map((line) => line.trim()).filter(Boolean), joinSep: '\n' };
  }

  const tokens: string[] = [];
  const protectedText = trimmed.replace(PROTECT_SPAN_RE, (match) => {
    const idx = tokens.length;
    tokens.push(match);
    return `\u0001TF${idx}\u0001`;
  });

  const restore = (segment: string): string =>
    segment.includes('\u0001TF')
      ? segment.replace(/\u0001TF(\d+)\u0001/g, (_, idx) => tokens[Number(idx)] ?? '')
      : segment;

  const sentences = protectedText
    .split(SENTENCE_SPLIT_RE)
    .map((part) => restore(part).trim())
    .filter((part) => part.length > 0);

  if (sentences.length === 0) {
    return { sentences: [trimmed], joinSep: ' ' };
  }
  return { sentences, joinSep: chooseJoinSep(sentences) };
};

const classifyBlock = (
  block: FoldReaderBlock,
): { foldable: boolean; sentences: string[]; joinSep: string } => {
  const trimmed = (block.markdown || '').trim();
  if (!trimmed) return { foldable: false, sentences: [], joinSep: ' ' };
  if (block.kind === 'heading' || block.kind === 'code' || block.kind === 'table') {
    return { foldable: false, sentences: [trimmed], joinSep: '\n' };
  }
  const lines = trimmed.split('\n').map((line) => line.trimEnd()).filter((line) => line.trim().length > 0);
  if (lines.length === 0) return { foldable: false, sentences: [], joinSep: ' ' };
  if (
    HEADING_LINE_RE.test(lines[0].trim()) ||
    DISPLAY_MATH_FULL_RE.test(trimmed) ||
    FENCED_CODE_RE.test(trimmed) ||
    PURE_IMAGE_RE.test(trimmed) ||
    isTableBlock(lines)
  ) {
    return { foldable: false, sentences: [trimmed], joinSep: '\n' };
  }
  const { sentences, joinSep } = splitLocalParagraphSentences(trimmed);
  if (sentences.length <= 1 && (block.plainText || '').length < 70) {
    return { foldable: false, sentences, joinSep };
  }
  return { foldable: sentences.length > 0, sentences, joinSep };
};

export const isBlockFoldable = (block: FoldReaderBlock): boolean => classifyBlock(block).foldable;

export const buildLocalParagraphFoldMap = (
  blocks: FoldReaderBlock[],
): Map<string, ResolvedParagraphFold> => {
  const result = new Map<string, ResolvedParagraphFold>();
  const headingStack: { depth: number; text: string }[] = [];

  for (const block of blocks) {
    const raw = (block.markdown || '').trim();
    if (!raw) continue;
    const headingMatch = raw.match(/^(#{1,6})\s+([^\n]+)/);
    if (headingMatch) {
      const depth = headingMatch[1].length;
      const text = headingMatch[2].trim();
      while (headingStack.length > 0 && headingStack[headingStack.length - 1].depth >= depth) {
        headingStack.pop();
      }
      headingStack.push({ depth, text });
    }
    const headingPath = headingStack.map((item) => item.text).join(' > ');
    const { foldable, sentences, joinSep } = classifyBlock(block);

    if (!foldable) {
      result.set(block.id, {
        anchor_id: block.id,
        heading_path: headingPath,
        takeaway: '',
        brief_text: raw,
        brief_indices: [],
        sentence_count: sentences.length,
        source_mode: 'rule',
        foldable: false,
        page_index: null,
      });
      continue;
    }

    const indices =
      sentences.length <= 1 ? [0] : sentences.length === 2 ? [0] : [0, 1];
    const briefText = indices.map((idx) => sentences[idx]).join(joinSep);
    const takeaway = mathAwareExcerpt(block.plainText || sentences[0] || raw, 90, '…');
    result.set(block.id, {
      anchor_id: block.id,
      heading_path: headingPath,
      takeaway,
      brief_text: briefText,
      brief_indices: indices,
      sentence_count: sentences.length,
      source_mode: 'rule',
      foldable: true,
      page_index: null,
    });
  }

  return result;
};

export const mergeParagraphFoldsForBlocks = (
  blocks: FoldReaderBlock[],
  guide: StudyGuideItem | null,
): MergedParagraphFoldsResult => {
  const localMap = buildLocalParagraphFoldMap(blocks);
  const savedList: ParagraphFoldItem[] = Array.isArray(guide?.paragraph_folds)
    ? guide.paragraph_folds
    : [];
  const isStale = Boolean(guide?.folds_stale);
  const savedByAnchor = new Map<string, ParagraphFoldItem>();
  if (!isStale) {
    for (const item of savedList) {
      if (item && typeof item.anchor_id === 'string') {
        savedByAnchor.set(item.anchor_id, item);
      }
    }
  }

  const byAnchor = new Map<string, ResolvedParagraphFold>();
  let aiCount = 0;
  let foldableCount = 0;

  for (const [anchorId, localFold] of localMap.entries()) {
    if (!localFold.foldable) {
      byAnchor.set(anchorId, localFold);
      continue;
    }
    foldableCount += 1;
    const saved = savedByAnchor.get(anchorId);
    if (saved && saved.source_mode === 'ai' && saved.takeaway.trim() && saved.brief_text.trim()) {
      aiCount += 1;
      byAnchor.set(anchorId, {
        anchor_id: anchorId,
        heading_path: saved.heading_path || localFold.heading_path,
        takeaway: saved.takeaway.trim(),
        brief_text: saved.brief_text,
        brief_indices: Array.isArray(saved.brief_indices) ? saved.brief_indices : localFold.brief_indices,
        sentence_count: saved.sentence_count > 0 ? saved.sentence_count : localFold.sentence_count,
        source_mode: 'ai',
        foldable: true,
        page_index: saved.page_index ?? localFold.page_index,
      });
    } else {
      byAnchor.set(anchorId, localFold);
    }
  }

  return {
    byAnchor,
    aiCount,
    foldableCount,
    isStale,
    modelName: guide?.folds_model_name ?? null,
  };
};

export const extractCoreSentences = (rawText: string, maxSentences = 2): string => {
  const trimmed = rawText.trim();
  if (!trimmed) return '';
  if (
    (DISPLAY_MATH_RE.test(trimmed) && trimmed.startsWith('$$')) ||
    extractFirstDisplayMath(trimmed) !== null
  ) {
    return trimmed;
  }
  if (FENCED_CODE_RE.test(trimmed)) {
    return trimmed;
  }
  const sentences = trimmed
    .split(/(?<=[。！？!?；;])|(?<=\.)(?=\s+|$)|\n+/)
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  if (sentences.length <= maxSentences) {
    return trimmed;
  }
  return sentences.slice(0, maxSentences).join(' ');
};

export const buildL2BriefBlocks = (blocks: FoldReaderBlock[]): L2BriefSegment[] => {
  let headingPath = '';
  const result: L2BriefSegment[] = [];
  for (const block of blocks) {
    const raw = block.markdown.trim();
    if (!raw) continue;
    if (block.kind === 'heading' || /^#{1,4}\s+/.test(raw)) {
      headingPath = raw.replace(/^#{1,4}\s+/, '').trim();
      result.push({
        anchor_id: block.id,
        heading_path: headingPath,
        brief_text: raw,
        page_index: null,
      });
      continue;
    }
    const brief = extractCoreSentences(raw, 2);
    if (!brief) continue;
    result.push({
      anchor_id: block.id,
      heading_path: headingPath,
      brief_text: brief,
      page_index: null,
    });
  }
  return result;
};

const HARD_TERM_RE = /(定理|引理|证明|推导|公式|算法|假设|边界|反例|theorem|lemma|proof|algorithm|complexity|gradient)/i;
const ACRONYM_RE = /\b([A-Z]{2,8}(?:-[A-Z0-9]{1,6})?)\b/g;
const RAW_FORMULA_TITLE_RE =
  /^(?:\\(?:displaystyle|theta|frac|sum|prod|int|begin|left|nabla|mathcal|text|mathbb|mathbf|overline|underline|vec|hat|tilde|partial|underset|overset|xrightarrow)\b|\{\\color\b)/;
const MAX_FORMULA_TITLE_LEN = 800;

const isEscapedAt = (text: string, index: number): boolean => {
  let slashes = 0;
  for (let i = index - 1; i >= 0 && text[i] === '\\'; i -= 1) {
    slashes += 1;
  }
  return slashes % 2 === 1;
};

const findUnescapedDelim = (text: string, needle: string, start: number): number => {
  const limit = text.length - needle.length;
  for (let i = start; i <= limit; i += 1) {
    if (text.startsWith(needle, i) && !isEscapedAt(text, i)) {
      return i;
    }
  }
  return -1;
};

const trimTrailingPunct = (text: string): string => {
  let end = text.length;
  while (end > 0) {
    const ch = text[end - 1];
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === ',' || ch === ';' || ch === ':' || ch === '-') {
      end -= 1;
    } else {
      break;
    }
  }
  return text.slice(0, end);
};

/**
 * Extracts the first complete display-math span (`$$...$$` or `\[...\]`)
 * from a block, even when followed by prose (e.g. `where y is fixed.`).
 */
export const extractFirstDisplayMath = (raw: string): string | null => {
  const trimmed = (raw || '').trim();
  if (!trimmed) return null;
  const pairs: Array<[string, string]> = [
    ['$$', '$$'],
    ['\\[', '\\]'],
  ];
  for (const [opener, closer] of pairs) {
    if (trimmed.startsWith(opener) && !isEscapedAt(trimmed, 0)) {
      const close = findUnescapedDelim(trimmed, closer, opener.length);
      if (close > opener.length - 1) {
        const span = trimmed.slice(0, close + closer.length).trim();
        if (span.length > opener.length + closer.length) {
          return span;
        }
      }
    }
  }
  return null;
};

const hasUnclosedDisplayMath = (raw: string): boolean => {
  let i = 0;
  while (i < raw.length) {
    if (raw.startsWith('$$', i) && !isEscapedAt(raw, i)) {
      const close = findUnescapedDelim(raw, '$$', i + 2);
      if (close < 0) return true;
      i = close + 2;
      continue;
    }
    if (raw.startsWith('\\[', i) && !isEscapedAt(raw, i)) {
      const close = findUnescapedDelim(raw, '\\]', i + 2);
      if (close < 0) return true;
      i = close + 2;
      continue;
    }
    i += 1;
  }
  return false;
};

/**
 * Strips an unclosed trailing math fragment left by legacy hard-length slicing
 * (e.g. cached `rule-v1` study guide titles/summaries). Linear O(n) & idempotent.
 */
export const stripDanglingTruncatedMath = (raw: string): string => {
  if (!raw || (!raw.includes('$') && !raw.includes('\\(') && !raw.includes('\\['))) {
    return raw;
  }
  let i = 0;
  while (i < raw.length) {
    if (raw[i] === '`' && !isEscapedAt(raw, i)) {
      const close = findUnescapedDelim(raw, '`', i + 1);
      if (close >= 0) {
        i = close + 1;
        continue;
      }
    }
    if (raw.startsWith('$$', i) && !isEscapedAt(raw, i)) {
      const close = findUnescapedDelim(raw, '$$', i + 2);
      if (close < 0) {
        const prefix = trimTrailingPunct(raw.slice(0, i));
        return prefix ? `${prefix}…` : '';
      }
      i = close + 2;
      continue;
    }
    if (raw.startsWith('\\(', i) && !isEscapedAt(raw, i)) {
      const close = findUnescapedDelim(raw, '\\)', i + 2);
      if (close < 0) {
        const prefix = trimTrailingPunct(raw.slice(0, i));
        return prefix ? `${prefix}…` : '';
      }
      i = close + 2;
      continue;
    }
    if (raw.startsWith('\\[', i) && !isEscapedAt(raw, i)) {
      const close = findUnescapedDelim(raw, '\\]', i + 2);
      if (close < 0) {
        const prefix = trimTrailingPunct(raw.slice(0, i));
        return prefix ? `${prefix}…` : '';
      }
      i = close + 2;
      continue;
    }
    if (raw[i] === '$' && !raw.startsWith('$$', i) && !isEscapedAt(raw, i)) {
      const close = findUnescapedDelim(raw, '$', i + 1);
      if (close < 0) {
        const tail = raw.slice(i + 1);
        // Never truncate currency (`$100 for foo_bar`) or env vars (`$HOME`, `$API_KEY`).
        const isCurrency = /^\d/.test(tail);
        const firstToken = /^[^\s]+/.exec(tail)?.[0] ?? '';
        const isEnvVar = /^[A-Z]{2,}[A-Z0-9_]*(?:$|[^A-Za-z0-9_^\\{])/.test(firstToken);
        const looksLikeMath =
          !isCurrency &&
          !isEnvVar &&
          (/^\\[A-Za-z]+/.test(firstToken) ||
            /^[A-Za-z][A-Za-z0-9]*[\^_{}]/.test(firstToken) ||
            /^[A-Za-z](?:$|[,.;:)=+\-*/])/.test(tail));
        if (looksLikeMath) {
          const prefix = trimTrailingPunct(raw.slice(0, i));
          return prefix ? `${prefix}…` : '';
        }
        return raw;
      }
      i = close + 1;
      continue;
    }
    i += 1;
  }
  return raw;
};

const isRawOrTruncatedFormulaTitle = (item: StudyDifficultyItem): boolean => {
  const trimmed = item.title.trim();
  if (trimmed.startsWith('$$') || trimmed.startsWith('\\[')) {
    return true;
  }
  if (item.level !== 'formula') {
    return false;
  }
  return hasUnclosedDisplayMath(trimmed) || RAW_FORMULA_TITLE_RE.test(trimmed);
};

export type ResolvedStudyDifficultyCard = {
  title: string;
  formulaMarkdown: string | null;
  reason: string;
};

export const resolveStudyDifficultyCard = (
  item: StudyDifficultyItem,
  blocksById: ReadonlyMap<string, FoldReaderBlock>,
  headingByAnchorId?: ReadonlyMap<string, string>,
): ResolvedStudyDifficultyCard => {
  const reason = stripDanglingTruncatedMath(item.reason || '');
  if (item.level === 'formula' && isRawOrTruncatedFormulaTitle(item)) {
    const heading = item.anchor_id ? headingByAnchorId?.get(item.anchor_id) : undefined;
    const defaultTitle = heading ? `公式 · ${heading}` : '核心公式推导';
    const titleMath = extractFirstDisplayMath(item.title);
    if (titleMath) {
      return {
        title: defaultTitle,
        formulaMarkdown: titleMath.length <= MAX_FORMULA_TITLE_LEN ? titleMath : null,
        reason,
      };
    }
    const matched = item.anchor_id ? blocksById.get(item.anchor_id) : undefined;
    const matchedMath = matched ? extractFirstDisplayMath(matched.markdown) : null;
    if (matchedMath) {
      return {
        title: defaultTitle,
        formulaMarkdown: matchedMath.length <= MAX_FORMULA_TITLE_LEN ? matchedMath : null,
        reason,
      };
    }
    return {
      title: defaultTitle,
      formulaMarkdown: null,
      reason,
    };
  }
  return {
    title: stripDanglingTruncatedMath(item.title || ''),
    formulaMarkdown: null,
    reason,
  };
};

export const buildLocalFallbackStudyMap = (
  title: string,
  blocks: FoldReaderBlock[],
): {
  skeleton: StudySkeletonItem[];
  difficulty_items: StudyDifficultyItem[];
  prerequisite_concepts: PrerequisiteConceptItem[];
} => {
  const skeleton: StudySkeletonItem[] = [];
  const difficulty_items: StudyDifficultyItem[] = [];
  const conceptSeen = new Set<string>();
  const prerequisite_concepts: PrerequisiteConceptItem[] = [];

  for (let i = 0; i < blocks.length; i += 1) {
    const block = blocks[i];
    const raw = block.markdown.trim();
    if (!raw) continue;
    if ((block.kind === 'heading' || /^#{1,4}\s+/.test(raw)) && skeleton.length < 12) {
      const heading = raw.split('\n', 1)[0].replace(/^#{1,4}\s+/, '').trim();
      const next = blocks[i + 1];
      skeleton.push({
        heading,
        summary: next ? mathAwareExcerpt(extractCoreSentences(next.plainText || next.markdown, 1), 120, '') : '',
        anchor_id: block.id,
        page_index: null,
      });
    }
    const firstMath = !FENCED_CODE_RE.test(raw) ? extractFirstDisplayMath(raw) : null;
    if (firstMath && difficulty_items.length < 10) {
      difficulty_items.push({
        title: firstMath.length <= MAX_FORMULA_TITLE_LEN ? firstMath : '核心公式推导',
        reason: '核对公式中的变量、条件与推导。',
        anchor_id: block.id,
        page_index: null,
        level: 'formula',
      });
    } else if (HARD_TERM_RE.test(block.plainText || raw) && difficulty_items.length < 10) {
      difficulty_items.push({
        title: '重点难点段落',
        reason: mathAwareExcerpt(extractCoreSentences(block.plainText || raw, 1), 90, ''),
        anchor_id: block.id,
        page_index: null,
        level: 'hard',
      });
    }
    if (prerequisite_concepts.length < 8) {
      const matches = (block.plainText || raw).matchAll(ACRONYM_RE);
      for (const m of matches) {
        const term = m[1];
        if (term === 'HTTP' || term === 'HTML' || term === 'JSON' || term === 'URL' || term === 'PDF') continue;
        if (conceptSeen.has(term)) continue;
        conceptSeen.add(term);
        prerequisite_concepts.push({
          concept: term,
          brief: '文中出现的专业缩写/前置概念',
        });
        if (prerequisite_concepts.length >= 8) break;
      }
    }
  }

  if (skeleton.length === 0 && blocks.length > 0) {
    skeleton.push({
      heading: title || '全文导览',
      summary: mathAwareExcerpt(extractCoreSentences(blocks[0].plainText || blocks[0].markdown, 1), 120, ''),
      anchor_id: blocks[0].id,
      page_index: null,
    });
  }

  return { skeleton, difficulty_items, prerequisite_concepts };
};
