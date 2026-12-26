import type { StateCreator } from 'zustand';
import type { AppState } from './useAppStore';

export type TranscriptItem = {
  id: string;
  speaker: string;
  text: string;
  startTime: number;
  endTime: number;
  speechUnits?: number;
  estimatedWeight?: number;
  measuredTiming?: boolean;
  voice?: string;
  sourceDocId?: string | null;
  sourceParagraphId?: string | null;
  sourceParagraphIndex?: number | null;
};

export type AudioKind = 'mind_sync' | 'document' | null;

export interface AudioSlice {
  // Global Audio State
  isPlaying: boolean;
  currentTime: number;
  seekRequestId: number;
  duration: number;
  audioUrl: string | null;
  audioError: string | null;
  currentAudioKind: AudioKind;
  currentAudioDocumentId: string | null;
  currentAudioCacheOwnerId: string | null;
  currentMindSyncArchiveId: string | null;
  currentDocumentPodcastId: string | null;
  currentMindSyncTheme: string | null;
  currentMindSyncSourceDocIds: string[];
  transcript: TranscriptItem[];
  activeTranscriptId: string | null;

  // Audio Controls
  togglePlay: () => void;
  seekTo: (time: number) => void;
  syncTime: (time: number) => void;
  setDuration: (duration: number) => void;
  setAudioData: (
    url: string,
    transcript: TranscriptItem[],
    options?: {
      archiveId?: string | null;
      documentPodcastId?: string | null;
      cacheOwnerId?: string | null;
      documentId?: string | null;
      theme?: string | null;
      audioKind?: AudioKind;
      sourceDocIds?: string[] | null;
    },
  ) => void;
  handleAudioEnded: () => void;
  pausePlayback: () => void;
  setAudioError: (message: string | null) => void;
  clearAudio: () => void;
}

const SPEECH_UNIT_REGEX = /[^，。！？；：,.!?]+[，。！？；：,.!?]?/g;

const splitIntoSpeechUnits = (text: string): string[] => {
  const normalized = text.replace(/\s+/g, ' ').trim();
  if (!normalized) {
    return [];
  }
  const matched = normalized.match(SPEECH_UNIT_REGEX) || [];
  const units = matched.map((item) => item.trim()).filter(Boolean);
  return units.length > 0 ? units : [normalized];
};

const estimateSpeechUnitWeight = (unit: string): number => {
  let weight = 0;
  for (const char of unit) {
    if (/[\u4e00-\u9fff]/.test(char)) {
      weight += 1;
    } else if (/[A-Z]/.test(char)) {
      weight += 0.78;
    } else if (/[a-z]/.test(char)) {
      weight += 0.64;
    } else if (/\d/.test(char)) {
      weight += 0.56;
    } else {
      weight += 0.3;
    }
  }

  if (/[。！？!?]/.test(unit)) {
    weight += 5.8;
  } else if (/[；;：:]/.test(unit)) {
    weight += 3.2;
  } else if (/[，,]/.test(unit)) {
    weight += 2.1;
  }

  return Math.max(4.2, weight);
};

const estimateTranscriptItemWeight = (
  item: TranscriptItem,
  index: number,
  transcript: TranscriptItem[],
): { weight: number; speechUnits: number } => {
  const units = splitIntoSpeechUnits(item.text);
  const unitWeight = units.reduce((sum, unit) => sum + estimateSpeechUnitWeight(unit), 0);
  const speakerSwitchBonus =
    index > 0 && transcript[index - 1]?.speaker !== item.speaker ? 1.25 : 0;
  const multiUnitBonus = units.length > 1 ? Math.min(2.4, units.length * 0.55) : 0;
  return {
    weight: unitWeight + speakerSwitchBonus + multiUnitBonus,
    speechUnits: Math.max(1, units.length),
  };
};

const findActiveTranscriptId = (transcript: TranscriptItem[], time: number): string | null => {
  if (transcript.length === 0) {
    return null;
  }

  const clampedTime = Math.max(0, time);
  for (let index = 0; index < transcript.length; index += 1) {
    const item = transcript[index];
    const isLast = index === transcript.length - 1;
    const inRange =
      clampedTime >= item.startTime &&
      (isLast ? clampedTime <= item.endTime + 0.01 : clampedTime < item.endTime);
    if (inRange) {
      return item.id;
    }
  }

  let nearest = transcript[0];
  let nearestDistance = Number.POSITIVE_INFINITY;
  for (const item of transcript) {
    const center = item.startTime + (item.endTime - item.startTime) / 2;
    const distance = Math.abs(center - clampedTime);
    if (distance < nearestDistance) {
      nearest = item;
      nearestDistance = distance;
    }
  }
  return nearest.id;
};

const alignTranscriptToDuration = (transcript: TranscriptItem[], duration: number): TranscriptItem[] => {
  if (duration <= 0 || transcript.length === 0 || transcript.every(item => item.measuredTiming)) {
    return transcript;
  }

  const estimated = transcript.map((item, index) => estimateTranscriptItemWeight(item, index, transcript));
  const weights = estimated.map((item) => item.weight);
  const totalWeight = weights.reduce((sum, weight) => sum + weight, 0) || transcript.length;

  let cursor = 0;
  return transcript.map((item, index) => {
    const ratio = weights[index] / totalWeight;
    const segmentDuration = index === transcript.length - 1 ? duration - cursor : duration * ratio;
    const startTime = cursor;
    const endTime = Math.min(duration, Math.max(startTime, startTime + segmentDuration));
    cursor = endTime;
    return {
      ...item,
      startTime,
      endTime,
      speechUnits: estimated[index].speechUnits,
      estimatedWeight: Number(estimated[index].weight.toFixed(3)),
    };
  });
};

export const createAudioSlice: StateCreator<AppState, [], [], AudioSlice> = (set, get) => ({
  // Global Audio State
  isPlaying: false,
  currentTime: 0,
  seekRequestId: 0,
  duration: 0,
  audioUrl: null,
  audioError: null,
  currentAudioKind: null,
  currentAudioDocumentId: null,
  currentAudioCacheOwnerId: null,
  currentMindSyncArchiveId: null,
  currentDocumentPodcastId: null,
  currentMindSyncTheme: null,
  currentMindSyncSourceDocIds: [],
  transcript: [],
  activeTranscriptId: null,

  // Audio Controls
  togglePlay: () => {
    const { isPlaying, currentTime, duration, seekTo } = get();

    if (!isPlaying) {
      // 准备【开始播放】的逻辑分支
      // 如果当前时间已经到达（或极其接近）终点，说明是播完后的重新播放
      if (duration > 0 && currentTime >= duration - 0.5) {
        seekTo(0); // 强制归零
        set({ isPlaying: true, audioError: null });
      } else {
        // 如果没有到终点（说明是中途暂停，或者是播完后用户【手动拖拽】了进度条）
        // 则直接从当前位置开始播放，绝不归零！
        set({ isPlaying: true, audioError: null });
      }
    } else {
      // 准备【暂停】的逻辑分支
      set({ isPlaying: false });
    }
  },
  seekTo: (time) => set((state) => ({ currentTime: time, seekRequestId: state.seekRequestId + 1 })),
  syncTime: (time) =>
    set((state) => {
      const activeItemId = findActiveTranscriptId(state.transcript, time);
      const nextActiveId = activeItemId ?? state.activeTranscriptId;
      if (Math.abs(state.currentTime - time) < 0.05 && nextActiveId === state.activeTranscriptId) {
        return state;
      }
      return { currentTime: time, activeTranscriptId: nextActiveId };
    }),
  setDuration: (duration) =>
    set((state) => {
      if (duration <= 0 || state.transcript.length === 0) {
        return { duration };
      }
      const alignedTranscript = alignTranscriptToDuration(state.transcript, duration);
      const activeItemId = findActiveTranscriptId(alignedTranscript, state.currentTime);
      return {
        duration,
        transcript: alignedTranscript,
        activeTranscriptId: activeItemId ?? state.activeTranscriptId,
      };
    }),
  setAudioData: (url, transcript, options) =>
    set({
      audioUrl: url,
      audioError: null,
      currentAudioKind: options?.audioKind || null,
      currentAudioDocumentId: options?.documentId || null,
      currentAudioCacheOwnerId: options?.cacheOwnerId || null,
      currentMindSyncArchiveId: options?.archiveId || null,
      currentDocumentPodcastId: options?.documentPodcastId || null,
      currentMindSyncTheme: options?.theme || null,
      currentMindSyncSourceDocIds: options?.sourceDocIds || [],
      transcript,
      currentTime: 0,
      duration: 0,
      isPlaying: false,
      activeTranscriptId: null,
    }),
  handleAudioEnded: () => set((state) => state.duration > 0 ? {
    isPlaying: false,
    currentTime: state.duration,
    activeTranscriptId: findActiveTranscriptId(state.transcript, state.duration) ?? state.activeTranscriptId,
  } : { isPlaying: false }),
  pausePlayback: () => set({ isPlaying: false }),
  setAudioError: (message) => set({ audioError: message, isPlaying: message ? false : get().isPlaying }),
  clearAudio: () =>
    set({
      isPlaying: false,
      currentTime: 0,
      duration: 0,
      audioUrl: null,
      audioError: null,
      currentAudioKind: null,
      currentAudioDocumentId: null,
      currentAudioCacheOwnerId: null,
      currentMindSyncArchiveId: null,
      currentDocumentPodcastId: null,
      currentMindSyncTheme: null,
      currentMindSyncSourceDocIds: [],
      transcript: [],
      activeTranscriptId: null,
      pendingWormholeTarget: null,
    }),
});
