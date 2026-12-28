export type EvidenceSourceKind = 'document' | 'memory' | 'translation' | 'handwritten_card';

export interface EvidenceRef {
  doc_id: string;
  doc_title: string;
  paragraph_id: string | null;
  paragraph_index: number | null;
  snippet: string;
  source_kind: EvidenceSourceKind;
  confidence: number;
}

const VALID_SOURCE_KINDS = new Set<EvidenceSourceKind>([
  'document',
  'memory',
  'translation',
  'handwritten_card',
]);

export function normalizeEvidenceRef(raw: unknown): EvidenceRef | null {
  if (!raw || typeof raw !== 'object') return null;
  const item = raw as Record<string, unknown>;
  const docId = typeof item.doc_id === 'string' ? item.doc_id.trim() : '';
  if (!docId) return null;

  const paragraphId =
    typeof item.paragraph_id === 'string' && item.paragraph_id.trim()
      ? item.paragraph_id.trim()
      : null;

  const paragraphIndex =
    typeof item.paragraph_index === 'number' &&
    Number.isInteger(item.paragraph_index) &&
    item.paragraph_index >= 0
      ? item.paragraph_index
      : null;

  const rawKind = typeof item.source_kind === 'string' ? item.source_kind : 'document';
  const sourceKind: EvidenceSourceKind = VALID_SOURCE_KINDS.has(rawKind as EvidenceSourceKind)
    ? (rawKind as EvidenceSourceKind)
    : 'document';

  const rawConfidence = typeof item.confidence === 'number' && Number.isFinite(item.confidence)
    ? item.confidence
    : 1;
  const confidence = Math.max(0, Math.min(1, rawConfidence));

  return {
    doc_id: docId,
    doc_title: typeof item.doc_title === 'string' ? item.doc_title.trim().slice(0, 240) : '',
    paragraph_id: paragraphId,
    paragraph_index: paragraphIndex,
    snippet: typeof item.snippet === 'string' ? item.snippet.replace(/\s+/g, ' ').trim().slice(0, 320) : '',
    source_kind: sourceKind,
    confidence,
  };
}

export function evidenceRefToReaderTarget(ref: EvidenceRef): {
  docId: string;
  paragraphId: string | null;
  paragraphIndex: number | null;
  snippet: string;
} {
  return {
    docId: ref.doc_id,
    paragraphId: ref.paragraph_id,
    paragraphIndex: ref.paragraph_index,
    snippet: ref.snippet,
  };
}
