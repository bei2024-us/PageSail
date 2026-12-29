import { useEffect, useRef, useState } from 'react';
import { listPodcastEpisodes } from '../api/podcasts';
import type { AppView } from '../lib/navigation';
import { episodeToTranscriptItems } from '../lib/podcastEpisodePlayback';
import {
  buildTranscriptFromAnchors,
  PODCAST_RESUME_RESTART_THRESHOLD_SEC,
  type AnchoredTranscriptChunk,
} from '../lib/readerHelpers';
import { listCachedAudioRecords, resolveArchiveAudio, resolvePreferredAudioSource } from '../offline/audioCache';
import type { TranscriptItem } from '../store/useAppStore';
import type { DocumentItem } from '../types/document';
import type { PodcastEpisodeItem } from '../types/podcastStudio';

export function useReaderPodcast({
  currentReadingDocument,
  readingTitle,
  readerReadBlockReason,
  currentAudioKind,
  currentAudioDocumentId,
  audioUrl,
  setAudioData,
  seekTo,
  togglePlay,
  onNavigate,
}: {
  currentReadingDocument: DocumentItem | null;
  readingTitle: string;
  readerReadBlockReason: string | null;
  currentAudioKind: string | null;
  currentAudioDocumentId: string | null;
  audioUrl: string | null;
  setAudioData: (
    url: string,
    transcript: TranscriptItem[],
    options?: {
      documentPodcastId?: string | null;
      cacheOwnerId?: string | null;
      documentId?: string | null;
      theme?: string | null;
      audioKind?: 'document' | 'mind_sync';
    },
  ) => void;
  seekTo: (time: number) => void;
  togglePlay: () => void;
  onNavigate: (view: AppView) => void;
}) {
  const currentReadingDocumentId = currentReadingDocument?.id ?? null;
  const [podcastModalOpen, setPodcastModalOpen] = useState(false);
  const [podcastModalTitle, setPodcastModalTitle] = useState('本篇伴读播客');
  const [podcastModalMessage, setPodcastModalMessage] = useState('');
  const [podcastQuickOpen, setPodcastQuickOpen] = useState(false);
  const [checkingPodcast, setCheckingPodcast] = useState(false);
  const podcastLookup = useRef<AbortController | null>(null);

  useEffect(() => {
    setCheckingPodcast(false);
    setPodcastModalOpen(false);
    setPodcastQuickOpen(false);
    return () => {
      podcastLookup.current?.abort();
      podcastLookup.current = null;
    };
  }, [currentReadingDocumentId]);

  const dismissPodcastModal = () => {
    podcastLookup.current?.abort();
    podcastLookup.current = null;
    setCheckingPodcast(false);
    setPodcastModalOpen(false);
  };

  const openEpisodePlayer = async (episode: PodcastEpisodeItem, signal?: AbortSignal) => {
    const docId = episode.source_doc_ids[0] || currentReadingDocument?.id || '';
    const savedProgress = Math.max(0, episode.progress_sec || 0);
    const savedDuration = Math.max(0, episode.duration_sec || 0);
    const nearEnd =
      savedDuration > 0 &&
      savedProgress >= Math.max(0, savedDuration - PODCAST_RESUME_RESTART_THRESHOLD_SEC);
    const resumeSec = nearEnd ? 0 : savedProgress;
    const baseTranscript = episodeToTranscriptItems(episode, docId);

    const source = await resolveArchiveAudio({
      kind: 'document',
      ownerId: docId || episode.episode_id,
      remoteUrl: episode.stitched_audio_url,
      podcastId: episode.episode_id,
      title: readingTitle,
      theme: episode.theme,
      scriptText: episode.script_text,
      transcript: baseTranscript,
      durationSec: episode.duration_sec,
    });
    if (signal?.aborted) return;

    const record = source.record;
    const effectiveTheme = source.source === 'local' ? record?.theme || episode.theme : episode.theme;
    const effectiveTranscript =
      source.source === 'local' && Array.isArray(record?.transcript) && record.transcript.length > 0
        ? buildTranscriptFromAnchors(
            record.transcript as AnchoredTranscriptChunk[],
            record.scriptText || episode.script_text,
            effectiveTheme,
            docId,
          )
        : baseTranscript;

    setAudioData(source.playbackUrl, effectiveTranscript, {
      documentPodcastId: source.source === 'local' ? record?.podcastId || episode.episode_id : episode.episode_id,
      documentId: currentReadingDocument?.id || docId || null,
      theme: effectiveTheme || episode.theme,
      audioKind: 'document',
    });
    seekTo(resumeSec);
    togglePlay();
    onNavigate('player');
  };

  const openCachedDocumentPodcastPlayer = async (signal: AbortSignal) => {
    if (!currentReadingDocument?.id) throw new Error('当前文档不可用');
    const docId = currentReadingDocument.id;
    const records = await listCachedAudioRecords('document');
    const cachedId = records.find((r) => r.ownerId === docId)?.ownerId ?? docId;
    const source = await resolvePreferredAudioSource('document', cachedId, null);
    if (signal.aborted) return;
    const cached = source.record;
    if (!cached) throw new Error('未找到本地播客缓存');
    setAudioData(
      source.playbackUrl,
      buildTranscriptFromAnchors(
        (cached.transcript as AnchoredTranscriptChunk[] | undefined) || [],
        cached.scriptText || '',
        cached.theme || readingTitle,
        docId,
      ),
      {
        documentPodcastId: cached.podcastId || null,
        cacheOwnerId: cached.ownerId,
        documentId: docId,
        theme: cached.theme || readingTitle,
        audioKind: 'document',
      },
    );
    seekTo(0);
    togglePlay();
    onNavigate('player');
  };

  const handleOpenPodcast = async () => {
    if (podcastLookup.current) return;
    if (!currentReadingDocument?.id) {
      setPodcastModalTitle('当前文章暂不可生成');
      setPodcastModalMessage('请先进入真实上传文档，再使用新版伴读播客。');
      setPodcastModalOpen(true);
      return;
    }
    if (readerReadBlockReason) {
      setPodcastModalTitle('文章仍在处理');
      setPodcastModalMessage(readerReadBlockReason);
      setPodcastModalOpen(true);
      return;
    }
    if (currentAudioKind === 'document' && currentAudioDocumentId === currentReadingDocument.id && !!audioUrl) {
      onNavigate('player');
      return;
    }

    const controller = new AbortController();
    const { signal } = controller;
    podcastLookup.current = controller;
    setCheckingPodcast(true);

    try {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        try {
          await openCachedDocumentPodcastPlayer(signal);
          return;
        } catch {
          if (signal.aborted) return;
          setPodcastQuickOpen(true);
          return;
        }
      }

      const episodes = await listPodcastEpisodes(
        { scope: 'single_doc', docId: currentReadingDocument.id, limit: 5 },
        signal,
      );
      if (signal.aborted) return;

      const latest = episodes[0];
      if (latest?.status === 'ready' && latest.stitched_audio_url) {
        await openEpisodePlayer(latest, signal);
        return;
      }
      if (latest?.status === 'planning' || latest?.status === 'synthesizing') {
        setPodcastModalTitle('播客正在生成中');
        setPodcastModalMessage(
          latest.status === 'planning'
            ? 'AI 正在提炼摘要、写稿并审稿润色，请稍后再次点击耳机查看。'
            : 'AI 定稿完成，正在分段合成语音，请稍后再次点击耳机播放。',
        );
        setPodcastModalOpen(true);
        return;
      }

      setPodcastQuickOpen(true);
    } catch {
      if (signal.aborted) return;
      try {
        await openCachedDocumentPodcastPlayer(signal);
        return;
      } catch {
        if (signal.aborted) return;
        setPodcastQuickOpen(true);
      }
    } finally {
      if (podcastLookup.current === controller) {
        podcastLookup.current = null;
        setCheckingPodcast(false);
      }
    }
  };

  return {
    podcastModalOpen,
    podcastModalTitle,
    podcastModalMessage,
    podcastQuickOpen,
    setPodcastQuickOpen,
    checkingPodcast,
    dismissPodcastModal,
    handleOpenPodcast,
    openEpisodePlayer,
  };
}
