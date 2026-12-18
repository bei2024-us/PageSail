import { getCachedAudioRecord, removeCachedAudio } from './audioCache';
import { getOrCreateDeviceUUID } from '../utils/device';
import type { MindSyncArchiveItem, MindSyncProgressPayload } from '../types/mindSync';

const key = (mode: string) => 'pagesail.mind-sync.v1:' + getOrCreateDeviceUUID() + ':' + mode;
const modeOf = (id: string) => id.startsWith('desktop-mind-mock:') ? 'mock' : 'cloud';
export const isDesktopArchive = (id: string) => id.startsWith('desktop-mind-');
const read = (mode: string): MindSyncArchiveItem[] => JSON.parse(localStorage.getItem(key(mode)) || '[]');
const readAll = () => [...read('cloud'), ...read('mock')].sort((a,b) => b.created_at.localeCompare(a.created_at));
const write = (mode: string, rows: MindSyncArchiveItem[]) => localStorage.setItem(key(mode), JSON.stringify(rows));
function save(item: MindSyncArchiveItem) {
  const mode = modeOf(item.archive_id);
  write(mode, [item,...read(mode).filter(r => r.archive_id !== item.archive_id)].sort((a,b) => b.created_at.localeCompare(a.created_at)));
}
export async function desktopArchives() {
  const rows = readAll();
  for (const item of rows) {
    const previouslyMisclassified = item.status === 'failed' && item.duration_sec > 0
      && item.error_message === '本地生成中断或音频已移除，请重试。';
    if (item.status === 'pending' || item.status === 'ready' || previouslyMisclassified) {
      const record = await getCachedAudioRecord('mind_sync', item.archive_id);
      if (record && item.status === 'ready') continue;
      if (record) {
        Object.assign(item, { status: 'ready', duration_sec: record.durationSec, error_message: null });
      } else if (item.status === 'ready' || previouslyMisclassified) {
        Object.assign(item, { status: 'audio_removed', error_message: null });
      } else {
        Object.assign(item, { status: 'failed', error_message: '本地生成中断，请重试。' });
      }
      save(item);
    }
  }
  return readAll();
}
export async function deleteDesktopArchive(id: string) {
  await removeCachedAudio('mind_sync',id);
  write(modeOf(id), read(modeOf(id)).filter(r => r.archive_id !== id));
  return {archive_id:id,deleted:true,deleted_audio:false};
}
export function saveDesktopProgress(id: string, p: MindSyncProgressPayload) {
  const item = read(modeOf(id)).find(r => r.archive_id === id);
  if (item) save({...item,progress_sec:p.progress_sec,duration_sec:item.duration_sec || p.duration_sec || 0});
  return {archive_id:id,progress_sec:p.progress_sec,duration_sec:p.duration_sec || 0,updated_at:new Date().toISOString()};
}
