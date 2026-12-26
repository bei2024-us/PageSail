import type { LocalPdfSession } from './localPdfSession';
import type { ReaderAnnotationKind, SourceProvenance } from '../offline/readerAnnotations';
import type { ChecklistDateStatus, EphemeralPageChecklistItem } from '../api/ephemeralPage';

export const MAX_EPHEMERAL_PAGES = 3;
export const MAX_EPHEMERAL_TOTAL_CHARS = 8000;

export type PageSelectionParseResult =
  | { ok: true; pageNumbers: number[] }
  | { ok: false; error: string };

export type ExtractedPageText = {
  pageNumber: number;
  text: string;
  charCount: number;
  truncated: boolean;
};

export type CollectedPagesPreview = {
  requestedPages: number[];
  pages: ExtractedPageText[];
  scannedPages: number[];
  totalChars: number;
  originalTotalChars: number;
  truncated: boolean;
  coverageLabel: string;
  previewText: string;
};

export function parsePageSelectionSpec(
  spec: string,
  totalPages: number,
  maxPages = MAX_EPHEMERAL_PAGES,
): PageSelectionParseResult {
  const safeTotal = Number.isFinite(totalPages) ? Math.floor(totalPages) : 0;
  if (safeTotal <= 0) {
    return { ok: false, error: '当前 PDF 页数不可用，无法选择页码。' };
  }
  const normalized = spec.trim();
  if (!normalized) {
    return { ok: false, error: '请输入页码（例如 1、2-3 或 1,3）。' };
  }

  const tokens = normalized
    .split(/[,，、;\s]+/)
    .map((part) => part.trim())
    .filter(Boolean);

  if (tokens.length === 0) {
    return { ok: false, error: '请输入页码（例如 1、2-3 或 1,3）。' };
  }

  const pageSet = new Set<number>();
  for (const token of tokens) {
    const rangeMatch = token.match(/^(\d+)\s*[-–~]\s*(\d+)$/);
    if (rangeMatch) {
      const start = Number(rangeMatch[1]);
      const end = Number(rangeMatch[2]);
      if (!Number.isInteger(start) || !Number.isInteger(end) || start < 1 || end < 1) {
        return { ok: false, error: `无效页码范围：${token}` };
      }
      if (start > end) {
        return { ok: false, error: `页码范围起止颠倒：${token}` };
      }
      if (end > safeTotal) {
        return { ok: false, error: `页码 ${end} 超出文档总页数（共 ${safeTotal} 页）。` };
      }
      for (let p = start; p <= end; p += 1) {
        pageSet.add(p);
        if (pageSet.size > maxPages) {
          return { ok: false, error: `单次最多选择 ${maxPages} 页。` };
        }
      }
      continue;
    }

    if (!/^\d+$/.test(token)) {
      return { ok: false, error: `无法识别页码「${token}」，请输入如 1、2-3 或 1,3。` };
    }
    const page = Number(token);
    if (!Number.isInteger(page) || page < 1 || page > safeTotal) {
      return { ok: false, error: `页码 ${token} 超出文档范围（1–${safeTotal}）。` };
    }
    pageSet.add(page);
    if (pageSet.size > maxPages) {
      return { ok: false, error: `单次最多选择 ${maxPages} 页。` };
    }
  }

  const pageNumbers = [...pageSet].sort((a, b) => a - b);
  return { ok: true, pageNumbers };
}

export function formatPageCoverageLabel(pageNumbers: number[], totalChars?: number): string {
  if (pageNumbers.length === 0) return '未选中有效页';
  const sorted = [...new Set(pageNumbers)].sort((a, b) => a - b);
  let base: string;
  if (sorted.length === 1) {
    base = `第 ${sorted[0]} 页`;
  } else {
    const isConsecutive = sorted.every((num, idx) => idx === 0 || num - sorted[idx - 1] === 1);
    const rangeText = isConsecutive ? `${sorted[0]}–${sorted[sorted.length - 1]}` : sorted.join('、');
    base = `第 ${rangeText} 页（共 ${sorted.length} 页）`;
  }
  if (typeof totalChars === 'number' && Number.isFinite(totalChars) && totalChars >= 0) {
    return `${base} · ${totalChars.toLocaleString('en-US')} 字`;
  }
  return base;
}

export async function collectSelectedPagesText(
  session: Pick<LocalPdfSession, 'getPageTextInfo'>,
  pageNumbers: number[],
  maxTotalChars = MAX_EPHEMERAL_TOTAL_CHARS,
): Promise<CollectedPagesPreview> {
  const uniquePages = [...new Set(pageNumbers)]
    .filter((num) => Number.isInteger(num) && num >= 1)
    .sort((a, b) => a - b)
    .slice(0, MAX_EPHEMERAL_PAGES);

  const pages: ExtractedPageText[] = [];
  const scannedPages: number[] = [];
  let remainingBudget = Math.max(1, Math.floor(maxTotalChars));
  let totalChars = 0;
  let originalTotalChars = 0;
  let truncated = false;

  for (const pageNumber of uniquePages) {
    const info = await session.getPageTextInfo(pageNumber);
    const cleaned = typeof info?.text === 'string' ? info.text.trim() : '';
    if (!info?.hasTextLayer || !cleaned) {
      scannedPages.push(pageNumber);
      continue;
    }

    const codePoints = Array.from(cleaned);
    originalTotalChars += codePoints.length;

    if (remainingBudget <= 0) {
      truncated = true;
      continue;
    }

    let finalText = cleaned;
    let pageTruncated = false;
    // Slice by Unicode code points so surrogate pairs (math symbols/emoji) are never split,
    // and ensure UTF-16 length also stays within the backend character budget.
    if (cleaned.length > remainingBudget) {
      let endUnits = 0;
      const kept: string[] = [];
      for (const ch of codePoints) {
        if (endUnits + ch.length > remainingBudget) {
          break;
        }
        kept.push(ch);
        endUnits += ch.length;
      }
      finalText = kept.join('').trim();
      pageTruncated = true;
      truncated = true;
    }

    if (!finalText) {
      truncated = true;
      continue;
    }

    remainingBudget -= finalText.length;
    totalChars += finalText.length;
    pages.push({
      pageNumber,
      text: finalText,
      charCount: finalText.length,
      truncated: pageTruncated,
    });
  }

  const coverageLabel = formatPageCoverageLabel(
    pages.map((p) => p.pageNumber),
    pages.length > 0 ? totalChars : undefined,
  );
  const previewText = pages.map((p) => `[第 ${p.pageNumber} 页]\n${p.text}`).join('\n\n');

  return {
    requestedPages: uniquePages,
    pages,
    scannedPages,
    totalChars,
    originalTotalChars,
    truncated,
    coverageLabel,
    previewText,
  };
}

export function buildQuickLookupExcerptInput(
  selectedText: string,
  note?: string,
  sourceLabel = '外部划词查库',
): {
  docId: string;
  paragraphIndex: number;
  kind: ReaderAnnotationKind;
  sourceUnarchived: true;
  sourceProvenance: SourceProvenance;
  selectedText: string;
  note?: string;
} {
  const trimmedNote = note?.trim();
  return {
    docId: '',
    paragraphIndex: 0,
    kind: trimmedNote ? 'note' : 'highlight',
    sourceUnarchived: true,
    sourceProvenance: {
      fileName: sourceLabel.trim() || '外部划词查库',
      pageIndex: null,
    },
    selectedText: selectedText.trim(),
    ...(trimmedNote ? { note: trimmedNote } : {}),
  };
}

export const CHECKLIST_DATE_STATUS_META: Record<
  ChecklistDateStatus,
  { label: string; className: string }
> = {
  explicit: {
    label: '明确截止',
    className: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300',
  },
  ambiguous: {
    label: '日期有歧义 · 请核对',
    className: 'bg-amber-500/20 text-amber-800 dark:text-amber-200',
  },
  unspecified: {
    label: '未写明',
    className: 'bg-slate-500/15 text-slate-700 dark:text-slate-300',
  },
};

export function buildChecklistExcerptInput(
  item: EphemeralPageChecklistItem,
  meta: {
    fileName: string;
    contentHash?: string;
    coverageLabel?: string;
  },
): {
  docId: string;
  paragraphIndex: number;
  kind: ReaderAnnotationKind;
  sourceUnarchived: true;
  sourceProvenance: SourceProvenance;
  selectedText: string;
  note: string;
} {
  const pageNumber = Math.max(1, Math.floor(item.source_page || 1));
  const pageIndex = pageNumber - 1;
  const dueText = item.due_date?.trim() || '原文未写明';
  const statusLabel = CHECKLIST_DATE_STATUS_META[item.due_date_status]?.label ?? '未写明';
  const lines = [
    `任务：${item.task.trim()}`,
    `截止时间：${dueText}（${statusLabel}）`,
  ];
  if (item.due_date_note?.trim()) {
    lines.push(`日期说明：${item.due_date_note.trim()}`);
  }
  lines.push(`格式要求：${item.format_requirement?.trim() || '原文未写明'}`);
  lines.push(`提交方式：${item.submission_method?.trim() || '原文未写明'}`);
  if (item.quote?.trim()) {
    lines.push(`原文核对：${item.quote.trim()}`);
  }
  const summary = lines.join('\n');
  return {
    docId: '',
    paragraphIndex: pageIndex,
    kind: 'qa_excerpt',
    sourceUnarchived: true,
    sourceProvenance: {
      fileName: meta.fileName,
      pageIndex,
      section: meta.coverageLabel || `行动清单 · 第 ${pageNumber} 页`,
      ...(meta.contentHash ? { contentHash: meta.contentHash } : {}),
    },
    selectedText: item.quote?.trim() || item.task.trim(),
    note: summary,
  };
}

export function buildEphemeralPageExcerptInput(params: {
  text: string;
  fileName: string;
  contentHash?: string;
  pageNumber: number;
  coverageLabel: string;
  note?: string;
}): {
  docId: string;
  paragraphIndex: number;
  kind: ReaderAnnotationKind;
  sourceUnarchived: true;
  sourceProvenance: SourceProvenance;
  selectedText: string;
  note?: string;
} {
  const pageIndex = Math.max(0, Math.floor(params.pageNumber) - 1);
  const trimmedText = params.text.trim();
  const trimmedNote = params.note?.trim();
  return {
    docId: '',
    paragraphIndex: pageIndex,
    kind: trimmedNote ? 'note' : 'qa_excerpt',
    sourceUnarchived: true,
    sourceProvenance: {
      fileName: params.fileName,
      pageIndex,
      section: params.coverageLabel,
      ...(params.contentHash ? { contentHash: params.contentHash } : {}),
    },
    selectedText: trimmedText,
    // readerAnnotations.ts requires non-empty `note` for both `note` and `qa_excerpt`.
    note: trimmedNote || trimmedText,
  };
}
