import type { MindSyncArchiveItem } from '../types/mindSync';

export const shouldPollMindSyncArchives = (archives: Pick<MindSyncArchiveItem, 'status'>[]): boolean =>
  archives.some((item) => item.status === 'pending' || item.status === 'processing');
