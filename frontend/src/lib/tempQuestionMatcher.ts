import type { LocalPdfSession } from './localPdfSession';
import { extractLocalRagTerms, normalizeLocalRagText } from '../offline/localRagTokenizer';
import { expandQueryWithConfirmedTerms } from '../offline/terminologyStore';
import {
  listReadingMemories,
  type ReaderAnnotationKind,
  type SourceProvenance,
} from '../offline/readerAnnotations';

export const MAX_TEMP_QUESTION_SCAN_PAGES = 20;
const MAX_SEGMENT_CHARS = 320;
const DEFAULT_MAX_HITS_PER_QUESTION = 2;

export type SavedQuestionItem = {
  id: string;
  question: string;
  isUnanswered: boolean;
  createdAt: string;
  sourceDocId?: string;
};

export type TempCorpusChunk = {
  pageNumber: number;
  chunkIndex: number;
  text: string;
  normalizedText: string;
  terms: string[];
};

export type TempPdfCorpus = {
  totalPages: number;
  scannedTextPages: number[];
  skippedScanOnlyPages: number[];
  truncatedByPageLimit: boolean;
  chunks: TempCorpusChunk[];
};

export type TempQuestionEvidence = {
  pageNumber: number;
  snippet: string;
  score: number;
  matchedTerms: string[];
  matchedViaConfirmedTerm?: string;
};

export type TempQuestionMatchResult = {
  question: SavedQuestionItem;
  hits: TempQuestionEvidence[];
};

export function listSavedQuestionsForMatching(
  visibleDocIds: ReadonlySet<string>,
): SavedQuestionItem[] {
  const memories = listReadingMemories(new Set(visibleDocIds));
  const byKey = new Map<string, SavedQuestionItem>();

  for (const item of memories) {
    const trimmed = typeof item.question === 'string' ? item.question.trim() : '';
    if (!trimmed) continue;
    const key = normalizeLocalRagText(trimmed) || trimmed.toLowerCase();
    const candidate: SavedQuestionItem = {
      id: item.id,
      question: trimmed,
      isUnanswered: item.note === '待补原文',
      createdAt: item.createdAt,
      ...(item.docId ? { sourceDocId: item.docId } : {}),
    };
    const existing = byKey.get(key);
    if (!existing) {
      byKey.set(key, candidate);
      continue;
    }
    const shouldReplace =
      (!existing.isUnanswered && candidate.isUnanswered) ||
      (existing.isUnanswered === candidate.isUnanswered &&
        candidate.createdAt.localeCompare(existing.createdAt) > 0);
    if (shouldReplace) {
      byKey.set(key, candidate);
    }
  }

  return [...byKey.values()].sort((a, b) => {
    if (a.isUnanswered !== b.isUnanswered) return a.isUnanswered ? -1 : 1;
    return b.createdAt.localeCompare(a.createdAt);
  });
}

export function splitPageTextIntoSegments(text: string): string[] {
  const normalizedInput = text.replace(/\r\n/g, '\n').trim();
  if (!normalizedInput) return [];

  const rawBlocks = normalizedInput
    .split(/\n{2,}|\n/)
    .map((b) => b.trim())
    .filter(Boolean);

  const segments: string[] = [];
  for (const block of rawBlocks) {
    if (block.length <= MAX_SEGMENT_CHARS) {
      segments.push(block);
      continue;
    }
    const sentences = block
      .split(/(?<=[。！？；.!?])\s*/)
      .map((s) => s.trim())
      .filter(Boolean);
    let current = '';
    for (const sentence of sentences) {
      if (!current) {
        if (sentence.length > MAX_SEGMENT_CHARS) {
          for (let i = 0; i < sentence.length; i += MAX_SEGMENT_CHARS) {
            segments.push(sentence.slice(i, i + MAX_SEGMENT_CHARS));
          }
          current = '';
        } else {
          current = sentence;
        }
        continue;
      }
      if (current.length + 1 + sentence.length <= MAX_SEGMENT_CHARS) {
        current = `${current} ${sentence}`;
      } else {
        segments.push(current);
        if (sentence.length > MAX_SEGMENT_CHARS) {
          for (let i = 0; i < sentence.length; i += MAX_SEGMENT_CHARS) {
            segments.push(sentence.slice(i, i + MAX_SEGMENT_CHARS));
          }
          current = '';
        } else {
          current = sentence;
        }
      }
    }
    if (current) segments.push(current);
  }
  return segments;
}

export async function extractTempPdfPageCorpus(
  session: Pick<LocalPdfSession, 'getPageTextInfo'>,
  totalPages: number,
  options?: {
    maxPages?: number;
    signal?: AbortSignal;
    onProgress?: (done: number, target: number) => void;
  },
): Promise<TempPdfCorpus> {
  const safeTotal = Number.isFinite(totalPages) && totalPages > 0 ? Math.floor(totalPages) : 0;
  const maxPages = Math.max(1, Math.floor(options?.maxPages ?? MAX_TEMP_QUESTION_SCAN_PAGES));
  const scanTarget = Math.min(safeTotal, maxPages);
  const scannedTextPages: number[] = [];
  const skippedScanOnlyPages: number[] = [];
  const chunks: TempCorpusChunk[] = [];

  for (let pageNumber = 1; pageNumber <= scanTarget; pageNumber += 1) {
    if (options?.signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }
    const info = await session.getPageTextInfo(pageNumber);
    options?.onProgress?.(pageNumber, scanTarget);
    const cleaned = typeof info?.text === 'string' ? info.text.trim() : '';
    if (!info?.hasTextLayer || !cleaned) {
      skippedScanOnlyPages.push(pageNumber);
      continue;
    }
    scannedTextPages.push(pageNumber);
    const segments = splitPageTextIntoSegments(cleaned);
    segments.forEach((seg, chunkIndex) => {
      const normalizedText = normalizeLocalRagText(seg);
      if (!normalizedText) return;
      chunks.push({
        pageNumber,
        chunkIndex,
        text: seg,
        normalizedText,
        terms: extractLocalRagTerms(seg),
      });
    });
  }

  return {
    totalPages: safeTotal,
    scannedTextPages,
    skippedScanOnlyPages,
    truncatedByPageLimit: safeTotal > scanTarget,
    chunks,
  };
}

const STOP_TERMS = new Set([
  '什么', '怎么', '如何', '为什么', '哪些', '哪个', '是否', '可以', '避免', '需要', '进行', '以及',
  'the', 'and', 'for', 'with', 'how', 'why', 'what', 'when', 'where', 'does', 'are', 'is',
]);

export function matchQuestionsAgainstTempCorpus(
  questions: SavedQuestionItem[],
  corpus: TempPdfCorpus,
  options?: {
    deviceUuid?: string;
    maxHitsPerQuestion?: number;
  },
): TempQuestionMatchResult[] {
  const maxHits = Math.max(1, Math.floor(options?.maxHitsPerQuestion ?? DEFAULT_MAX_HITS_PER_QUESTION));

  return questions.map((question) => {
    const normalizedQuestion = normalizeLocalRagText(question.question);
    const queryTerms = extractLocalRagTerms(question.question).filter(
      (term) => term.length >= 2 && !STOP_TERMS.has(term),
    );
    const confirmedMatches = expandQueryWithConfirmedTerms(question.question, {
      deviceUuid: options?.deviceUuid,
    });
    const expandedTargets = confirmedMatches.map((m) => ({
      label: `${m.matchedTerm} ↔ ${m.expandedTerm}`,
      normalizedTarget: normalizeLocalRagText(m.expandedTerm),
      terms: extractLocalRagTerms(m.expandedTerm).filter((t) => t.length >= 2 && !STOP_TERMS.has(t)),
    }));

    const scored: TempQuestionEvidence[] = [];
    const seen = new Set<string>();

    for (const chunk of corpus.chunks) {
      const chunkTermSet = new Set(chunk.terms);
      let score = 0;
      const matchedTerms: string[] = [];
      let matchedViaConfirmedTerm: string | undefined;

      const exactPhrase =
        normalizedQuestion.length >= 4 && chunk.normalizedText.includes(normalizedQuestion);
      if (exactPhrase) {
        score += 6;
      }

      for (const term of queryTerms) {
        if (chunkTermSet.has(term) || chunk.normalizedText.includes(term)) {
          matchedTerms.push(term);
          score += term.length >= 4 ? 2.2 : 1.4;
        }
      }

      for (const exp of expandedTargets) {
        if (exp.normalizedTarget && chunk.normalizedText.includes(exp.normalizedTarget)) {
          score += 5;
          matchedViaConfirmedTerm = exp.label;
          if (!matchedTerms.includes(exp.normalizedTarget)) {
            matchedTerms.push(exp.normalizedTarget);
          }
        } else {
          let expOverlap = 0;
          for (const t of exp.terms) {
            if (chunkTermSet.has(t) || chunk.normalizedText.includes(t)) {
              expOverlap += 1;
            }
          }
          if (exp.terms.length > 0 && expOverlap >= Math.min(2, exp.terms.length)) {
            score += 3 + expOverlap * 0.8;
            matchedViaConfirmedTerm = exp.label;
          }
        }
      }

      const strongSingleLatinMatch =
        matchedTerms.length === 1 &&
        /^[a-z0-9]{3,}$/.test(matchedTerms[0]) &&
        chunk.normalizedText.includes(matchedTerms[0]);
      const qualifies =
        exactPhrase ||
        Boolean(matchedViaConfirmedTerm) ||
        matchedTerms.length >= 2 ||
        strongSingleLatinMatch;

      if (!qualifies || score <= 0) continue;

      const dedupKey = `${chunk.pageNumber}:${chunk.text.slice(0, 80)}`;
      if (seen.has(dedupKey)) continue;
      seen.add(dedupKey);

      scored.push({
        pageNumber: chunk.pageNumber,
        snippet: chunk.text,
        score: Math.round(score * 100) / 100,
        matchedTerms: [...new Set(matchedTerms)].slice(0, 6),
        ...(matchedViaConfirmedTerm ? { matchedViaConfirmedTerm } : {}),
      });
    }

    scored.sort((a, b) => b.score - a.score || a.pageNumber - b.pageNumber);
    return {
      question,
      hits: scored.slice(0, maxHits),
    };
  });
}

export function buildQuestionAnswerExcerptInput(params: {
  question: string;
  evidenceText: string;
  fileName: string;
  contentHash?: string;
  pageNumber: number;
}): {
  docId: string;
  paragraphIndex: number;
  kind: ReaderAnnotationKind;
  sourceUnarchived: true;
  sourceProvenance: SourceProvenance;
  question: string;
  selectedText: string;
  note: string;
} {
  const pageIndex = Math.max(0, Math.floor(params.pageNumber) - 1);
  const evidence = params.evidenceText.trim();
  return {
    docId: '',
    paragraphIndex: pageIndex,
    kind: 'qa_excerpt',
    sourceUnarchived: true,
    sourceProvenance: {
      fileName: params.fileName,
      pageIndex,
      section: `新材料答旧问题 · 第 ${Math.max(1, Math.floor(params.pageNumber))} 页`,
      ...(params.contentHash ? { contentHash: params.contentHash } : {}),
    },
    question: params.question.trim(),
    selectedText: evidence,
    note: evidence,
  };
}
