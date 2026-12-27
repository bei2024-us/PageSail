import { updateMindSyncProgress } from '../api/mindSync';
import { updateDocumentPodcastProgress } from '../api/documentPodcast';
import { useAppStore, type AudioKind } from '../store/useAppStore';

export type AppView =
  | 'home'
  | 'inbox'
  | 'reader'
  | 'player'
  | 'archive'
  | 'tree'
  | 'restore'
  | 'resources'
  | 'audio-resources'
  | 'settings';

type NavReason = 'history' | 'button' | 'fallback';

type TransitionParams = {
  from: AppView;
  to: AppView;
  reason: NavReason;
};

type RootNavState = { readverse: true; kind: 'root' };
type ViewNavState = { readverse: true; kind: 'view'; view: AppView; from?: AppView };

export type ReadVerseNavState = RootNavState | ViewNavState;

const ROOT_NAV_STATE: RootNavState = { readverse: true, kind: 'root' };

export const getRootNavState = () => ROOT_NAV_STATE;
export const getViewNavState = (view: AppView, from?: AppView): ViewNavState => ({
  readverse: true,
  kind: 'view',
  from,
  view,
});

export const isReadVerseNavState = (value: unknown): value is ReadVerseNavState => {
  if (!value || typeof value !== 'object') {
    return false;
  }
  const candidate = value as Partial<ReadVerseNavState>;
  if (candidate.readverse !== true) {
    return false;
  }
  if (candidate.kind === 'root') {
    return true;
  }
  return candidate.kind === 'view' && typeof candidate.view === 'string';
};

export const isHomeView = (view: AppView): boolean => view === 'home';

export const getBackTarget = (
  currentView: AppView,
  currentAudioKind: AudioKind,
): AppView | null => {
  if (currentView === 'player') {
    if (currentAudioKind === 'document') {
      return 'reader';
    }
    if (currentAudioKind === 'mind_sync') {
      return 'archive';
    }
    return 'home';
  }

  if (
    currentView === 'inbox' ||
    currentView === 'reader' ||
    currentView === 'archive' ||
    currentView === 'tree' ||
    currentView === 'resources' ||
    currentView === 'settings'
  ) {
    return 'home';
  }

  if (currentView === 'restore' || currentView === 'audio-resources') {
    return 'resources';
  }

  return null;
};

const persistCurrentAudioProgress = async (keepalive = true): Promise<void> => {
  const state = useAppStore.getState();
  const durationSec = Math.max(0, Math.floor(state.duration || 0));
  const progressRaw = Math.max(0, state.currentTime || 0);
  const progressSec = Math.max(
    0,
    Math.floor(durationSec > 0 ? Math.min(progressRaw, durationSec) : progressRaw),
  );

  if (
    state.currentAudioKind === 'document' &&
    state.currentDocumentPodcastId &&
    state.currentAudioDocumentId
  ) {
    try {
      await updateDocumentPodcastProgress(
        state.currentAudioDocumentId,
        state.currentDocumentPodcastId,
        {
          progress_sec: progressSec,
          duration_sec: durationSec,
        },
        keepalive ? { keepalive: true } : undefined,
      );
    } catch (error) {
      console.warn('[Navigation] Failed to persist document podcast progress', error);
    }
    return;
  }

  if (state.currentAudioKind === 'mind_sync' && state.currentMindSyncArchiveId) {
    try {
      await updateMindSyncProgress(
        state.currentMindSyncArchiveId,
        {
          progress_sec: progressSec,
          duration_sec: durationSec,
        },
        keepalive ? { keepalive: true } : undefined,
      );
    } catch (error) {
      console.warn('[Navigation] Failed to persist mind sync progress', error);
    }
  }
};

// 进度保存采用 fire-and-forget：persistCurrentAudioProgress 在第一个 await 之前已同步快照进度 / ID，
// 故不 await 也不会丢数据；这样返回 / 转场（尤其「去 home」「离开 player」）不会被一次网络写阻塞——
// 此前弱网下会卡到 apiFetch 12s 超时才切换视图，表现为“返回键没反应、回不去上一级”。
export const applyNavigationTransition = async ({
  from,
  to,
  reason,
}: TransitionParams): Promise<void> => {
  const state = useAppStore.getState();

  if (from === to) {
    return;
  }

  if (from === 'reader' && to === 'home') {
    void persistCurrentAudioProgress(reason !== 'history');
    state.pausePlayback();
    state.clearAudio();
    state.setDrawerOpen(false);
    return;
  }

  if (from === 'player' && to === 'reader' && state.currentAudioKind === 'document') {
    void persistCurrentAudioProgress(reason !== 'history');
    state.setDrawerOpen(false);
    return;
  }

  if (from === 'player' && to === 'archive' && state.currentAudioKind === 'mind_sync') {
    void persistCurrentAudioProgress(reason !== 'history');
    state.pausePlayback();
    state.setDrawerOpen(false);
    return;
  }

  if (to === 'home') {
    void persistCurrentAudioProgress(reason !== 'history');
    state.pausePlayback();
    state.clearAudio();
    state.setDrawerOpen(false);
    return;
  }

  if (from === 'player') {
    void persistCurrentAudioProgress(reason !== 'history');
  }

  state.setDrawerOpen(false);
};
