import { apiFetch } from './client';
import { withPersistentIdempotency } from './idempotency';
import { buildByokHeaders, loadByokConfig } from '../lib/byokPreferences';
import type {
  PodcastAutoTriggerPayload,
  PodcastAutoTriggerResponse,
  PodcastEpisodeDeleteResponse,
  PodcastEpisodeItem,
  PodcastEpisodeProgressPayload,
  PodcastEpisodeProgressResponse,
  PodcastGeneratePayload,
  PodcastPlanPayload,
  PodcastScope,
  PodcastScriptUpdatePayload,
  PodcastSynthesizePayload,
} from '../types/podcastStudio';

const optionalByokHeaders = (): Record<string, string> => buildByokHeaders(loadByokConfig());

export const planPodcastEpisode = (
  payload: PodcastPlanPayload,
  signal?: AbortSignal,
): Promise<PodcastEpisodeItem> =>
  apiFetch<PodcastEpisodeItem>('/api/v1/podcasts/episodes/plan', {
    method: 'POST',
    headers: optionalByokHeaders(),
    body: JSON.stringify(payload),
    signal,
    timeoutMs: 45_000,
  });

export const generatePodcastEpisode = (
  payload: PodcastGeneratePayload,
  signal?: AbortSignal,
): Promise<PodcastEpisodeItem> =>
  apiFetch<PodcastEpisodeItem>('/api/v1/podcasts/episodes/generate', {
    method: 'POST',
    headers: optionalByokHeaders(),
    body: JSON.stringify(payload),
    signal,
    timeoutMs: 45_000,
  });

export const autoTriggerPodcastMindSync = (
  payload: PodcastAutoTriggerPayload = {},
  signal?: AbortSignal,
): Promise<PodcastAutoTriggerResponse> =>
  apiFetch<PodcastAutoTriggerResponse>('/api/v1/podcasts/episodes/auto-trigger-if-needed', {
    method: 'POST',
    headers: optionalByokHeaders(),
    body: JSON.stringify(payload),
    signal,
    timeoutMs: 30_000,
  });

export const updatePodcastEpisodeProgress = (
  episodeId: string,
  payload: PodcastEpisodeProgressPayload,
  options?: { keepalive?: boolean; signal?: AbortSignal },
): Promise<PodcastEpisodeProgressResponse> =>
  apiFetch<PodcastEpisodeProgressResponse>(`/api/v1/podcasts/episodes/${episodeId}/progress`, {
    method: 'PUT',
    body: JSON.stringify(payload),
    keepalive: options?.keepalive,
    signal: options?.signal,
  });

export const listPodcastEpisodes = (
  params: { scope?: PodcastScope; docId?: string; limit?: number } = {},
  signal?: AbortSignal,
): Promise<PodcastEpisodeItem[]> => {
  const query = new URLSearchParams();
  if (params.scope) query.set('scope', params.scope);
  if (params.docId) query.set('doc_id', params.docId);
  if (params.limit) query.set('limit', String(params.limit));
  const qs = query.toString();
  return apiFetch<PodcastEpisodeItem[]>(`/api/v1/podcasts/episodes${qs ? `?${qs}` : ''}`, { signal });
};

export const getPodcastEpisode = (
  episodeId: string,
  signal?: AbortSignal,
): Promise<PodcastEpisodeItem> =>
  apiFetch<PodcastEpisodeItem>(`/api/v1/podcasts/episodes/${episodeId}`, { signal });

export const updatePodcastEpisodeScript = (
  episodeId: string,
  payload: PodcastScriptUpdatePayload,
  signal?: AbortSignal,
): Promise<PodcastEpisodeItem> =>
  apiFetch<PodcastEpisodeItem>(`/api/v1/podcasts/episodes/${episodeId}/script`, {
    method: 'PUT',
    body: JSON.stringify(payload),
    signal,
  });

export const synthesizePodcastEpisode = (
  episodeId: string,
  payload: PodcastSynthesizePayload = {},
  signal?: AbortSignal,
): Promise<PodcastEpisodeItem> => {
  const fingerprint = `${episodeId}:${JSON.stringify(payload.segment_ids ?? [])}:${payload.force_resynthesize ? 1 : 0}`;
  return withPersistentIdempotency('podcast', fingerprint, (key) =>
    apiFetch<PodcastEpisodeItem>(`/api/v1/podcasts/episodes/${episodeId}/synthesize`, {
      method: 'POST',
      headers: { 'X-Idempotency-Key': key },
      body: JSON.stringify(payload),
      signal,
    }),
  );
};

export const deletePodcastEpisode = (
  episodeId: string,
  signal?: AbortSignal,
): Promise<PodcastEpisodeDeleteResponse> =>
  apiFetch<PodcastEpisodeDeleteResponse>(`/api/v1/podcasts/episodes/${episodeId}`, {
    method: 'DELETE',
    signal,
  });
