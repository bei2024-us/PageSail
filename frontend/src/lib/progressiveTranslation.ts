import type { TargetLang, TranslationAnchorInput, TranslationItem } from '../api/translations';

export type TranslationViewMode = 'original' | 'translated' | 'bilingual';

export type TranslatableBlock = {
  id: string;
  kind?: string;
  markdown: string;
  plainText?: string;
};

export const MAX_TRANSLATION_SEGMENT_CHARS = 8000;
export const DOC_TITLE_TRANSLATION_ANCHOR_PREFIX = '__doc_title__:';

export function buildDocTitleAnchorId(title: string): string {
  const normalized = (title || '').trim();
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < normalized.length; i += 1) {
    const code = normalized.charCodeAt(i);
    h1 = Math.imul(h1 ^ code, 0x01000193);
    h2 = Math.imul(h2 ^ ((code << 5) | (code >>> 11)), 0x85ebca6b);
  }
  const hex = `${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`;
  return `${DOC_TITLE_TRANSLATION_ANCHOR_PREFIX}${hex}`;
}

export function isDocTitleTranslationAnchorId(anchorId: string | null | undefined): boolean {
  return (
    anchorId === '__doc_title__' ||
    (typeof anchorId === 'string' && anchorId.startsWith(DOC_TITLE_TRANSLATION_ANCHOR_PREFIX))
  );
}

export function findMatchingSingleHeadingBlock(
  blocks: ReadonlyArray<TranslatableBlock>,
  documentTitle?: string,
): TranslatableBlock | null {
  const normalizedTitle = (documentTitle || '').replace(/\s+/g, ' ').trim();
  if (!normalizedTitle || blocks.length !== 1) return null;
  const only = blocks[0];
  if (!only || only.kind !== 'heading') return null;
  const headingText = (only.plainText || only.markdown.replace(/^#{1,6}\s+/, ''))
    .replace(/\s+/g, ' ')
    .trim();
  return headingText === normalizedTitle ? only : null;
}

function getEligibleTitleForTranslation(
  blocks: ReadonlyArray<TranslatableBlock>,
  documentTitle: string | undefined,
  targetLang?: TargetLang,
): { anchorId: string; text: string } | null {
  const trimmed = (documentTitle || '').trim();
  if (!trimmed || trimmed.length > MAX_TRANSLATION_SEGMENT_CHARS) return null;
  if (findMatchingSingleHeadingBlock(blocks, trimmed)) return null;
  if (isSkippableForTargetLang(trimmed, targetLang)) return null;
  return { anchorId: buildDocTitleAnchorId(trimmed), text: trimmed };
}

const MARKDOWN_IMAGE_RE = /^!\[[^\]\n]*\]\((?:[^()\n]|\([^()\n]*\))*\)$/;
const LETTER_OR_CJK_RE = /[\p{L}]/u;
const NON_PROSE_CODE_FENCE_RE = /```[\s\S]*?```/g;
const NON_PROSE_DISPLAY_MATH_RE = /\$\$[\s\S]*?\$\$|\\\[[\s\S]*?\\\]/g;
const NON_PROSE_INLINE_MATH_RE = /\\\([\s\S]*?\\\)|\$(?!\$)[^$\n]+?\$(?!\$)/g;
const NON_PROSE_INLINE_CODE_RE = /`[^`\n]+`/g;
const NON_PROSE_IMAGE_RE = /!\[[^\]\n]*\]\((?:[^()\n]|\([^()\n]*\))*\)/g;
const NON_PROSE_LINK_RE = /\[([^\]]+)\]\((?:[^()\n]|\([^()\n]*\))*\)/g;
const NON_PROSE_URL_RE = /https?:\/\/\S+/gi;
const LONG_LATIN_SENTENCE_RE = /(?:[A-Za-z]{2,}[\s,;:'"()-]+){4,}[A-Za-z]{2,}/;

export function stripNonProseForLangDetect(text: string): string {
  return text
    .replace(NON_PROSE_CODE_FENCE_RE, ' ')
    .replace(NON_PROSE_DISPLAY_MATH_RE, ' ')
    .replace(NON_PROSE_INLINE_MATH_RE, ' ')
    .replace(NON_PROSE_INLINE_CODE_RE, ' ')
    .replace(NON_PROSE_IMAGE_RE, ' ')
    .replace(NON_PROSE_LINK_RE, '$1')
    .replace(NON_PROSE_URL_RE, ' ');
}

function countProseScripts(prose: string): {
  han: number;
  kana: number;
  latin: number;
  otherAlpha: number;
  hasLongLatinSentence: boolean;
} {
  let han = 0;
  let kana = 0;
  let latin = 0;
  let otherAlpha = 0;
  for (const ch of prose) {
    const code = ch.codePointAt(0) ?? 0;
    if ((code >= 0x4e00 && code <= 0x9fff) || (code >= 0x3400 && code <= 0x4dbf)) {
      han += 1;
    } else if (code >= 0x3040 && code <= 0x30ff) {
      kana += 1;
    } else if ((code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a)) {
      latin += 1;
    } else if (LETTER_OR_CJK_RE.test(ch)) {
      otherAlpha += 1;
    }
  }
  return {
    han,
    kana,
    latin,
    otherAlpha,
    hasLongLatinSentence: LONG_LATIN_SENTENCE_RE.test(prose),
  };
}

export function isSkippableTranslationBlock(text: string): boolean {
  const block = text.trim();
  if (!block) return true;
  const pairs: Array<[string, string]> = [
    ['$$', '$$'],
    ['\\[', '\\]'],
    ['```', '```'],
  ];
  for (const [start, end] of pairs) {
    if (
      block.startsWith(start) &&
      block.endsWith(end) &&
      block.length >= start.length + end.length &&
      !block.slice(start.length, block.length - end.length).includes(end)
    ) {
      return true;
    }
  }
  if (MARKDOWN_IMAGE_RE.test(block)) return true;
  return !LETTER_OR_CJK_RE.test(block);
}

export function isBlockAlreadyInTargetLang(text: string, targetLang: TargetLang): boolean {
  const prose = stripNonProseForLangDetect(text);
  const { han, kana, latin, otherAlpha, hasLongLatinSentence } = countProseScripts(prose);
  if (otherAlpha > 0) return false;
  if (targetLang === 'zh-CN') {
    return han >= 2 && kana === 0 && (latin === 0 || (han * 3 >= latin * 4 && !hasLongLatinSentence));
  }
  if (targetLang === 'en') {
    return latin >= 2 && han === 0 && kana === 0;
  }
  if (targetLang === 'ja') {
    return kana >= 2 && (latin === 0 || ((kana + han) * 3 >= latin * 4 && !hasLongLatinSentence));
  }
  return false;
}

export function isSkippableForTargetLang(text: string, targetLang?: TargetLang): boolean {
  return isSkippableTranslationBlock(text) || Boolean(targetLang && isBlockAlreadyInTargetLang(text, targetLang));
}

export function detectDominantDocumentLang(
  blocks: ReadonlyArray<Pick<TranslatableBlock, 'markdown' | 'plainText'>>,
): TargetLang | null {
  let sampled = '';
  for (const block of blocks) {
    const raw = block.markdown || block.plainText || '';
    if (isSkippableTranslationBlock(raw)) continue;
    const stripped = stripNonProseForLangDetect(raw).trim();
    if (!stripped) continue;
    sampled = sampled ? `${sampled}\n${stripped}` : stripped;
    if (sampled.length >= 6000) {
      sampled = sampled.slice(0, 6000);
      break;
    }
  }
  if (!sampled) return null;
  const { han, kana, latin, otherAlpha } = countProseScripts(sampled);
  const total = han + kana + latin + otherAlpha;
  if (total < 16) return null;
  if (kana >= 8 && (kana + han) / total >= 0.35) return 'ja';
  const cjkWeight = (han + kana) * 3;
  const latinWeight = latin;
  if (han >= 12 && kana < 8 && cjkWeight / (cjkWeight + latinWeight + otherAlpha) >= 0.55) {
    return 'zh-CN';
  }
  if (latin >= 30 && otherAlpha / total < 0.05 && latinWeight / (cjkWeight + latinWeight) >= 0.75) {
    return 'en';
  }
  return null;
}

export function pickDefaultTargetLang(sourceLang: TargetLang | null): TargetLang {
  return sourceLang === 'zh-CN' ? 'en' : 'zh-CN';
}

export function pickSelectionTargetLang(text: string): TargetLang {
  const prose = stripNonProseForLangDetect(text || '');
  const { han, kana, latin } = countProseScripts(prose);
  if (kana >= 2) return 'zh-CN';
  if (han >= 2 && kana === 0 && han * 3 >= latin) return 'en';
  return 'zh-CN';
}

function chooseSplitPoint(text: string, start: number, maxChars: number): number {
  const hardEnd = Math.min(text.length, start + maxChars);
  if (hardEnd >= text.length) return text.length;
  const minSoft = start + Math.floor(maxChars * 0.5);

  const candidates = [
    text.lastIndexOf('\n\n', hardEnd),
    text.lastIndexOf('\n', hardEnd),
    text.lastIndexOf('。', hardEnd - 1),
    text.lastIndexOf('. ', hardEnd - 1),
    text.lastIndexOf(' ', hardEnd),
  ];
  for (const idx of candidates) {
    if (idx >= minSoft) {
      return Math.min(hardEnd, text[idx] === '。' || text[idx] === '.' ? idx + 1 : idx);
    }
  }
  return hardEnd;
}

/**
 * Split oversized translatable blocks deterministically so no text is silently truncated
 * before hitting the backend's 8000-char anchor limit.
 */
export function splitTranslationBlockSegments(
  block: TranslatableBlock,
  maxChars = MAX_TRANSLATION_SEGMENT_CHARS,
  targetLang?: TargetLang,
): TranslationAnchorInput[] {
  if (!block?.id) return [];
  const text = (block.markdown || '').trim();
  if (isSkippableForTargetLang(text, targetLang)) return [];
  const safeMax = Math.max(100, Math.floor(maxChars));
  if (text.length <= safeMax) {
    return [{ anchor_id: block.id, text }];
  }

  const segments: TranslationAnchorInput[] = [];
  let cursor = 0;
  let partIdx = 0;
  while (cursor < text.length) {
    const end = chooseSplitPoint(text, cursor, safeMax);
    const slice = text.slice(cursor, end);
    if (slice) {
      segments.push({
        anchor_id: `${block.id.slice(0, 112)}::part-${partIdx}`,
        text: slice,
      });
      partIdx += 1;
    }
    cursor = Math.max(end, cursor + 1);
  }
  return segments;
}

/**
 * Reassemble the complete translated text for a block.
 * Returns null if any segment of a multi-part block is still missing so progress and UI
 * never claim a truncated translation is complete.
 */
export function resolveBlockTranslationText(
  block: TranslatableBlock,
  translatedMap: Readonly<Record<string, TranslationItem | undefined>>,
  targetLang?: TargetLang,
): string | null {
  const segments = splitTranslationBlockSegments(block, MAX_TRANSLATION_SEGMENT_CHARS, targetLang);
  if (segments.length === 0) return null;
  if (segments.length === 1) {
    const item = translatedMap[segments[0].anchor_id];
    if (item && !item.skipped && item.translated_text?.trim()) {
      return item.translated_text;
    }
    return null;
  }

  const parts: string[] = [];
  for (const segment of segments) {
    const item = translatedMap[segment.anchor_id];
    if (!item) return null;
    if (item.skipped) {
      parts.push(segment.text);
      continue;
    }
    if (!item.translated_text?.trim()) return null;
    parts.push(item.translated_text.trim());
  }
  return parts.length > 0 ? parts.join('\n\n') : null;
}

export function buildTranslationBatches(params: {
  blocks: TranslatableBlock[];
  activeIndex: number;
  cachedAnchorIds: ReadonlySet<string>;
  batchSize?: number;
  targetLang?: TargetLang;
  prioritizeHeadings?: boolean;
  documentTitle?: string;
}): TranslationAnchorInput[][] {
  const { blocks, activeIndex, cachedAnchorIds, targetLang, prioritizeHeadings = false, documentTitle } = params;
  const batchSize = Math.max(1, Math.min(8, Math.round(params.batchSize ?? 4)));
  const pending: TranslationAnchorInput[] = [];
  const seen = new Set<string>();

  const eligibleTitle = getEligibleTitleForTranslation(blocks, documentTitle, targetLang);
  if (eligibleTitle && !cachedAnchorIds.has(eligibleTitle.anchorId)) {
    seen.add(eligibleTitle.anchorId);
    pending.push({ anchor_id: eligibleTitle.anchorId, text: eligibleTitle.text });
  }

  if (blocks.length > 0) {
    const safeActive = Math.max(0, Math.min(blocks.length - 1, activeIndex));
    const windowStart = Math.max(0, safeActive - 1);
    const windowEnd = Math.min(blocks.length - 1, safeActive + 3);

    const orderedIndices: number[] = [];
    const queuedIdx = new Set<number>();
    const pushIndex = (idx: number) => {
      if (queuedIdx.has(idx)) return;
      queuedIdx.add(idx);
      orderedIndices.push(idx);
    };

    for (let i = windowStart; i <= windowEnd; i += 1) pushIndex(i);
    if (prioritizeHeadings) {
      for (let i = 0; i < blocks.length; i += 1) {
        if (blocks[i]?.kind === 'heading') pushIndex(i);
      }
    }
    for (let i = windowEnd + 1; i < blocks.length; i += 1) pushIndex(i);
    for (let i = windowStart - 1; i >= 0; i -= 1) pushIndex(i);

    for (const idx of orderedIndices) {
      const block = blocks[idx];
      if (!block?.id) continue;
      const segments = splitTranslationBlockSegments(block, MAX_TRANSLATION_SEGMENT_CHARS, targetLang);
      for (const segment of segments) {
        if (seen.has(segment.anchor_id) || cachedAnchorIds.has(segment.anchor_id)) continue;
        seen.add(segment.anchor_id);
        pending.push(segment);
      }
    }
  }

  const batches: TranslationAnchorInput[][] = [];
  for (let i = 0; i < pending.length; i += batchSize) {
    batches.push(pending.slice(i, i + batchSize));
  }
  return batches;
}

export function computeTranslationProgress(
  blocks: TranslatableBlock[],
  translatedMap: Readonly<Record<string, TranslationItem | undefined>>,
  targetLang?: TargetLang,
  documentTitle?: string,
): {
  totalTranslatable: number;
  translatedCount: number;
  skippedCount: number;
} {
  let totalTranslatable = 0;
  let translatedCount = 0;
  let skippedCount = 0;
  const eligibleTitle = getEligibleTitleForTranslation(blocks, documentTitle, targetLang);
  if (eligibleTitle) {
    totalTranslatable += 1;
    const titleItem = translatedMap[eligibleTitle.anchorId];
    if (titleItem && !titleItem.skipped && titleItem.translated_text?.trim()) {
      translatedCount += 1;
    }
  }
  for (const block of blocks) {
    if (isSkippableForTargetLang(block.markdown || '', targetLang)) {
      skippedCount += 1;
      continue;
    }
    totalTranslatable += 1;
    if (resolveBlockTranslationText(block, translatedMap, targetLang)) {
      translatedCount += 1;
    }
  }
  return { totalTranslatable, translatedCount, skippedCount };
}
