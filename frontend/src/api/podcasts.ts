import { apiFetch } from './client';
import { withPersistentIdempotency } from './idempotency';
import { buildByokHeaders, loadByokConfig } from '../lib/byokPreferences';
import type {
  PodcastEpisodeDeleteResponse,
  PodcastEpisodeItem,
  PodcastPlanPayload,
  PodcastScope,
  PodcastScriptUpdatePayload,
  PodcastSynthesizePayload,
} from '../types/podcastStudio';

export const planPodcastEpisode = (
  payload: PodcastPlanPayload,
  signal?: AbortSignal,
): Promise<PodcastEpisodeItem> => {
  const headers: Record<string, string> = {};
  if (payload.use_llm !== false) {
    Object.assign(headers, buildByokHeaders(loadByokConfig()));
  }
  return apiFetch<PodcastEpisodeItem>('/api/v1/podcasts/episodes/plan', {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
    signal,
    timeoutMs: 45_000,
  });
};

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
