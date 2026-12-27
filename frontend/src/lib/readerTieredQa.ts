import type { DocumentItem } from '../types/document';
import type { RagInlineHit } from '../types/rag';
import type { Filing } from './folders';
import type { OpenMode, ReadingMode } from './readerRagLocalFirst';
import { getOrCreateDeviceUUID } from '../utils/device';

export type ReaderQaScope = 'selection' | 'document' | 'folder' | 'library';
export type ReaderQaTier = 'auto' | 'tier1_selection' | 'tier2_hybrid' | 'tier3_rcs';
export type ResolvedReaderQaTier = 'tier1_selection' | 'tier2_hybrid' | 'tier3_rcs';

export const READER_QA_SCOPE_OPTIONS: Array<{
  value: ReaderQaScope;
  label: string;
}> = [
  { value: 'selection', label: '当前选区' },
  { value: 'document', label: '当前文档' },
  { value: 'folder', label: '当前文件夹' },
  { value: 'library', label: '全部个人库' },
];

export const READER_QA_TIER_OPTIONS: Array<{
  value: ReaderQaTier;
  label: string;
  shortLabel: string;
}> = [
  { value: 'auto', label: '自动推荐', shortLabel: '自动' },
  { value: 'tier1_selection', label: '快速解释', shortLabel: '快速' },
  { value: 'tier2_hybrid', label: '查库核验', shortLabel: '核验' },
  { value: 'tier3_rcs', label: '深度筛选', shortLabel: '深度' },
];

export const RESOLVED_TIER_LABELS: Record<ResolvedReaderQaTier, string> = {
  tier1_selection: '快速解释',
  tier2_hybrid: '查库核验',
  tier3_rcs: '深度筛选 RCS',
};

export const SCOPE_LABELS: Record<ReaderQaScope, string> = {
  selection: '选区',
  document: '本文',
  folder: '文件夹',
  library: '全库',
};

const COMPARISON_CUES = [
  '对比',
  '比较',
  '区别',
  '异同',
  '综合',
  '联系',
  '分歧',
  '冲突',
  'compare',
  'contrast',
  'difference',
  'versus',
  'vs',
  'across',
];

export function recommendQaTier(
  scope: ReaderQaScope,
  question: string,
): ResolvedReaderQaTier {
  if (scope === 'selection') return 'tier1_selection';
  const trimmed = question.trim();
  const lowered = trimmed.toLowerCase();
  if (
    (scope === 'folder' || scope === 'library') &&
    (trimmed.length >= 28 || COMPARISON_CUES.some((cue) => lowered.includes(cue)))
  ) {
    return 'tier3_rcs';
  }
  return 'tier2_hybrid';
}

export function resolveEffectiveReadingMode(
  preferredMode: ReadingMode,
  openMode: OpenMode,
): ReadingMode {
  // Contract 3: non-library sessions are locked to immersive mode.
  if (openMode !== 'library') return 'immersive';
  return preferredMode === 'sky' ? 'sky' : 'immersive';
}

const READING_MODE_STORAGE_PREFIX = 'pagesail.reading-mode.v1:';

export function loadReadingModePreference(
  deviceUuid?: string,
  storage: Pick<Storage, 'getItem'> | null = typeof window !== 'undefined' ? window.localStorage : null,
): ReadingMode {
  if (!storage) return 'immersive';
  try {
    const raw = storage.getItem(`${READING_MODE_STORAGE_PREFIX}${deviceUuid || getOrCreateDeviceUUID()}`);
    return raw === 'sky' ? 'sky' : 'immersive';
  } catch {
    return 'immersive';
  }
}

export function saveReadingModePreference(
  mode: ReadingMode,
  deviceUuid?: string,
  storage: Pick<Storage, 'setItem'> | null = typeof window !== 'undefined' ? window.localStorage : null,
): void {
  if (!storage) return;
  try {
    storage.setItem(
      `${READING_MODE_STORAGE_PREFIX}${deviceUuid || getOrCreateDeviceUUID()}`,
      mode === 'sky' ? 'sky' : 'immersive',
    );
  } catch {
    // Ignore storage quota failures for a non-critical preference.
  }
}

export type ResolvedReaderFolderScope = {
  folderId: string;
  folderName: string;
  docIds: string[];
};

export function resolveReaderFolderScope(
  currentDocId: string | null | undefined,
  visibleDocs: DocumentItem[],
  filing: Filing,
): ResolvedReaderFolderScope {
  const folderId = (currentDocId && filing.locations[currentDocId]) || 'inbox';
  const folderName =
    folderId === 'inbox'
      ? '待整理'
      : filing.folders.find((item) => item.id === folderId)?.name || '当前文件夹';
  const docIds = visibleDocs
    .filter((doc) => (filing.locations[doc.id] || 'inbox') === folderId)
    .map((doc) => doc.id);
  return { folderId, folderName, docIds };
}

export function buildSkyModeCacheKey(params: {
  deviceUuid: string;
  docId: string;
  paragraphId: string;
  paragraphText: string;
  libraryRevision: string;
}): string {
  // Preserve punctuation & exact text revision (aligns with M4 precision discipline).
  return JSON.stringify([
    params.deviceUuid,
    params.docId,
    params.paragraphId,
    params.paragraphText.trim().replace(/\s+/g, ' ').slice(0, 500),
    params.libraryRevision,
  ]);
}

export function buildSkyWhisperKey(hit: RagInlineHit): string {
  return hit.chunk_id?.trim() ? `chunk:${hit.chunk_id.trim()}` : `doc:${hit.doc_id}`;
}

export function selectSkyWhisperHits(
  hits: RagInlineHit[],
  dismissedKeys: Set<string>,
  maxCount = 2,
  excludeDocId?: string | null,
): RagInlineHit[] {
  const normalizedExclude = excludeDocId?.trim() || null;
  const selected: RagInlineHit[] = [];
  const seenDocs = new Set<string>();
  for (const hit of hits) {
    if (!hit.doc_id || !hit.content?.trim()) continue;
    if (normalizedExclude && hit.doc_id === normalizedExclude) continue;
    const key = buildSkyWhisperKey(hit);
    if (dismissedKeys.has(key)) continue;
    if (seenDocs.has(hit.doc_id)) continue;
    seenDocs.add(hit.doc_id);
    selected.push(hit);
    if (selected.length >= maxCount) break;
  }
  return selected;
}

const ANCHOR_LEAK_PATTERNS = [
  /[（(]\s*锚点\s*=\s*(?:<<<)?\s*rvp-[0-9a-z-]+\s*(?:>>>)?\s*[）)]/gi,
  /锚点\s*=\s*(?:<<<)?\s*rvp-[0-9a-z-]+\s*(?:>>>)?/gi,
  /<<<\s*rvp-[0-9a-z-]+\s*>>>/gi,
  /<<<|>>>/g,
];

export function sanitizeReaderQaDisplayAnswer(text: string): string {
  if (!text) return '';
  const anchorSentinel = '\u0000ANCHOR_REMOVED\u0000';
  return text
    .split(/(```[\s\S]*?```|~~~[\s\S]*?~~~)/g)
    .map((part, index) => {
      if (index % 2 === 1) return part;
      let cleaned = part;
      for (const pattern of ANCHOR_LEAK_PATTERNS) {
        cleaned = cleaned.replace(pattern, anchorSentinel);
      }
      return cleaned
        .replace(/[（(]\s*\u0000ANCHOR_REMOVED\u0000\s*[）)]/g, '')
        .replace(/[ \t]+\u0000ANCHOR_REMOVED\u0000/g, '')
        .replace(/\u0000ANCHOR_REMOVED\u0000/g, '')
        .replace(/[ \t]{2,}/g, ' ');
    })
    .join('')
    .replace(/[ \t]+([，。；：、,.!?;:）)])/g, '$1')
    .trim();
}
