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
  if (DISPLAY_MATH_RE.test(trimmed) && trimmed.startsWith('$$')) {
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
      const heading = raw.replace(/^#{1,4}\s+/, '').trim();
      const next = blocks[i + 1];
      skeleton.push({
        heading,
        summary: next ? mathAwareExcerpt(extractCoreSentences(next.plainText || next.markdown, 1), 120, '') : '',
        anchor_id: block.id,
        page_index: null,
      });
    }
    if (DISPLAY_MATH_RE.test(raw) && difficulty_items.length < 10) {
      difficulty_items.push({
        title: '核心公式推导',
        reason: mathAwareExcerpt(raw.replace(/\s+/g, ' '), 90, ''),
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
