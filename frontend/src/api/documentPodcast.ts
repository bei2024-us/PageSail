import { requireMeasuredPodcast } from './podcastProtocol';
import { apiFetch } from './client';
import { withPersistentIdempotency } from './idempotency';
import type {
  DocumentPodcastGeneratePayload,
  DocumentPodcastItem,
  DocumentPodcastProgressPayload,
  DocumentPodcastProgressResponse,
} from '../types/documentPodcast';

export const fetchLatestDocumentPodcast = (docId: string, signal?: AbortSignal) =>
  apiFetch<DocumentPodcastItem>(`/api/v1/documents/${docId}/podcast/latest`, { signal });

export const generateDocumentPodcast = async (
  docId: string,
  payload: DocumentPodcastGeneratePayload = {},
) => {
  await requireMeasuredPodcast();
  return withPersistentIdempotency('podcast', `${docId}:${JSON.stringify(payload)}`, (key) =>
    apiFetch<DocumentPodcastItem>(`/api/v1/documents/${docId}/podcast/generate`, {
      method: 'POST',
      headers: { 'X-Idempotency-Key': key },
      body: JSON.stringify(payload),
    }));
};

export const updateDocumentPodcastProgress = (
  docId: string,
  podcastId: string,
  payload: DocumentPodcastProgressPayload,
  init?: RequestInit,
) =>
  apiFetch<DocumentPodcastProgressResponse>(
    `/api/v1/documents/${docId}/podcast/${podcastId}/progress`,
    {
      method: 'PUT',
      body: JSON.stringify(payload),
      ...init,
    },
  );
