import type { DocumentItem, StructuredBlockMetaItem } from '../types/document';

export type ReaderLayoutMode = 'markdown' | 'split' | 'original_pdf';

const normalizeForLookup = (text: string): string =>
  text
    .replace(/\s+/g, '')
    .replace(/[，。！？；：、“”‘’（）《》【】,.!?;:()\[\]\-—…·`*_~#>|]/g, '')
    .toLowerCase();

export function hasOriginalPdfSource(doc?: DocumentItem | null): boolean {
  if (!doc?.has_source_original) return false;
  const mime = (doc.source_mime_type || '').toLowerCase();
  if (mime.includes('pdf')) return true;
  return (doc.source_file_name || '').toLowerCase().endsWith('.pdf');
}

/**
 * Resolve a reliable 1-based PDF page number from upstream structured_blocks_meta.
 * Returns null when no unambiguous reliable mapping exists (never fabricates a page).
 */
export function resolvePageNumberForParagraph(
  paragraphText: string,
  meta?: StructuredBlockMetaItem[] | null,
): number | null {
  if (!Array.isArray(meta) || meta.length === 0) return null;
  const normalizedParagraph = normalizeForLookup(paragraphText);
  if (normalizedParagraph.length < 8) return null;

  const matchedPages = new Set<number>();
  for (const block of meta) {
    const pageIndex = block?.page_index;
    if (typeof pageIndex !== 'number' || !Number.isInteger(pageIndex) || pageIndex < 0) {
      continue;
    }
    const normalizedExcerpt = normalizeForLookup(block.text_excerpt || '');
    if (normalizedExcerpt.length < 8) continue;
    const probe = normalizedExcerpt.slice(0, 32);
    if (normalizedParagraph.includes(probe) || normalizedExcerpt.includes(normalizedParagraph.slice(0, 32))) {
      matchedPages.add(pageIndex + 1);
    }
  }

  if (matchedPages.size !== 1) return null;
  return Array.from(matchedPages)[0];
}
