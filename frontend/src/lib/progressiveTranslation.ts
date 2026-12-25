import type { TranslationAnchorInput, TranslationItem } from '../api/translations';

export type TranslationViewMode = 'original' | 'translated' | 'bilingual';

export type TranslatableBlock = {
  id: string;
  kind?: string;
  markdown: string;
  plainText?: string;
};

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
    if (!block?.id || seen.has(block.id) || cachedAnchorIds.has(block.id)) continue;
    const text = (block.markdown || '').trim();
    if (isSkippableTranslationBlock(text)) continue;
    seen.add(block.id);
    pending.push({
      anchor_id: block.id,
      text: text.slice(0, 8000),
    });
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
    const item = translatedMap[block.id];
    if (item && !item.skipped && item.translated_text?.trim()) {
      translatedCount += 1;
    }
  }
  return { totalTranslatable, translatedCount, skippedCount };
}
