import { apiFetch } from './client';

export type DocumentSourceUrlResponse = {
  doc_id: string;
  signed_url: string;
  expires_in_sec: number;
  mime_type?: string | null;
  file_name?: string | null;
};

export type DocumentDuplicateMatch = {
  doc_id: string;
  title: string;
  file_name?: string | null;
  match_kind: 'exact_hash' | 'same_name_different_content';
  created_at?: string | null;
  updated_at?: string | null;
};

export type DocumentDuplicateCheckResponse = {
  exact_matches: DocumentDuplicateMatch[];
  name_matches: DocumentDuplicateMatch[];
};

export const fetchDocumentSourceUrl = async (
  docId: string,
): Promise<DocumentSourceUrlResponse> =>
  apiFetch<DocumentSourceUrlResponse>(`/api/v1/documents/${encodeURIComponent(docId)}/source-url`, {
    method: 'GET',
  });

export const checkDocumentDuplicate = async (input: {
  sourceSha256?: string | null;
  fileName?: string | null;
}): Promise<DocumentDuplicateCheckResponse> =>
  apiFetch<DocumentDuplicateCheckResponse>('/api/v1/documents/check-duplicate', {
    method: 'POST',
    body: JSON.stringify({
      source_sha256: input.sourceSha256 ?? null,
      file_name: input.fileName ?? null,
    }),
  });
