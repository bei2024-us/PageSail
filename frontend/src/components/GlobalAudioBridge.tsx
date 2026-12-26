import { memo, useEffect, useRef } from 'react';
import { useShallow } from 'zustand/react/shallow';
import type { AppView } from '../lib/navigation';
import { useAppStore } from '../store/useAppStore';

export const GlobalAudioBridge = memo(function GlobalAudioBridge({ currentView }: { currentView: AppView }) {
  const {
    audioUrl,
    isPlaying,
    currentTime,
    seekRequestId,
    currentAudioKind,
    playbackRate,
    handleAudioEnded,
    syncTime,
    setDuration,
    pausePlayback,
    setAudioError,
  } = useAppStore(useShallow((state) => ({
    audioUrl: state.audioUrl,
    isPlaying: state.isPlaying,
    currentTime: state.currentTime,
    seekRequestId: state.seekRequestId,
    currentAudioKind: state.currentAudioKind,
    playbackRate: state.ttsPreferences.playbackRate,
    handleAudioEnded: state.handleAudioEnded,
    syncTime: state.syncTime,
    setDuration: state.setDuration,
    pausePlayback: state.pausePlayback,
    setAudioError: state.setAudioError,
  })));
  const audioRef = useRef<HTMLAudioElement>(null);
  const lastAppliedSeekIdRef = useRef(seekRequestId);
  const playRequestIdRef = useRef(0);
  useEffect(() => {
    const audio = audioRef.current;
    if (audio) {
      audio.defaultPlaybackRate = playbackRate;
      audio.playbackRate = playbackRate;
      audio.preservesPitch = true;
    }
  }, [playbackRate, audioUrl]);

  useEffect(() => {
    const audio = audioRef.current;
    const requestId = ++playRequestIdRef.current;
    if (!audio) return;
    if (!isPlaying) {
      audio.pause();
      return;
    }
    let active = true;
    audio.play().catch(() => {
      const state = useAppStore.getState();
      if (active && requestId === playRequestIdRef.current && state.isPlaying && state.audioUrl === audioUrl) {
        setAudioError('音频播放失败，请检查网络或重新下载后重试');
      }
    });
    return () => { active = false; };
  }, [isPlaying, audioUrl, setAudioError]);

  useEffect(() => {
    if (!audioRef.current) return;
    const requested = seekRequestId !== lastAppliedSeekIdRef.current;
    if (requested || Math.abs(audioRef.current.currentTime - currentTime) > 0.5) {
      lastAppliedSeekIdRef.current = seekRequestId;
      audioRef.current.currentTime = currentTime;
    }
  }, [currentTime, seekRequestId]);

  useEffect(() => {
    if (currentAudioKind === 'mind_sync' && currentView !== 'player' && isPlaying) {
      pausePlayback();
    }
  }, [currentView, isPlaying, pausePlayback, currentAudioKind]);

  const handleTimeUpdate = () => {
    if (audioRef.current) {
      syncTime(audioRef.current.currentTime);
    }
  };

  const handleLoadedMetadata = () => {
    if (audioRef.current) {
      setDuration(audioRef.current.duration);
    }
  };

  return audioUrl ? (
    <audio
      ref={audioRef}
      src={audioUrl}
      onEnded={handleAudioEnded}
      onTimeUpdate={handleTimeUpdate}
      onLoadedMetadata={handleLoadedMetadata}
      onError={() => setAudioError('音频文件无法播放，请检查网络或重新下载后重试')}
      className="hidden"
    />
  ) : null;
});
