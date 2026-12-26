import type { DocumentItem } from '../types/document';
import type { RagInlineHit, RagInlineRequest, RagInlineResponse, SourceOrigin } from '../types/rag';
import type { Filing } from './folders';
import { fetchInlineRag } from '../api/rag';
import {
  MAX_TRANSLATION_SCOPE_DOC_IDS,
  MAX_TRANSLATION_SEARCH_QUERY_LENGTH,
  TARGET_LANG_LABELS,
  searchCloudTranslations,
  type TargetLang,
  type TranslationSearchHit,
  type TranslationSearchResponse,
} from '../api/translations';

export const MAX_CLOUD_SCOPE_DOC_IDS = MAX_TRANSLATION_SCOPE_DOC_IDS;
import {
  getTranslationCacheVersion,
  searchLocalTranslationCache,
  type LocalTranslationSearchHit,
} from '../offline/translationCache';
import { resolveDegradedNotice } from './degradedDocument';
import { parseVoiceNoteContent } from './voiceNote';
import { matchesTermPhrase } from '../offline/connections';
import { normalizeLocalRagText } from '../offline/localRagTokenizer';
import { retrieveLocalRagHits, type RetrieveLocalRagOptions } from '../offline/localRagRetriever';
import { readLocalEmbeddingModelState } from '../offline/localEmbeddingModelManager';
import {
  expandQueryWithConfirmedTerms,
  getTerminologyVersion,
  type ConfirmedTermMatch,
} from '../offline/terminologyStore';
import {
  UNARCHIVED_SOURCE_LABEL,
  getReadingMemoriesVersion,
  isUnarchivedAnnotation,
  type ReaderAnnotation,
} from '../offline/readerAnnotations';
import { readLocalVectorStore, type LocalVectorStoreSnapshot } from '../offline/vectorStore';
import { mathAwareExcerpt } from './mathText';

export type LibraryMatch = {
  doc: DocumentItem;
  kind: string;
  excerpt: string;
  anchor: string;
};

export type SearchMatchType =
  | 'literal'
  | 'translation_literal'
  | 'confirmed_term'
  | 'semantic'
  | 'relation';

export type UnifiedSearchChannel = 'local_lexical' | 'local_vector' | 'cloud';

export type SearchMode = 'combined' | 'literal_only';

export type SearchScopeMode = 'all' | 'folder';

export type UnifiedSearchHit = {
  docId: string;
  chunkId?: string;
  anchorId?: string | null;
  pageIndex?: number | null;
  matchType: SearchMatchType;
  evidenceText: string;
  provenance: string;
  channel: UnifiedSearchChannel;
  title?: string;
  anchorText?: string;
  score?: number;
  previewOnly?: boolean;
  matchedTerm?: string;
  expandedTerm?: string;
  sourceDocId?: string | null;
  sourceOrigin?: SourceOrigin;
  translatedText?: string;
  originalExcerpt?: string;
  targetLang?: TargetLang;
};

export const SOURCE_ORIGIN_LABELS: Record<SourceOrigin, string> = {
  original_doc: '原文',
  user_note: '人工笔记',
  ai_verified_note: 'AI 核验笔记',
};

export type GroupedDocumentSearchResult = {
  docId: string;
  doc?: DocumentItem;
  title: string;
  primaryHit: UnifiedSearchHit;
  additionalHits: UnifiedSearchHit[];
  totalHits: number;
  topScore: number;
  previewOnly: boolean;
};

export const SEARCH_MATCH_TYPE_LABELS: Record<SearchMatchType, string> = {
  literal: '原词命中',
  translation_literal: '译文字面命中',
  confirmed_term: '已确认的对应词',
  semantic: '语义相关',
  relation: '相关应用或分歧',
};

const MATCH_TYPE_PRIORITY_BONUS: Record<SearchMatchType, number> = {
  literal: 1.0,
  translation_literal: 0.75,
  confirmed_term: 0.5,
  relation: 0.25,
  semantic: 0,
};

const RRF_K = 60;
const MAX_SHELF_CACHE_ENTRIES = 48;

export type ResolvedFolderScope = {
  scopeDocIds: string[] | undefined;
  scopedDocs: DocumentItem[];
  isEmptyFolder: boolean;
  scopeLabel: string;
  folderMembershipKey: string;
};

export function resolveFolderScope(
  docs: DocumentItem[],
  filing: Filing,
  scopeMode: SearchScopeMode,
  folderId?: string,
): ResolvedFolderScope {
  if (scopeMode === 'all') {
    return {
      scopeDocIds: undefined,
      scopedDocs: docs,
      isEmptyFolder: false,
      scopeLabel: '全部个人库',
      folderMembershipKey: 'all',
    };
  }
  const targetFolderId = folderId?.trim() || 'inbox';
  const scopedDocs = docs.filter((doc) => (filing.locations[doc.id] || 'inbox') === targetFolderId);
  const scopeDocIds = scopedDocs.map((doc) => doc.id).sort();
  const folderName =
    targetFolderId === 'inbox'
      ? '待整理'
      : filing.folders.find((f) => f.id === targetFolderId)?.name || '当前文件夹';
  return {
    scopeDocIds,
    scopedDocs,
    isEmptyFolder: scopeDocIds.length === 0,
    scopeLabel: folderName,
    folderMembershipKey: `${targetFolderId}:${scopeDocIds.join(',')}`,
  };
}

export function matchLibrary(docs: DocumentItem[], input: string, tab = '全部'): LibraryMatch[] {
  const q = input.trim().toLowerCase();
  const result: LibraryMatch[] = [];
  if (!q || tab === '联想记录') return result;
  for (const doc of docs) {
    const voice = doc.document_type === 'voice_note';
    const body = doc.raw_content || doc.content_preview || '';
    const text = voice ? parseVoiceNoteContent(body).transcript : body;
    const fields = [
      ['语音转写', voice ? text : ''],
      [
        '图注',
        (doc.image_assets || [])
          .map((a) => [a.caption, a.footnote].filter(Boolean).join(' '))
          .join('\n'),
      ],
      ['正文', body],
      ['摘要', doc.content_preview],
      ['标题', doc.title],
      ['文件名', doc.source_file_name],
      ['网址', doc.source_url],
    ];
    for (const [kind, value] of fields) {
      if (!kind || !value || (tab !== '全部' && tab !== '资料' && tab !== kind)) continue;
      const at = value.toLowerCase().indexOf(q);
      if (at < 0) continue;
      const start = Math.max(value.lastIndexOf('\n', at) + 1, at - 42);
      const excerpt = mathAwareExcerpt(value.slice(start, at + q.length + 95).split('\n')[0].trim(), 180, '');
      const anchor = kind === '正文' || kind === '语音转写' || kind === '摘要' ? excerpt : '';
      result.push({ doc, kind, excerpt, anchor });
      break;
    }
  }
  return result;
}

export function matchMemories(
  items: ReaderAnnotation[],
  titles: Map<string, string>,
  input: string,
): ReaderAnnotation[] {
  const q = input.toLowerCase().trim();
  return items.filter(
    (m) =>
      !q ||
      [
        m.question,
        m.originalIdea,
        m.selectedText,
        m.paragraphPreview,
        m.note,
        m.sourceTitle,
        m.via,
        m.sourceProvenance?.fileName,
        m.sourceProvenance?.section,
        isUnarchivedAnnotation(m) ? UNARCHIVED_SOURCE_LABEL : undefined,
        titles.get(m.docId),
        titles.get(m.sourceDocId || ''),
      ].some((x) => x?.toLowerCase().includes(q)),
  );
}

const isPreviewOnlyDoc = (doc: DocumentItem): boolean =>
  doc.content_is_preview === true || !doc.raw_content?.trim();

const extractExcerptAround = (value: string, at: number, needleLength: number): string => {
  const lineStart = Math.max(value.lastIndexOf('\n', at) + 1, at - 42);
  return mathAwareExcerpt(value.slice(lineStart, at + needleLength + 95).split('\n')[0].trim(), 180, '');
};

export function collectLiteralHits(
  docs: DocumentItem[],
  input: string,
  tab = '全部',
  maxPerDoc = 5,
): UnifiedSearchHit[] {
  const q = input.trim().toLowerCase();
  if (!q || tab === '联想记录') return [];
  const hits: UnifiedSearchHit[] = [];

  for (const doc of docs) {
    const voice = doc.document_type === 'voice_note';
    const hasFullRaw = Boolean(doc.raw_content?.trim()) && doc.content_is_preview !== true;
    const body = doc.raw_content || '';
    const preview = doc.content_preview || '';
    const voiceText = voice ? parseVoiceNoteContent(body || preview).transcript : '';
    const captionText = (doc.image_assets || [])
      .map((a) => [a.caption, a.footnote].filter(Boolean).join(' '))
      .filter(Boolean)
      .join('\n');

    const fields: Array<[string, string, boolean]> = [
      ['语音转写', voice ? voiceText : '', !hasFullRaw],
      ['图注', captionText, false],
      ['正文', body, doc.content_is_preview === true],
      ['摘要', preview, true],
      ['标题', doc.title || '', isPreviewOnlyDoc(doc)],
      ['文件名', doc.source_file_name || '', isPreviewOnlyDoc(doc)],
      ['网址', doc.source_url || '', isPreviewOnlyDoc(doc)],
    ];

    let docHits = 0;
    const seenLines = new Set<string>();

    for (const [kind, value, fieldPreviewOnly] of fields) {
      if (!value || (tab !== '全部' && tab !== '资料' && tab !== kind)) continue;
      const lowerValue = value.toLowerCase();
      let fromIndex = 0;

      while (fromIndex < lowerValue.length && docHits < maxPerDoc) {
        const at = lowerValue.indexOf(q, fromIndex);
        if (at < 0) break;
        const excerpt = extractExcerptAround(value, at, q.length);
        const normKey = normalizeLocalRagText(excerpt).slice(0, 80);
        if (excerpt && !seenLines.has(normKey)) {
          seenLines.add(normKey);
          const anchorText = kind === '正文' || kind === '语音转写' || kind === '摘要' ? excerpt : '';
          hits.push({
            docId: doc.id,
            title: doc.title,
            matchType: 'literal',
            evidenceText: excerpt,
            anchorText,
            provenance: kind,
            channel: 'local_lexical',
            previewOnly: fieldPreviewOnly && isPreviewOnlyDoc(doc),
            sourceOrigin: 'original_doc',
          });
          docHits += 1;
        }
        const nextLineBreak = lowerValue.indexOf('\n', at + q.length);
        if (nextLineBreak < 0) break;
        fromIndex = nextLineBreak + 1;
      }

      if (docHits >= maxPerDoc) break;
    }
  }

  return hits;
}

export function collectConfirmedTermHits(
  docs: DocumentItem[],
  query: string,
  options?: {
    allDocsById?: ReadonlyMap<string, DocumentItem>;
    domain?: string;
    includeUnscoped?: boolean;
    deviceUuid?: string;
    tab?: string;
    expandTerms?: (
      query: string,
      opts?: { domain?: string; includeUnscoped?: boolean; deviceUuid?: string },
    ) => ConfirmedTermMatch[];
  },
): UnifiedSearchHit[] {
  const tab = options?.tab ?? '全部';
  if (!query.trim() || tab === '联想记录') return [];
  const expander = options?.expandTerms ?? expandQueryWithConfirmedTerms;
  const termMatches = expander(query, {
    domain: options?.domain,
    includeUnscoped: options?.includeUnscoped,
    deviceUuid: options?.deviceUuid,
  });
  if (termMatches.length === 0) return [];

  const allDocsById = options?.allDocsById;
  const hits: UnifiedSearchHit[] = [];

  for (const doc of docs) {
    if (resolveDegradedNotice(doc)) continue;
    const voice = doc.document_type === 'voice_note';
    const rawBody = doc.raw_content || doc.content_preview || '';
    const searchableBody = voice ? parseVoiceNoteContent(rawBody).transcript : rawBody;
    const captionText = (doc.image_assets || [])
      .map((a) => [a.caption, a.footnote].filter(Boolean).join(' '))
      .filter(Boolean)
      .join('\n');

    const candidateSections: Array<{ kind: string; text: string }> = [];
    if (tab === '全部' || tab === '资料') {
      candidateSections.push({ kind: voice ? '语音转写' : '正文', text: searchableBody });
      if (captionText) candidateSections.push({ kind: '图注', text: captionText });
    } else if (tab === '语音转写' && voice) {
      candidateSections.push({ kind: '语音转写', text: searchableBody });
    } else if (tab === '图注' && captionText) {
      candidateSections.push({ kind: '图注', text: captionText });
    }

    const previewOnly = isPreviewOnlyDoc(doc);

    for (const match of termMatches) {
      const normalizedExpanded = normalizeLocalRagText(match.expandedTerm);
      if (!normalizedExpanded) continue;
      const sourceTitle = match.entry.sourceDocId
        ? allDocsById?.get(match.entry.sourceDocId)?.title
        : undefined;
      const provenanceBase = sourceTitle
        ? `词条来源：${sourceTitle}（${match.matchedTerm} → ${match.expandedTerm}）`
        : `已确认词条：${match.matchedTerm} → ${match.expandedTerm}`;

      let foundForPair = false;
      for (const section of candidateSections) {
        const lines = section.text.split(/\r?\n/);
        for (const rawLine of lines) {
          const line = rawLine.trim();
          if (!line) continue;
          const normalizedLine = normalizeLocalRagText(line);
          if (!matchesTermPhrase(normalizedLine, normalizedExpanded)) continue;
          hits.push({
            docId: doc.id,
            title: doc.title,
            anchorId: match.entry.sourceDocId === doc.id ? (match.entry.sourceAnchor ?? null) : null,
            matchType: 'confirmed_term',
            evidenceText: mathAwareExcerpt(line, 220, ''),
            anchorText: mathAwareExcerpt(line, 220, ''),
            provenance: `${provenanceBase} · ${section.kind}`,
            channel: 'local_lexical',
            previewOnly,
            matchedTerm: match.matchedTerm,
            expandedTerm: match.expandedTerm,
            sourceDocId: match.entry.sourceDocId ?? null,
            sourceOrigin: 'original_doc',
          });
          foundForPair = true;
          break;
        }
        if (foundForPair) break;
      }
    }
  }

  return hits;
}

export function collectRelationHits(
  scopedDocs: DocumentItem[],
  memories: ReaderAnnotation[],
  query: string,
): UnifiedSearchHit[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const scopedById = new Map(scopedDocs.map((doc) => [doc.id, doc]));
  const hits: UnifiedSearchHit[] = [];

  for (const memory of memories) {
    if (memory.kind !== 'recall') continue;
    const textBlob = [
      memory.question,
      memory.originalIdea,
      memory.selectedText,
      memory.note,
      memory.sourceTitle,
      memory.via,
    ]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();
    if (!textBlob.includes(q)) continue;

    const targetDocId =
      memory.sourceDocId && scopedById.has(memory.sourceDocId)
        ? memory.sourceDocId
        : scopedById.has(memory.docId)
          ? memory.docId
          : null;
    if (!targetDocId) continue;

    const targetDoc = scopedById.get(targetDocId)!;
    const evidenceText = (memory.note || memory.selectedText || memory.question).trim();
    if (!evidenceText) continue;

    hits.push({
      docId: targetDocId,
      title: targetDoc.title,
      anchorId: targetDocId === memory.docId ? memory.paragraphId : null,
      pageIndex: null,
      matchType: 'relation',
      evidenceText,
      anchorText: evidenceText,
      provenance: memory.via || '已核实联想',
      channel: 'local_lexical',
      previewOnly: isPreviewOnlyDoc(targetDoc),
      sourceDocId: memory.sourceDocId ?? null,
      sourceOrigin: memory.via?.includes('AI') ? 'ai_verified_note' : 'user_note',
    });
  }

  return hits;
}

const resolveValidSourceOrigin = (
  value?: SourceOrigin | string | null,
  context?: { contentType?: string | null; docId?: string },
): SourceOrigin => {
  if (value === 'user_note' || value === 'ai_verified_note' || value === 'original_doc') {
    return value;
  }
  if (
    context?.contentType === 'learning_memory' ||
    context?.contentType === 'handwritten_index_card' ||
    context?.docId?.startsWith('memory:')
  ) {
    return 'user_note';
  }
  return 'original_doc';
};

const mapRagHitsToUnifiedHits = (
  ragHits: RagInlineHit[],
  docsById: ReadonlyMap<string, DocumentItem>,
  channel: 'local_vector' | 'cloud',
  allowedDocIds: ReadonlySet<string> | null,
): UnifiedSearchHit[] => {
  const mapped: UnifiedSearchHit[] = [];
  for (const hit of ragHits) {
    const isStandaloneMemory = hit.doc_id.startsWith('memory:');
    if (allowedDocIds !== null && !allowedDocIds.has(hit.doc_id)) {
      continue;
    }
    const doc = docsById.get(hit.doc_id);
    if (!doc && !(allowedDocIds === null && isStandaloneMemory)) continue;
    const evidenceText = hit.content.trim();
    if (!evidenceText) continue;
    const defaultProvenance = channel === 'cloud' ? '云端语义检索' : '本机向量检索';
    mapped.push({
      docId: hit.doc_id,
      title: doc?.title || (isStandaloneMemory ? hit.section_title?.trim() || '独立学习记忆' : hit.doc_id),
      chunkId: hit.chunk_id,
      anchorId: hit.stable_paragraph_id ?? null,
      pageIndex:
        typeof hit.page_index === 'number' && Number.isFinite(hit.page_index)
          ? hit.page_index
          : null,
      matchType: 'semantic',
      evidenceText,
      anchorText: mathAwareExcerpt(evidenceText, 140, ''),
      provenance: hit.section_title?.trim() || defaultProvenance,
      channel,
      score: hit.rerank_score ?? hit.score,
      previewOnly: doc ? isPreviewOnlyDoc(doc) : false,
      sourceOrigin: resolveValidSourceOrigin(hit.source_origin, {
        contentType: hit.content_type,
        docId: hit.doc_id,
      }),
    });
  }
  return mapped;
};

export type CloudScopeCompatibilityResult = {
  acceptedHits: RagInlineHit[];
  legacyScopeUnsupported: boolean;
  notice: string | null;
};

export function evaluateCloudScopeCompatibility(
  response: RagInlineResponse,
  scopeDocIds: string[] | undefined,
): CloudScopeCompatibilityResult {
  if (scopeDocIds === undefined) {
    return {
      acceptedHits: response.hits || [],
      legacyScopeUnsupported: false,
      notice: null,
    };
  }
  if (response.trace?.scope_applied !== true) {
    return {
      acceptedHits: [],
      legacyScopeUnsupported: true,
      notice: '当前后端暂不支持文件夹范围筛选，已自动仅展示本机检索结果。',
    };
  }
  const allowed = new Set(scopeDocIds);
  return {
    acceptedHits: (response.hits || []).filter((hit) => allowed.has(hit.doc_id)),
    legacyScopeUnsupported: false,
    notice: null,
  };
}

const buildTextDedupKey = (hit: UnifiedSearchHit): string =>
  normalizeLocalRagText(hit.evidenceText).slice(0, 80);

const buildAnchorDedupKey = (hit: UnifiedSearchHit): string | null =>
  hit.anchorId && hit.anchorId.trim() ? hit.anchorId.trim() : null;

const isHigherPriorityMatch = (candidate: SearchMatchType, current: SearchMatchType): boolean =>
  MATCH_TYPE_PRIORITY_BONUS[candidate] > MATCH_TYPE_PRIORITY_BONUS[current];

const pushTextIndex = (byText: Map<string, number[]>, textKey: string, idx: number): void => {
  if (!textKey) return;
  const list = byText.get(textKey);
  if (!list) {
    byText.set(textKey, [idx]);
  } else if (!list.includes(idx)) {
    list.push(idx);
  }
};

export function fuseAndGroupSearchHits(
  channelLists: UnifiedSearchHit[][],
  docsById: ReadonlyMap<string, DocumentItem>,
): GroupedDocumentSearchResult[] {
  type MergedHit = UnifiedSearchHit & { rrfScore: number };
  type DocBucket = {
    entries: MergedHit[];
    byAnchor: Map<string, number>;
    byText: Map<string, number[]>;
  };
  const byDoc = new Map<string, DocBucket>();

  for (const list of channelLists) {
    list.forEach((hit, index) => {
      const rank = index + 1;
      const rrfContribution = 1 / (RRF_K + rank);
      let bucket = byDoc.get(hit.docId);
      if (!bucket) {
        bucket = { entries: [], byAnchor: new Map(), byText: new Map() };
        byDoc.set(hit.docId, bucket);
      }
      const anchorKey = buildAnchorDedupKey(hit);
      const textKey = buildTextDedupKey(hit);
      const originKey: SourceOrigin = hit.sourceOrigin ?? 'original_doc';
      const scopedAnchorKey = anchorKey !== null ? `${originKey}::${anchorKey}` : null;
      // M5: text fallback must never merge two hits that carry distinct anchorIds
      // or different source origins (preserve user_note / ai_verified_note alongside original_doc).
      let existingIndex: number | undefined;
      if (scopedAnchorKey !== null) {
        existingIndex = bucket.byAnchor.get(scopedAnchorKey);
        if (existingIndex === undefined && textKey) {
          const candidates = bucket.byText.get(textKey);
          if (candidates) {
            existingIndex = candidates.find(
              (idx) =>
                (bucket!.entries[idx].sourceOrigin ?? 'original_doc') === originKey &&
                buildAnchorDedupKey(bucket!.entries[idx]) === null,
            );
          }
        }
      } else if (textKey) {
        const candidates = bucket.byText.get(textKey);
        if (candidates) {
          existingIndex = candidates.find(
            (idx) => (bucket!.entries[idx].sourceOrigin ?? 'original_doc') === originKey,
          );
        }
      }

      if (existingIndex === undefined) {
        const nextIndex = bucket.entries.length;
        bucket.entries.push({
          ...hit,
          anchorId: anchorKey,
          sourceOrigin: originKey,
          rrfScore: rrfContribution,
        });
        if (scopedAnchorKey !== null) bucket.byAnchor.set(scopedAnchorKey, nextIndex);
        pushTextIndex(bucket.byText, textKey, nextIndex);
        return;
      }

      const existing = bucket.entries[existingIndex];
      const existingAnchor = buildAnchorDedupKey(existing);
      const nextRrf = existing.rrfScore + rrfContribution;
      const merged: MergedHit = isHigherPriorityMatch(hit.matchType, existing.matchType)
        ? {
            ...hit,
            anchorId: anchorKey ?? existingAnchor ?? null,
            pageIndex: hit.pageIndex ?? existing.pageIndex ?? null,
            chunkId: hit.chunkId ?? existing.chunkId,
            anchorText: hit.anchorText || existing.anchorText,
            sourceOrigin: originKey,
            translatedText: hit.translatedText || existing.translatedText,
            originalExcerpt: hit.originalExcerpt || existing.originalExcerpt || (existing.matchType !== 'translation_literal' ? existing.evidenceText : undefined),
            targetLang: hit.targetLang ?? existing.targetLang,
            rrfScore: nextRrf,
          }
        : {
            ...existing,
            anchorId: existingAnchor ?? anchorKey ?? null,
            pageIndex: existing.pageIndex ?? hit.pageIndex ?? null,
            chunkId: existing.chunkId ?? hit.chunkId,
            anchorText: existing.anchorText || hit.anchorText,
            sourceOrigin: existing.sourceOrigin ?? originKey,
            previewOnly: existing.previewOnly && hit.previewOnly,
            translatedText: existing.translatedText || hit.translatedText,
            originalExcerpt: existing.originalExcerpt || hit.originalExcerpt || (hit.matchType !== 'translation_literal' ? hit.evidenceText : undefined),
            targetLang: existing.targetLang ?? hit.targetLang,
            rrfScore: nextRrf,
          };

      bucket.entries[existingIndex] = merged;
      if (scopedAnchorKey !== null) bucket.byAnchor.set(scopedAnchorKey, existingIndex);
      pushTextIndex(bucket.byText, textKey, existingIndex);
      const mergedAnchorKey = buildAnchorDedupKey(merged);
      if (mergedAnchorKey !== null) {
        bucket.byAnchor.set(`${merged.sourceOrigin ?? originKey}::${mergedAnchorKey}`, existingIndex);
      }
      const mergedTextKey = buildTextDedupKey(merged);
      pushTextIndex(bucket.byText, mergedTextKey, existingIndex);
    });
  }

  const groups: GroupedDocumentSearchResult[] = [];
  for (const [docId, bucket] of byDoc.entries()) {
    const scoredHits = bucket.entries
      .map((item) => {
        const finalScore = MATCH_TYPE_PRIORITY_BONUS[item.matchType] + item.rrfScore;
        const { rrfScore: _rrfScore, ...rest } = item;
        void _rrfScore;
        return {
          ...rest,
          score: finalScore,
        } satisfies UnifiedSearchHit;
      })
      .sort((a, b) => (b.score ?? 0) - (a.score ?? 0));

    if (scoredHits.length === 0) continue;
    const doc = docsById.get(docId);
    const primaryHit = scoredHits[0];
    const additionalHits = scoredHits.slice(1);
    groups.push({
      docId,
      doc,
      title: doc?.title || primaryHit.title || docId,
      primaryHit,
      additionalHits,
      totalHits: scoredHits.length,
      topScore: primaryHit.score ?? 0,
      previewOnly: Boolean(doc ? isPreviewOnlyDoc(doc) : primaryHit.previewOnly),
    });
  }

  return groups.sort((a, b) => b.topScore - a.topScore);
}

export type ShelfSearchCacheKeyParams = {
  deviceUuid: string;
  query: string;
  mode: SearchMode;
  tab: string;
  scopeKey: string;
  folderMembershipKey: string;
  terminologyVersion: number;
  vectorStoreVersion: string;
  translationCacheVersion?: number;
  allowCloud: boolean;
  allowCloudTranslationSearch?: boolean;
  docsRevision?: string;
  domain?: string;
  memoriesVersion?: string | number;
};

export function collectLocalTranslationHits(
  scopedDocs: DocumentItem[],
  query: string,
  options?: {
    deviceUuid?: string;
    targetLang?: TargetLang;
    limit?: number;
    searchLocalTranslations?: typeof searchLocalTranslationCache;
  },
): UnifiedSearchHit[] {
  const trimmed = query.trim();
  if (!trimmed || scopedDocs.length === 0) return [];
  const docsById = new Map(scopedDocs.map((doc) => [doc.id, doc]));
  const scopedDocIds = scopedDocs.map((doc) => doc.id);
  const runLocal = options?.searchLocalTranslations ?? searchLocalTranslationCache;
  const rawHits: LocalTranslationSearchHit[] = runLocal({
    query: trimmed,
    scopedDocIds,
    targetLang: options?.targetLang,
    limit: options?.limit ?? 20,
    deviceUuid: options?.deviceUuid,
  });
  return rawHits
    .filter((hit) => docsById.has(hit.docId))
    .map((hit) => {
      const doc = docsById.get(hit.docId)!;
      return {
        docId: hit.docId,
        anchorId: hit.anchorId,
        matchType: 'translation_literal' as const,
        evidenceText: hit.matchedExcerpt || hit.translatedText,
        provenance: `译文（${TARGET_LANG_LABELS[hit.targetLang] || hit.targetLang}）`,
        channel: 'local_lexical' as const,
        title: doc.title,
        anchorText: hit.originalExcerpt || hit.translatedText,
        sourceOrigin: 'original_doc' as const,
        translatedText: hit.translatedText,
        originalExcerpt: hit.originalExcerpt,
        targetLang: hit.targetLang,
      };
    });
}

function mapCloudTranslationHitsToUnifiedHits(
  hits: TranslationSearchHit[],
  scopedDocsById: ReadonlyMap<string, DocumentItem>,
  allowedDocIds: ReadonlySet<string> | null,
): UnifiedSearchHit[] {
  const mapped: UnifiedSearchHit[] = [];
  for (const hit of hits) {
    if (allowedDocIds && !allowedDocIds.has(hit.doc_id)) continue;
    const doc = scopedDocsById.get(hit.doc_id);
    if (!doc) continue;
    mapped.push({
      docId: hit.doc_id,
      anchorId: hit.anchor_id,
      matchType: 'translation_literal',
      evidenceText: hit.matched_excerpt || hit.translated_text,
      provenance: `云端译文（${TARGET_LANG_LABELS[hit.target_lang] || hit.target_lang}）`,
      channel: 'cloud',
      title: doc.title,
      anchorText: hit.translated_text,
      sourceOrigin: 'original_doc',
      translatedText: hit.translated_text,
      targetLang: hit.target_lang,
    });
  }
  return mapped;
}

export function buildShelfSearchCacheKey(params: ShelfSearchCacheKeyParams): string {
  // M4: preserve punctuation differences & document revision in cache key.
  return JSON.stringify([
    params.deviceUuid,
    params.query.trim().replace(/\s+/g, ' '),
    params.mode,
    params.tab,
    params.scopeKey,
    params.folderMembershipKey,
    params.terminologyVersion,
    params.vectorStoreVersion,
    params.translationCacheVersion ?? 0,
    params.allowCloud ? 1 : 0,
    params.allowCloudTranslationSearch === false ? 0 : 1,
    params.docsRevision ?? '',
    (params.domain ?? '').trim().toLowerCase(),
    params.memoriesVersion ?? 0,
  ]);
}

export type ShelfSemanticSearchResult = {
  groups: GroupedDocumentSearchResult[];
  scopeLabel: string;
  isEmptyFolder: boolean;
  localVectorUsed: boolean;
  cloudQueried: boolean;
  legacyScopeUnsupported: boolean;
  notice: string | null;
  cacheHit: boolean;
};

const shelfSearchCache = new Map<string, ShelfSemanticSearchResult>();

export function clearShelfSearchCache(): void {
  shelfSearchCache.clear();
}

const setCacheEntry = (key: string, value: ShelfSemanticSearchResult): void => {
  if (shelfSearchCache.has(key)) {
    shelfSearchCache.delete(key);
  }
  shelfSearchCache.set(key, value);
  while (shelfSearchCache.size > MAX_SHELF_CACHE_ENTRIES) {
    const oldestKey = shelfSearchCache.keys().next().value;
    if (oldestKey === undefined) break;
    shelfSearchCache.delete(oldestKey);
  }
};

export type ShelfSearchDependencies = {
  retrieveLocalRag?: (text: string, options?: RetrieveLocalRagOptions) => RagInlineHit[];
  embedTexts?: typeof import('../offline/localEmbeddingRuntime').embedTexts;
  isLocalEmbeddingAvailable?: () => boolean;
  fetchCloudRag?: (
    payload: RagInlineRequest,
    options?: { signal?: AbortSignal },
  ) => Promise<RagInlineResponse>;
  getTerminologyVersion?: (deviceUuid?: string) => number;
  readVectorStoreSnapshot?: () => LocalVectorStoreSnapshot | null;
  expandTerms?: (
    query: string,
    opts?: { domain?: string; includeUnscoped?: boolean; deviceUuid?: string },
  ) => ConfirmedTermMatch[];
  searchLocalTranslations?: typeof searchLocalTranslationCache;
  searchCloudTranslations?: (params: {
    query: string;
    targetLang?: TargetLang;
    scopeDocIds?: string[];
    limit?: number;
    signal?: AbortSignal;
  }) => Promise<TranslationSearchResponse>;
  getTranslationCacheVersion?: (deviceUuid?: string) => number;
};

export type RunShelfSemanticSearchInput = {
  docs: DocumentItem[];
  filing: Filing;
  query: string;
  mode: SearchMode;
  tab: string;
  scopeMode: SearchScopeMode;
  folderId?: string;
  allowCloud: boolean;
  allowCloudTranslationSearch?: boolean;
  deviceUuid: string;
  memories?: ReaderAnnotation[];
  domain?: string;
  topK?: number;
  signal?: AbortSignal;
  deps?: ShelfSearchDependencies;
};

export async function runShelfSemanticSearch(
  input: RunShelfSemanticSearchInput,
): Promise<ShelfSemanticSearchResult> {
  const {
    docs,
    filing,
    query,
    mode,
    tab,
    scopeMode,
    folderId,
    allowCloud,
    allowCloudTranslationSearch = true,
    deviceUuid,
    memories = [],
    domain,
    topK = 8,
    signal,
    deps,
  } = input;

  const trimmedQuery = query.trim();
  const scope = resolveFolderScope(docs, filing, scopeMode, folderId);

  if (!trimmedQuery || tab === '联想记录' || scope.isEmptyFolder) {
    return {
      groups: [],
      scopeLabel: scope.scopeLabel,
      isEmptyFolder: scope.isEmptyFolder,
      localVectorUsed: false,
      cloudQueried: false,
      legacyScopeUnsupported: false,
      notice: scope.isEmptyFolder ? `「${scope.scopeLabel}」暂无资料。` : null,
      cacheHit: false,
    };
  }

  const getTermVersion = deps?.getTerminologyVersion ?? getTerminologyVersion;
  const getTransVersion = deps?.getTranslationCacheVersion ?? getTranslationCacheVersion;
  const readSnapshot = deps?.readVectorStoreSnapshot ?? readLocalVectorStore;
  const terminologyVersion = getTermVersion(deviceUuid);
  const translationCacheVersion = getTransVersion(deviceUuid);
  const vectorStoreVersion = readSnapshot()?.version ?? 'none';
  const scopeKey = scopeMode === 'all' ? 'all' : `folder:${folderId?.trim() || 'inbox'}`;
  const effectiveAllowCloud = mode === 'combined' && allowCloud;

  const docsRevision = scope.scopedDocs
    .map((doc) => `${doc.id}:${doc.updated_at ?? doc.created_at ?? ''}`)
    .sort()
    .join('|');

  const cacheKey = buildShelfSearchCacheKey({
    deviceUuid,
    query: trimmedQuery,
    mode,
    tab,
    scopeKey,
    folderMembershipKey: scope.folderMembershipKey,
    terminologyVersion,
    vectorStoreVersion,
    translationCacheVersion,
    allowCloud: effectiveAllowCloud,
    allowCloudTranslationSearch,
    domain,
    memoriesVersion: getReadingMemoriesVersion(),
    docsRevision,
  });

  const cached = shelfSearchCache.get(cacheKey);
  if (cached) {
    return { ...cached, cacheHit: true };
  }

  const allDocsById = new Map(docs.map((doc) => [doc.id, doc]));
  const scopedDocsById = new Map(scope.scopedDocs.map((doc) => [doc.id, doc]));
  const allowedDocIds = scope.scopeDocIds !== undefined ? new Set(scope.scopeDocIds) : null;
  const canSearchTranslations = tab === '全部' || tab === '资料';

  const literalHits = collectLiteralHits(scope.scopedDocs, trimmedQuery, tab);
  const localTranslationHits = canSearchTranslations
    ? collectLocalTranslationHits(scope.scopedDocs, trimmedQuery, {
        deviceUuid,
        searchLocalTranslations: deps?.searchLocalTranslations,
      })
    : [];

  if (mode === 'literal_only') {
    const result: ShelfSemanticSearchResult = {
      groups: fuseAndGroupSearchHits([literalHits, localTranslationHits], scopedDocsById),
      scopeLabel: scope.scopeLabel,
      isEmptyFolder: false,
      localVectorUsed: false,
      cloudQueried: false,
      legacyScopeUnsupported: false,
      notice: null,
      cacheHit: false,
    };
    setCacheEntry(cacheKey, result);
    return result;
  }

  const confirmedTermHits = collectConfirmedTermHits(scope.scopedDocs, trimmedQuery, {
    allDocsById,
    domain,
    deviceUuid,
    tab,
    expandTerms: deps?.expandTerms,
  });

  const relationHits =
    tab === '全部' || tab === '资料'
      ? collectRelationHits(scope.scopedDocs, memories, trimmedQuery)
      : [];

  let localVectorHits: UnifiedSearchHit[] = [];
  const canRunLocalRag = tab === '全部' || tab === '资料';
  if (canRunLocalRag) {
    try {
      const localAvailable = deps?.isLocalEmbeddingAvailable
        ? deps.isLocalEmbeddingAvailable()
        : readLocalEmbeddingModelState().runtimeMode === 'hybrid_available';
      let queryEmbedding: number[] | undefined;
      if (localAvailable) {
        const embed = deps?.embedTexts ?? (await import('../offline/localEmbeddingRuntime')).embedTexts;
        [queryEmbedding] = await embed([trimmedQuery.slice(0, 500)], { allowRemoteDownload: allowCloud });
      }
      const retrieveLocal = deps?.retrieveLocalRag ?? retrieveLocalRagHits;
      const ragHits = retrieveLocal(trimmedQuery, {
        topK,
        scopeDocIds: scope.scopeDocIds,
        maxPerDoc: 2,
        queryEmbedding,
      });
      localVectorHits = mapRagHitsToUnifiedHits(
        ragHits.filter(hit => hit.rag_hit_source === 'on_device_vector'),
        scopedDocsById,
        'local_vector',
        allowedDocIds,
      );
    } catch {
      // Keep lexical & confirmed-term results when local vector retrieval is unavailable.
      localVectorHits = [];
    }
  }

  let cloudHits: UnifiedSearchHit[] = [];
  let cloudTranslationHits: UnifiedSearchHit[] = [];
  let cloudDegraded = false;
  let cloudQueried = false;
  let legacyScopeUnsupported = false;
  let notice: string | null = null;

  const appendNotice = (msg: string) => {
    notice = notice ? `${notice} ${msg}` : msg;
  };

  if (effectiveAllowCloud && canRunLocalRag && !signal?.aborted) {
    if (scope.scopeDocIds && scope.scopeDocIds.length > MAX_CLOUD_SCOPE_DOC_IDS) {
      notice = `当前文件夹资料超过 ${MAX_CLOUD_SCOPE_DOC_IDS} 篇，暂仅展示本机检索结果，建议缩小文件夹范围后再试。`;
    } else {
      const fetchCloud = deps?.fetchCloudRag ?? fetchInlineRag;
      const fetchCloudTrans = deps?.searchCloudTranslations ?? searchCloudTranslations;
      const canQueryCloudTrans = trimmedQuery.length <= MAX_TRANSLATION_SEARCH_QUERY_LENGTH;
      const [ragSettled, transSettled] = await Promise.allSettled([
        fetchCloud(
          {
            current_text: trimmedQuery.slice(0, 4000),
            top_k: Math.min(5, Math.max(1, topK)),
            scope_doc_ids: scope.scopeDocIds ?? null,
          },
          { signal },
        ),
        canQueryCloudTrans && allowCloudTranslationSearch
          ? fetchCloudTrans({
              query: trimmedQuery,
              scopeDocIds: scope.scopeDocIds,
              limit: Math.min(20, Math.max(5, topK * 2)),
              signal,
            })
          : Promise.resolve(null),
      ]);

      cloudDegraded = ragSettled.status === 'rejected' ||
        (allowCloudTranslationSearch && canQueryCloudTrans && transSettled.status === 'rejected');
      if (ragSettled.status === 'fulfilled') {
        const compat = evaluateCloudScopeCompatibility(ragSettled.value, scope.scopeDocIds);
        legacyScopeUnsupported = compat.legacyScopeUnsupported;
        notice = compat.notice;
        if (!compat.legacyScopeUnsupported) {
          cloudQueried = true;
          cloudHits = mapRagHitsToUnifiedHits(
            compat.acceptedHits,
            scopedDocsById,
            'cloud',
            allowedDocIds,
          );
        }
      } else if (!signal?.aborted) {
        notice = '云端语义检索暂不可用，当前仅展示本机结果。';
      }

      if (allowCloudTranslationSearch && !canQueryCloudTrans) {
        appendNotice(
          `译文字面检索仅支持 ${MAX_TRANSLATION_SEARCH_QUERY_LENGTH} 字以内的查询，当前仅展示语义与本机结果。`,
        );
      } else if (!legacyScopeUnsupported && allowCloudTranslationSearch && transSettled.status === 'fulfilled' && transSettled.value) {
        cloudQueried = true;
        cloudTranslationHits = mapCloudTranslationHitsToUnifiedHits(
          transSettled.value.hits || [],
          scopedDocsById,
          allowedDocIds,
        );
      } else if (allowCloudTranslationSearch && transSettled.status === 'rejected' && !signal?.aborted && ragSettled.status === 'fulfilled') {
        appendNotice('云端译文字面检索暂不可用，当前仅展示其他渠道结果。');
      }
    }
  }

  const groups = fuseAndGroupSearchHits(
    [
      literalHits,
      localTranslationHits,
      legacyScopeUnsupported ? [] : cloudTranslationHits,
      confirmedTermHits,
      relationHits,
      localVectorHits,
      cloudHits,
    ],
    scopedDocsById,
  );

  const result: ShelfSemanticSearchResult = {
    groups,
    scopeLabel: scope.scopeLabel,
    isEmptyFolder: false,
    localVectorUsed: localVectorHits.length > 0,
    cloudQueried,
    legacyScopeUnsupported,
    notice,
    cacheHit: false,
  };

  if (!signal?.aborted && !cloudDegraded) {
    setCacheEntry(cacheKey, result);
  }
  return result;
}
