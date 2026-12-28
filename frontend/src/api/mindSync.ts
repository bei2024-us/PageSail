import { listCachedAudioRecords } from '../offline/audioCache';
import { useAppStore } from '../store/useAppStore';
import { deleteDesktopArchive, desktopArchives, isDesktopArchive, saveDesktopProgress } from '../offline/desktopMindSync';
import { requireMeasuredPodcast } from './podcastProtocol';
import { apiFetch } from './client';
import type {
  AutoMindSyncTriggerRequest,
  AutoMindSyncTriggerResponse,
  MindSyncArchiveItem,
  MindSyncDeleteResponse,
  MindSyncProgressPayload,
  MindSyncProgressResponse,
  MindSyncTriggerPayload,
} from '../types/mindSync';

export const triggerMindSync = async (payload: MindSyncTriggerPayload = {}) => {
  await requireMeasuredPodcast();
  return apiFetch<MindSyncArchiveItem>('/api/v1/mind-sync/trigger', {
    method: 'POST',
    body: JSON.stringify(payload),
  });

};
export const autoTriggerMindSyncIfNeeded = async (payload: AutoMindSyncTriggerRequest = {}) => {
  await requireMeasuredPodcast();
  return apiFetch<AutoMindSyncTriggerResponse>('/api/v1/mind-sync/auto-trigger-if-needed', {
    method: 'POST',
    body: JSON.stringify({ ...payload, host_a: useAppStore.getState().ttsPreferences.hostA, host_b: useAppStore.getState().ttsPreferences.hostB }),
  });

};

let latestMindSyncInFlight: Promise<MindSyncArchiveItem | null> | null = null;

export const fetchLatestMindSync = async (): Promise<MindSyncArchiveItem | null> => {
  if (latestMindSyncInFlight) {
    return latestMindSyncInFlight;
  }
  const request = (async () => {
    try {
      const remote = await apiFetch<MindSyncArchiveItem | null>('/api/v1/mind-sync/latest');
      if (remote) return remote;
      const [latest] = await desktopArchives();
      return latest ?? null;
    } catch (error) {
      const [latest] = await desktopArchives();
      if (latest) return latest;
      throw error;
    }
  })().finally(() => {
    latestMindSyncInFlight = null;
  });
  latestMindSyncInFlight = request;
  return request;
};

export const fetchMindSyncArchives = async (limit = 20, offset = 0) => {
  const local = await desktopArchives();
  const fetchPage = (size: number, start: number) =>
    apiFetch<MindSyncArchiveItem[]>(`/api/v1/mind-sync/archives?limit=${size}&offset=${start}`);
  const byDate = (a: MindSyncArchiveItem, b: MindSyncArchiveItem) =>
    Date.parse(b.created_at) - Date.parse(a.created_at);
  try {
    if (!local.length) return await fetchPage(limit, offset);
    const remote: MindSyncArchiveItem[] = [];
    while (remote.length < offset + limit) {
      const size = Math.min(100, offset + limit - remote.length);
      const batch = await fetchPage(size, remote.length);
      remote.push(...batch);
      if (batch.length < size) break;
    }
    return [...local, ...remote].sort(byDate).slice(offset, offset + limit);
  } catch (error) {
    if (!local.length) throw error;

    const cached = (await listCachedAudioRecords('mind_sync')).filter(r => !isDesktopArchive(r.ownerId));
    return [...local, ...cached.map(r => ({
      archive_id:r.ownerId,device_uuid:'local-cache',theme:r.theme || r.title,status:'ready',audio_url:r.remoteUrl,
      script_text:r.scriptText || '',source_doc_ids:r.sourceDocIds || [],progress_sec:0,duration_sec:r.durationSec || 0,created_at:r.cachedAt,
    }))].sort(byDate).slice(offset, offset + limit);
  }
};

export const retryMindSyncArchive = async (archiveId: string, payload: MindSyncTriggerPayload = {}) => {
  if (isDesktopArchive(archiveId)) {
    const item = (await desktopArchives()).find(r => r.archive_id === archiveId);
    if (!item) throw new Error('未找到原归档');
    return triggerMindSync({...payload, source_doc_ids: item.source_doc_ids, force_regenerate: true});
  }
  await requireMeasuredPodcast();
  return apiFetch<MindSyncArchiveItem>(`/api/v1/mind-sync/${archiveId}/retry`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });

};

export const deleteMindSyncArchive = (archiveId: string) =>
  isDesktopArchive(archiveId) ? deleteDesktopArchive(archiveId) : apiFetch<MindSyncDeleteResponse>(`/api/v1/mind-sync/${archiveId}`, {
    method: 'DELETE',
  });

export const updateMindSyncProgress = (
  archiveId: string,
  payload: MindSyncProgressPayload,
  init?: RequestInit,
) =>
  isDesktopArchive(archiveId) ? Promise.resolve(saveDesktopProgress(archiveId, payload)) : apiFetch<MindSyncProgressResponse>(`/api/v1/mind-sync/${archiveId}/progress`, {
    method: 'PUT',
    body: JSON.stringify(payload),
    ...init,
  });
