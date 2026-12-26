import { apiFetch } from './client';
import { idempotencyKeyForTask, withPersistentIdempotency } from './idempotency';
import type {
  DocumentItem,
  DocumentParseTaskItem,
  ImportLinkDocumentPayload,
  ImportLinkDocumentResponse,
  UploadDocumentResponse,
} from '../types/document';

export type CreateDocumentPayload = {
  title: string;
  raw_content: string;
  document_purpose?: 'study' | 'record' | null;
};

export type CreateDocumentResponse = {
  doc_id: string;
};

export type DeleteDocumentResponse = {
  doc_id: string;
  deleted: boolean;
  deleted_vector_count: number;
};

export type FetchDocumentsOptions = {
  limit?: number;
  offset?: number;
};

const DOCUMENTS_PAGE_SIZE = 100;

export const createDocument = (payload: CreateDocumentPayload, queueTaskId?: string) => {
  const fingerprint = `${payload.title}\u0000${payload.raw_content}`;
  return withPersistentIdempotency('text', fingerprint, (key) =>
    apiFetch<CreateDocumentResponse>('/api/v1/documents/', {
      method: 'POST',
      headers: { 'X-Idempotency-Key': key },
      body: JSON.stringify(payload),
    }), queueTaskId ? idempotencyKeyForTask(queueTaskId, 'text', fingerprint) : undefined);
};

const fetchDocumentPage = (options?: FetchDocumentsOptions) => {
  const params = new URLSearchParams();
  if (typeof options?.limit === 'number') {
    params.set('limit', String(options.limit));
  }
  if (typeof options?.offset === 'number') {
    params.set('offset', String(options.offset));
  }
  const query = params.toString();
  return apiFetch<DocumentItem[]>(`/api/v1/documents/${query ? `?${query}` : ''}`);
};

export const fetchDocuments = async (options?: FetchDocumentsOptions) => {
  if (options) {
    return fetchDocumentPage(options);
  }

  const documents: DocumentItem[] = import.meta.env?.VITE_READER_LAB === 'true'
    ? (await import('../lib/labShares')).readLabShares() : [];
  let offset = 0;
  while (true) {
    const page = await fetchDocumentPage({ limit: DOCUMENTS_PAGE_SIZE, offset });
    documents.push(...page);
    if (page.length < DOCUMENTS_PAGE_SIZE) {
      break;
    }
    offset += page.length;
  }
  if (import.meta.env?.VITE_READER_LAB === 'true') {
    documents.push(...(await import('../lib/labShares')).mediaExamples());
  }
  return documents;
};

export const fetchDocumentDetail = (docId: string) =>
  apiFetch<DocumentItem>(`/api/v1/documents/${docId}`);

export const deleteDocument = (docId: string) =>
  apiFetch<DeleteDocumentResponse>(`/api/v1/documents/${docId}`, {
    method: 'DELETE',
  });

export type UpdateDocumentTitleResponse = {
  doc_id: string;
  title: string;
  vector_followup: 'title_synced' | 'revectorized' | 'skipped_unchanged' | 'skipped_link' | 'skipped_not_ready' | 'failed';
  vector_chunk_count?: number | null;
  vector_error_message?: string | null;
};

export const updateDocumentTitle = (docId: string, title: string) =>
  apiFetch<UpdateDocumentTitleResponse>(`/api/v1/documents/${docId}/title`, {
    method: 'PATCH',
    body: JSON.stringify({ title }),
  });

export const uploadDocument = async (
  file: File,
  queueTaskId?: string,
  documentPurpose?: 'study' | 'record' | null,
): Promise<UploadDocumentResponse> => {
  const formData = new FormData();
  formData.append('file', file);
  if (documentPurpose) {
    formData.append('document_purpose', documentPurpose);
  }
  const fingerprint = `${file.name}:${file.size}:${file.lastModified}`;
  return withPersistentIdempotency('file', fingerprint, (key) =>
    apiFetch<UploadDocumentResponse>('/api/v1/documents/upload', {
      method: 'POST',
      headers: { 'X-Idempotency-Key': key },
      body: formData,
      timeoutMs: 60_000,
    }), queueTaskId ? idempotencyKeyForTask(queueTaskId, 'file', fingerprint) : undefined);
};

export const fetchDocumentParseTask = (taskId: string) =>
  apiFetch<DocumentParseTaskItem>(`/api/v1/documents/tasks/${taskId}`);

export const importLinkDocument = (payload: ImportLinkDocumentPayload, queueTaskId?: string) =>
  withPersistentIdempotency('link', payload.url, (key) =>
    apiFetch<ImportLinkDocumentResponse>('/api/v1/documents/import-link', {
      method: 'POST',
      headers: { 'X-Idempotency-Key': key },
      body: JSON.stringify(payload),
      timeoutMs: 90_000,
    }), queueTaskId ? idempotencyKeyForTask(queueTaskId, 'link', payload.url) : undefined);

export const uploadVoiceNote = async (payload: {
  file: File;
  durationSec: number;
  note?: string;
  document_purpose?: 'study' | 'record';
}, queueTaskId?: string): Promise<CreateDocumentResponse> => {
  const formData = new FormData();
  formData.append('file', payload.file);
  if (payload.document_purpose) formData.append('document_purpose', payload.document_purpose);
  formData.append('duration_sec', String(payload.durationSec));
  formData.append('note', payload.note?.trim() ?? '');
  const fingerprint = `${payload.file.name}:${payload.file.size}:${payload.durationSec}:${payload.note || ''}`;
  return withPersistentIdempotency('voice', fingerprint, (key) =>
    apiFetch<CreateDocumentResponse>('/api/v1/documents/voice-notes/upload', {
      method: 'POST',
      headers: { 'X-Idempotency-Key': key },
      body: formData,
      timeoutMs: 60_000,
    }), queueTaskId ? idempotencyKeyForTask(queueTaskId, 'voice', fingerprint) : undefined);
};
