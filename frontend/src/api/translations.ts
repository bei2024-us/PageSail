import { apiFetch } from './client';
import {
  buildByokHeadersForExplicitEphemeralRequest,
  buildByokHeadersForSession,
  loadByokConfig,
} from '../lib/byokPreferences';

export type TargetLang = 'zh-CN' | 'en' | 'ja';

export const TARGET_LANG_OPTIONS: Array<{ value: TargetLang; label: string; shortLabel: string }> = [
  { value: 'zh-CN', label: '简体中文', shortLabel: '中文' },
  { value: 'en', label: 'English', shortLabel: 'EN' },
  { value: 'ja', label: '日本語', shortLabel: '日本語' },
];

export const TARGET_LANG_LABELS: Record<TargetLang, string> = {
  'zh-CN': '简体中文',
  en: 'English',
  ja: '日本語',
};

export type TranslationAnchorInput = {
  anchor_id: string;
  text: string;
};

export type TranslationItem = {
  anchor_id: string;
  target_lang: TargetLang;
  model_version: string;
  translated_text: string;
  updated_at?: string | null;
  cached?: boolean;
  skipped?: boolean;
};

export type DocumentTranslationsResponse = {
  doc_id: string;
  target_lang: TargetLang;
  items: TranslationItem[];
};

export type TranslationBatchRequest = {
  target_lang: TargetLang;
  anchors: TranslationAnchorInput[];
  force_regenerate?: boolean;
};

export type TranslationBatchResponse = {
  doc_id: string;
  target_lang: TargetLang;
  model_version: string;
  items: TranslationItem[];
  translated_count: number;
  cached_count: number;
  skipped_count: number;
};

export type TranslationSearchHit = {
  doc_id: string;
  anchor_id: string;
  target_lang: TargetLang;
  model_version: string;
  translated_text: string;
  matched_excerpt: string;
  updated_at?: string | null;
};

export type TranslationSearchResponse = {
  query: string;
  hits: TranslationSearchHit[];
};

export type EphemeralTranslationRequest = {
  text: string;
  target_lang: TargetLang;
  context_snippet?: string | null;
};

export type EphemeralTranslationResponse = {
  target_lang: TargetLang;
  model_version: string;
  translated_text: string;
};

export async function fetchDocumentTranslations(
  docId: string,
  targetLang: TargetLang,
  options?: { signal?: AbortSignal },
): Promise<DocumentTranslationsResponse> {
  const params = new URLSearchParams({ target_lang: targetLang });
  return apiFetch<DocumentTranslationsResponse>(
    `/api/v1/documents/${encodeURIComponent(docId)}/translations?${params.toString()}`,
    {
      method: 'GET',
      signal: options?.signal,
      timeoutMs: 15_000,
    },
  );
}

export async function translateDocumentBatch(
  docId: string,
  payload: TranslationBatchRequest,
  options?: { signal?: AbortSignal },
): Promise<TranslationBatchResponse> {
  const byokHeaders = buildByokHeadersForSession(loadByokConfig(), 'library');
  return apiFetch<TranslationBatchResponse>(
    `/api/v1/documents/${encodeURIComponent(docId)}/translations/batch`,
    {
      method: 'POST',
      headers: byokHeaders,
      body: JSON.stringify(payload),
      signal: options?.signal,
      timeoutMs: 60_000,
    },
  );
}

export async function deleteDocumentTranslations(
  docId: string,
  targetLang?: TargetLang,
): Promise<{ doc_id: string; deleted: boolean }> {
  const params = new URLSearchParams();
  if (targetLang) params.set('target_lang', targetLang);
  const query = params.toString();
  return apiFetch<{ doc_id: string; deleted: boolean }>(
    `/api/v1/documents/${encodeURIComponent(docId)}/translations${query ? `?${query}` : ''}`,
    {
      method: 'DELETE',
      timeoutMs: 15_000,
    },
  );
}

export const MAX_TRANSLATION_SEARCH_QUERY_LENGTH = 500;
export const MAX_TRANSLATION_SCOPE_DOC_IDS = 500;

export async function searchCloudTranslations(params: {
  query: string;
  targetLang?: TargetLang;
  scopeDocIds?: string[];
  limit?: number;
  signal?: AbortSignal;
}): Promise<TranslationSearchResponse> {
  const trimmed = params.query.trim();
  if (!trimmed) {
    return { query: '', hits: [] };
  }
  const search = new URLSearchParams({ q: trimmed });
  if (params.targetLang) {
    search.set('target_lang', params.targetLang);
  }
  if (params.scopeDocIds !== undefined) {
    // Preserve empty string "" for an empty folder so backend never falls back to full library.
    search.set('scope_doc_ids', params.scopeDocIds.join(','));
  }
  if (typeof params.limit === 'number') {
    search.set('limit', String(Math.max(1, Math.min(50, Math.round(params.limit)))));
  }
  return apiFetch<TranslationSearchResponse>(`/api/v1/translations/search?${search.toString()}`, {
    method: 'GET',
    signal: params.signal,
    timeoutMs: 12_000,
  });
}

export async function translateEphemeralSelection(
  payload: EphemeralTranslationRequest,
  options: { userConfirmedDisclosure: boolean; signal?: AbortSignal },
): Promise<EphemeralTranslationResponse> {
  if (!options.userConfirmedDisclosure) {
    throw new Error('需要用户确认外发范围后才能执行临时选区翻译。');
  }
  const byokHeaders = buildByokHeadersForExplicitEphemeralRequest(loadByokConfig(), {
    userConfirmedDisclosure: true,
  });
  return apiFetch<EphemeralTranslationResponse>('/api/v1/translations/ephemeral', {
    method: 'POST',
    headers: byokHeaders,
    body: JSON.stringify(payload),
    signal: options.signal,
    timeoutMs: 45_000,
  });
}
