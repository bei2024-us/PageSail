import { apiFetch } from './client';
import { buildByokHeadersForSession, loadByokConfig } from '../lib/byokPreferences';

export type DocumentPurpose = 'study' | 'record';

export type StudySkeletonItem = {
  heading: string;
  summary: string;
  anchor_id?: string | null;
  page_index?: number | null;
};

export type StudyDifficultyItem = {
  title: string;
  reason: string;
  anchor_id?: string | null;
  page_index?: number | null;
  level: 'core' | 'hard' | 'formula';
};

export type PrerequisiteConceptItem = {
  concept: string;
  brief: string;
};

export type L2BriefSegment = {
  anchor_id: string;
  heading_path: string;
  brief_text: string;
  page_index?: number | null;
};

export type ParagraphFoldItem = {
  anchor_id: string;
  heading_path: string;
  takeaway: string;
  brief_text: string;
  brief_indices: number[];
  sentence_count: number;
  source_mode: 'ai' | 'rule';
  foldable: boolean;
  page_index?: number | null;
};

export type ParagraphFoldsCoverage = {
  ai_count: number;
  rule_count: number;
  foldable_count: number;
  total_blocks: number;
};

export type StudyGuideItem = {
  id: string;
  device_uuid: string;
  doc_id: string;
  guide_version: string;
  model_name?: string | null;
  skeleton: StudySkeletonItem[];
  difficulty_items: StudyDifficultyItem[];
  prerequisite_concepts: PrerequisiteConceptItem[];
  status: string;
  l2_brief: L2BriefSegment[];
  paragraph_folds?: ParagraphFoldItem[];
  content_hash?: string;
  folds_model_name?: string | null;
  folds_stale?: boolean;
  folds_coverage?: ParagraphFoldsCoverage | null;
  folds_updated_at?: string | null;
  created_at?: string | null;
  updated_at?: string | null;
};

export const fetchStudyGuide = async (docId: string, options?: { signal?: AbortSignal }): Promise<StudyGuideItem> =>
  apiFetch<StudyGuideItem>(`/api/v1/documents/${encodeURIComponent(docId)}/study-guide`, {
    method: 'GET',
    signal: options?.signal,
  });

export const generateStudyGuide = async (
  docId: string,
  options: {
    useAi?: boolean;
    forceRegenerate?: boolean;
    guideVersion?: string;
    includeParagraphFolds?: boolean;
  } = {},
): Promise<StudyGuideItem> => {
  const headers: Record<string, string> = {};
  if (options.useAi) {
    Object.assign(headers, buildByokHeadersForSession(loadByokConfig(), 'library'));
  }
  return apiFetch<StudyGuideItem>(`/api/v1/documents/${encodeURIComponent(docId)}/study-guide`, {
    method: 'POST',
    headers,
    timeoutMs: options.useAi ? (options.includeParagraphFolds ? 300_000 : 90_000) : 30_000,
    body: JSON.stringify({
      guide_version: options.guideVersion || 'v1',
      force_regenerate: Boolean(options.forceRegenerate),
      use_ai: Boolean(options.useAi),
      include_paragraph_folds: Boolean(options.includeParagraphFolds),
    }),
  });
};

export const generateParagraphFolds = async (
  docId: string,
  options: { forceRegenerate?: boolean; guideVersion?: string } = {},
): Promise<StudyGuideItem> => {
  const headers: Record<string, string> = {
    ...buildByokHeadersForSession(loadByokConfig(), 'library'),
  };
  return apiFetch<StudyGuideItem>(
    `/api/v1/documents/${encodeURIComponent(docId)}/study-guide/folds`,
    {
      method: 'POST',
      headers,
      timeoutMs: 300_000,
      body: JSON.stringify({
        guide_version: options.guideVersion || 'v1',
        force_regenerate: Boolean(options.forceRegenerate),
      }),
    },
  );
};

export const updateDocumentPurpose = async (
  docId: string,
  purpose: DocumentPurpose,
): Promise<{ doc_id: string; document_purpose: DocumentPurpose }> =>
  apiFetch<{ doc_id: string; document_purpose: DocumentPurpose }>(
    `/api/v1/documents/${encodeURIComponent(docId)}/purpose`,
    {
      method: 'PATCH',
      body: JSON.stringify({ document_purpose: purpose }),
    },
  );
