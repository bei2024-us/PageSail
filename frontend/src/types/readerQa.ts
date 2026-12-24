import type { RagHitSourceValue, RagInlineHit } from './rag';

export type ReaderQaAnswerLength = 'brief' | 'standard' | 'detailed';
export type ReaderQaEvidenceDensity = 'light' | 'standard' | 'dense';
export type ReaderQaActionMode = 'freeform' | 'explain' | 'example' | 'challenge';

export type ReaderQaPreferences = {
  answerLength: ReaderQaAnswerLength;
  evidenceDensity: ReaderQaEvidenceDensity;
};

export type ReaderQaRagHit = {
  doc_id: string;
  content: string;
  score: number;
  rag_hit_source?: RagHitSourceValue | null;
  chunk_id?: string | null;
  section_title?: string | null;
  content_type?: string | null;
};

export type ReaderQaRequest = {
  question: string;
  current_doc_id: string;
  current_paragraph_id: string;
  current_paragraph_text: string;
  neighbor_paragraphs: string[];
  rag_hits: ReaderQaRagHit[];
  answer_length?: ReaderQaAnswerLength;
  evidence_density?: ReaderQaEvidenceDensity;
  action_mode?: ReaderQaActionMode;
};

export type ReaderQaSource = {
  source_type: 'current_doc' | 'rag_doc';
  doc_id: string;
  title: string;
  snippet: string;
  rag_hit_source?: RagHitSourceValue | null;
};

export type ReaderQaResponse = {
  answer: string;
  sources: ReaderQaSource[];
  used_rag: boolean;
  degraded_note?: string | null;
  byok_used?: boolean;
  llm_protocol?: string | null;
  free_quota_remaining?: number | null;
};

export type ReaderQaRagContext = {
  documentId: string | null;
  documentTitle: string | null;
  paragraphId: string | null;
  paragraphPreview: string;
  hitSource: RagHitSourceValue | null;
  hits: RagInlineHit[];
};

export type ReaderQaHistoryItem = {
  id: string;
  question: string;
  answer: string;
  sources: ReaderQaSource[];
  usedRag: boolean;
  degradedNote?: string | null;
  createdAt: number;
  ragContext?: ReaderQaRagContext;
};
