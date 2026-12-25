import type { TranslationAnchorInput, TranslationItem } from '../api/translations';

export type TranslationViewMode = 'original' | 'translated' | 'bilingual';

export type TranslatableBlock = {
  id: string;
  kind?: string;
  markdown: string;
  plainText?: string;
};

export const MAX_TRANSLATION_SEGMENT_CHARS = 8000;

const MARKDOWN_IMAGE_RE = /^!\[[^\]\n]*\]\((?:[^()\n]|\([^()\n]*\))*\)$/;
const LETTER_OR_CJK_RE = /[\p{L}]/u;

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

function chooseSplitPoint(text: string, start: number, maxChars: number): number {
  const hardEnd = Math.min(text.length, start + maxChars);
  if (hardEnd >= text.length) return text.length;
  const minSoft = start + Math.floor(maxChars * 0.5);

  const candidates = [
    text.lastIndexOf('\n\n', hardEnd),
    text.lastIndexOf('\n', hardEnd),
    text.lastIndexOf('。', hardEnd),
    text.lastIndexOf('. ', hardEnd),
    text.lastIndexOf(' ', hardEnd),
  ];
  for (const idx of candidates) {
    if (idx >= minSoft) {
      return text[idx] === '。' || text[idx] === '.' ? idx + 1 : idx;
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
): TranslationAnchorInput[] {
  if (!block?.id) return [];
  const text = (block.markdown || '').trim();
  if (isSkippableTranslationBlock(text)) return [];
  const safeMax = Math.max(100, Math.floor(maxChars));
  if (text.length <= safeMax) {
    return [{ anchor_id: block.id, text }];
  }

  const segments: TranslationAnchorInput[] = [];
  let cursor = 0;
  let partIdx = 0;
  while (cursor < text.length) {
    while (cursor < text.length && /\s/.test(text[cursor])) {
      cursor += 1;
    }
    if (cursor >= text.length) break;
    const end = chooseSplitPoint(text, cursor, safeMax);
    const slice = text.slice(cursor, end).trim();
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
): string | null {
  const segments = splitTranslationBlockSegments(block);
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
}): TranslationAnchorInput[][] {
  const { blocks, activeIndex, cachedAnchorIds } = params;
  const batchSize = Math.max(1, Math.min(8, Math.round(params.batchSize ?? 4)));
  if (blocks.length === 0) return [];

  const safeActive = Math.max(0, Math.min(blocks.length - 1, activeIndex));
  const windowStart = Math.max(0, safeActive - 1);
  const windowEnd = Math.min(blocks.length - 1, safeActive + 3);

  const orderedIndices: number[] = [];
  for (let i = windowStart; i <= windowEnd; i += 1) orderedIndices.push(i);
  for (let i = windowEnd + 1; i < blocks.length; i += 1) orderedIndices.push(i);
  for (let i = windowStart - 1; i >= 0; i -= 1) orderedIndices.push(i);

  const pending: TranslationAnchorInput[] = [];
  const seen = new Set<string>();
  for (const idx of orderedIndices) {
    const block = blocks[idx];
    if (!block?.id) continue;
    const segments = splitTranslationBlockSegments(block);
    for (const segment of segments) {
      if (seen.has(segment.anchor_id) || cachedAnchorIds.has(segment.anchor_id)) continue;
      seen.add(segment.anchor_id);
      pending.push(segment);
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
): {
  totalTranslatable: number;
  translatedCount: number;
  skippedCount: number;
} {
  let totalTranslatable = 0;
  let translatedCount = 0;
  let skippedCount = 0;
  for (const block of blocks) {
    if (isSkippableTranslationBlock(block.markdown || '')) {
      skippedCount += 1;
      continue;
    }
    totalTranslatable += 1;
    if (resolveBlockTranslationText(block, translatedMap)) {
      translatedCount += 1;
    }
  }
  return { totalTranslatable, translatedCount, skippedCount };
}
