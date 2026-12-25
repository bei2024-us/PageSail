import { apiFetch } from './client';
import { buildByokHeadersForSession, loadByokConfig } from '../lib/byokPreferences';

export type HandwrittenCardSourceOrigin = 'user_note' | 'ai_verified_note';

export type HandwrittenCardItem = {
  id: string;
  device_uuid: string;
  doc_id: string;
  title: string;
  keywords: string[];
  summary: string;
  source_origin: HandwrittenCardSourceOrigin;
  confirmed: boolean;
  allow_rag_index: boolean;
  created_at?: string | null;
  updated_at?: string | null;
};

export type HandwrittenCardCreatePayload = {
  title: string;
  keywords: string[];
  summary: string;
  source_origin: HandwrittenCardSourceOrigin;
  confirmed: boolean;
  allow_rag_index: boolean;
};

export type HandwrittenCardUpdatePayload = Partial<HandwrittenCardCreatePayload>;

export type HandwrittenCardDraftResponse = {
  title: string;
  keywords: string[];
  summary: string;
  source_origin: 'ai_verified_note';
  confirmed: false;
  allow_rag_index: false;
  used_ai: boolean;
  model?: string | null;
};

export type RevectorizeOverrideResponse = {
  doc_id: string;
  rag_status: string;
  rag_error_code?: string | null;
  rag_error_message?: string | null;
  vector_chunk_count?: number | null;
  vector_collection_count?: number | null;
  indexability_level?: string | null;
  indexability_override?: boolean | null;
};

export const listHandwrittenCards = async (docId: string): Promise<HandwrittenCardItem[]> =>
  apiFetch<HandwrittenCardItem[]>(
    `/api/v1/documents/${encodeURIComponent(docId)}/handwritten-cards`,
    { method: 'GET' },
  );

export const createHandwrittenCard = async (
  docId: string,
  payload: HandwrittenCardCreatePayload,
): Promise<HandwrittenCardItem> =>
  apiFetch<HandwrittenCardItem>(
    `/api/v1/documents/${encodeURIComponent(docId)}/handwritten-cards`,
    {
      method: 'POST',
      body: JSON.stringify(payload),
    },
  );

export const updateHandwrittenCard = async (
  cardId: string,
  payload: HandwrittenCardUpdatePayload,
): Promise<HandwrittenCardItem> =>
  apiFetch<HandwrittenCardItem>(`/api/v1/handwritten-cards/${encodeURIComponent(cardId)}`, {
    method: 'PATCH',
    body: JSON.stringify(payload),
  });

export const deleteHandwrittenCard = async (
  cardId: string,
): Promise<{ card_id: string; deleted: boolean }> =>
  apiFetch<{ card_id: string; deleted: boolean }>(
    `/api/v1/handwritten-cards/${encodeURIComponent(cardId)}`,
    { method: 'DELETE' },
  );

export const draftHandwrittenCard = async (
  docId: string,
  input: { hint?: string; useAi?: boolean } = {},
): Promise<HandwrittenCardDraftResponse> => {
  const headers: Record<string, string> = {};
  if (input.useAi) {
    Object.assign(headers, buildByokHeadersForSession(loadByokConfig(), 'library'));
  }
  return apiFetch<HandwrittenCardDraftResponse>(
    `/api/v1/documents/${encodeURIComponent(docId)}/handwritten-cards/draft`,
    {
      method: 'POST',
      headers,
      timeoutMs: 60_000,
      body: JSON.stringify({
        hint: input.hint?.trim() || null,
        use_ai: Boolean(input.useAi),
      }),
    },
  );
};

export const revectorizeDocumentWithOverride = async (
  docId: string,
  input: { forceIndex: boolean; confirmLowConfidence: boolean },
): Promise<RevectorizeOverrideResponse> =>
  apiFetch<RevectorizeOverrideResponse>(
    `/api/v1/documents/${encodeURIComponent(docId)}/revectorize`,
    {
      method: 'POST',
      timeoutMs: 60_000,
      body: JSON.stringify({
        force_index: input.forceIndex,
        indexability_override: input.forceIndex,
        confirm_low_confidence: input.confirmLowConfidence,
      }),
    },
  );
