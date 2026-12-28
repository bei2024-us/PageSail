import type { DocumentItem } from '../types/document';

export type OfflineNodeEvidenceItem = {
  docId: string;
  title: string;
  snippet: string;
  relevance: '标题命中' | '正文命中';
  score: number;
  paragraphId?: string | null;
  paragraphIndex?: number | null;
};

const EVIDENCE_SCAN_CHAR_LIMIT = 12_000;
const EVIDENCE_SNIPPET_LIMIT = 120;

export const normalizeNodeLabel = (label: string): string =>
  label.replace(/\s+/g, ' ').trim();

const normalizeSearchText = (text: string): string =>
  text
    .replace(/\s+/g, '')
    .replace(/[“”"'`]/g, '')
    .toLowerCase();

const isAsciiAlnum = (value: string): boolean => /^[a-z0-9-]+$/i.test(value);

const escapeRegExp = (value: string): string =>
  value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export const buildSearchVariants = (label: string): string[] => {
  const base = normalizeNodeLabel(label);
  const compact = base.replace(/\s+/g, '');
  const raw = [
    base,
    compact,
    compact.toLowerCase(),
    compact.replace(/\//g, ''),
    compact.toLowerCase().replace(/\//g, ''),
  ];
  if (base === 'A/B测试') {
    raw.push('AB测试', 'ab测试');
  }
  const deduped = new Map<string, string>();
  for (const item of raw) {
    const norm = normalizeSearchText(item);
    if (norm && !deduped.has(norm)) {
      deduped.set(norm, item);
    }
  }
  return Array.from(deduped.values());
};

export const findVariantMatchSpans = (text: string, variants: string[]): Array<[number, number]> => {
  const compacted = text.replace(/\s+/g, ' ').trim();
  if (!compacted) return [];
  const compactedLower = compacted.toLowerCase();
  const normalizedVariants = Array.from(
    new Set(variants.map(normalizeSearchText).filter(Boolean)),
  ).sort((a, b) => b.length - a.length);

  const spans: Array<[number, number]> = [];
  for (const variant of normalizedVariants) {
    if (isAsciiAlnum(variant)) {
      const pattern = new RegExp(`(?<![a-z0-9])${escapeRegExp(variant)}(?![a-z0-9])`, 'g');
      for (const match of compactedLower.matchAll(pattern)) {
        if (typeof match.index === 'number') {
          spans.push([match.index, match.index + match[0].length]);
        }
      }
    } else {
      const patternStr = Array.from(variant).map(escapeRegExp).join('\\s*');
      if (!patternStr) continue;
      const pattern = new RegExp(patternStr, 'gi');
      for (const match of compacted.matchAll(pattern)) {
        if (typeof match.index === 'number') {
          spans.push([match.index, match.index + match[0].length]);
        }
      }
    }
  }

  spans.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const merged: Array<[number, number]> = [];
  for (const [start, end] of spans) {
    const prev = merged[merged.length - 1];
    if (prev && start < prev[1]) {
      if (end > prev[1]) prev[1] = end;
      continue;
    }
    merged.push([start, end]);
  }
  return merged;
};

export const countVariantHits = (text: string, variants: string[]): number =>
  findVariantMatchSpans(text, variants).length;

export const summarizeDocument = (raw: string): string => {
  const cleaned = raw.replace(/\s+/g, ' ').trim();
  if (!cleaned) return '暂无摘要';
  return cleaned.length > 56 ? `${cleaned.slice(0, 56)}...` : cleaned;
};

export const compactEvidenceSnippet = (
  text: string,
  limit = EVIDENCE_SNIPPET_LIMIT,
  matchSpan?: [number, number] | null,
): string => {
  const compacted = text.replace(/\s+/g, ' ').trim();
  if (compacted.length <= limit) return compacted;
  if (!matchSpan || matchSpan[1] <= limit) {
    return `${compacted.slice(0, limit)}...`;
  }
  const [matchStart, matchEnd] = matchSpan;
  const half = Math.max(0, Math.floor((limit - (matchEnd - matchStart)) / 2));
  let windowStart = Math.max(0, matchStart - half);
  const windowEnd = Math.min(compacted.length, windowStart + limit);
  if (windowEnd === compacted.length) {
    windowStart = Math.max(0, windowEnd - limit);
  }
  const prefix = windowStart > 0 ? '...' : '';
  const suffix = windowEnd < compacted.length ? '...' : '';
  return `${prefix}${compacted.slice(windowStart, windowEnd)}${suffix}`;
};

const extractEvidenceSnippet = (raw: string, variants: string[]): string => {
  const candidates = raw
    .replace(/\r\n/g, '\n')
    .split(/\n{2,}|(?<=[。！？!?])/)
    .map((item) => item.replace(/\s+/g, ' ').trim())
    .filter(Boolean);

  let best = '';
  let bestScore = 0;
  let bestSpan: [number, number] | null = null;
  for (const candidate of candidates) {
    const spans = findVariantMatchSpans(candidate, variants);
    if (spans.length === 0) continue;
    if (spans.length > bestScore || (spans.length === bestScore && candidate.length < best.length)) {
      best = candidate;
      bestScore = spans.length;
      bestSpan = spans[0];
    }
  }

  if (!best) {
    return compactEvidenceSnippet(raw);
  }
  return compactEvidenceSnippet(best, EVIDENCE_SNIPPET_LIMIT, bestSpan);
};

export const buildOfflineNodeEvidence = (
  label: string,
  docs: DocumentItem[],
): OfflineNodeEvidenceItem[] => {
  const variants = buildSearchVariants(label);
  return docs
    .map((doc) => {
      const searchableContent = doc.raw_content.slice(0, EVIDENCE_SCAN_CHAR_LIMIT);
      const titleHits = countVariantHits(doc.title, variants);
      const bodyHits = countVariantHits(searchableContent, variants);
      if (titleHits === 0 && bodyHits === 0) {
        return null;
      }
      const snippet = extractEvidenceSnippet(searchableContent, variants);
      return {
        docId: doc.id,
        title: normalizeNodeLabel(doc.title),
        snippet,
        relevance: titleHits > 0 ? '标题命中' : '正文命中',
        score: titleHits * 4 + Math.min(4, bodyHits) * 1.5,
      } satisfies OfflineNodeEvidenceItem;
    })
    .filter((item): item is OfflineNodeEvidenceItem => item !== null)
    .sort((a, b) => b.score - a.score || a.title.localeCompare(b.title, 'zh-CN'))
    .slice(0, 3);
};
