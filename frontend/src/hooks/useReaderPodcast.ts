import { useEffect, useRef, useState } from 'react';
import { fetchLatestDocumentPodcast, generateDocumentPodcast } from '../api/documentPodcast';
import type { AppView } from '../lib/navigation';
import type { TtsSpeechRate } from '../lib/ttsPreferences';
import { describePodcast, isClientPodcast, podcastOwner } from '../lib/podcastBackend';
import {
  buildTranscriptFromAnchors,
  PODCAST_RESUME_RESTART_THRESHOLD_SEC,
  type AnchoredDocumentPodcastItem,
  type AnchoredTranscriptChunk,
} from '../lib/readerHelpers';
import type { ReaderBlock } from '../lib/readerBlocks';
import { listCachedAudioRecords, resolveArchiveAudio, resolvePreferredAudioSource } from '../offline/audioCache';
import { generateLocalPodcast } from '../offline/localPodcast';
import type { TranscriptItem } from '../store/useAppStore';
import type { DocumentItem } from '../types/document';
import type { DocumentPodcastItem } from '../types/documentPodcast';

export function useReaderPodcast({
  currentReadingDocument,
  readingTitle,
  readingSourceContent,
  readingBlocks,
  readerReadBlockReason,
  currentAudioKind,
  currentAudioDocumentId,
  audioUrl,
  ttsPreferences,
  setAudioData,
  seekTo,
  togglePlay,
  onNavigate,
}: {
  currentReadingDocument: DocumentItem | null;
  readingTitle: string;
  readingSourceContent: string;
  readingBlocks: ReaderBlock[];
  readerReadBlockReason: string | null;
  currentAudioKind: string | null;
  currentAudioDocumentId: string | null;
  audioUrl: string | null;
  ttsPreferences: { hostA: string; hostB: string; speechRate: TtsSpeechRate };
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
  const podcastDescription = describePodcast(ttsPreferences.hostA, ttsPreferences.hostB);
  const [podcastModalOpen, setPodcastModalOpen] = useState(false);
  const [podcastModalTitle, setPodcastModalTitle] = useState('生成本篇伴读播客');
  const [podcastModalMessage, setPodcastModalMessage] = useState(podcastDescription);
  const [podcastModalCanGenerate, setPodcastModalCanGenerate] = useState(true);
  const [podcastStudioOpen, setPodcastStudioOpen] = useState(false);
  const [isPodcastLoading, setIsPodcastLoading] = useState(false);
  const [checkingPodcast, setCheckingPodcast] = useState(false);
  const podcastLookup = useRef<AbortController | null>(null);

  useEffect(() => {
    setCheckingPodcast(false);
    setPodcastModalOpen(false);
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

  const openDocumentPodcastPlayer = async (archive: DocumentPodcastItem, signal: AbortSignal) => {
    const anchoredArchive = archive as AnchoredDocumentPodcastItem;
    const savedProgress = Math.max(0, archive.progress_sec || 0);
    const savedDuration = Math.max(0, archive.duration_sec || 0);
    const nearEnd =
      savedDuration > 0 &&
      savedProgress >= Math.max(0, savedDuration - PODCAST_RESUME_RESTART_THRESHOLD_SEC);
    const resumeSec = nearEnd ? 0 : savedProgress;
    const source = await resolveArchiveAudio({
      kind: 'document',
      ownerId: archive.doc_id,
      remoteUrl: archive.audio_url,
      podcastId: archive.podcast_id,
      title: readingTitle,
      theme: archive.theme,
      scriptText: archive.script_text,
      transcript: anchoredArchive.transcript,
      durationSec: archive.duration_sec,
    });
    if (signal.aborted) return;
    const sourceRecord = source.record;
    const effectiveTheme = source.source === 'local' ? sourceRecord?.theme || archive.theme : archive.theme;
    const effectiveScript =
      source.source === 'local' ? sourceRecord?.scriptText || archive.script_text : archive.script_text;
    const effectiveTranscript =
      source.source === 'local'
        ? ((sourceRecord?.transcript as AnchoredTranscriptChunk[] | undefined) || anchoredArchive.transcript)
        : anchoredArchive.transcript;
    const effectivePodcastId =
      source.source === 'local' ? sourceRecord?.podcastId || archive.podcast_id : archive.podcast_id;

    setAudioData(
      source.playbackUrl,
      buildTranscriptFromAnchors(effectiveTranscript, effectiveScript, effectiveTheme || archive.theme, archive.doc_id),
      {
        documentPodcastId: effectivePodcastId,
        documentId: currentReadingDocument?.id || null,
        theme: effectiveTheme || archive.theme,
        audioKind: 'document',
      },
    );
    seekTo(resumeSec);
    togglePlay();
    onNavigate('player');
  };

  const openCachedDocumentPodcastPlayer = async (signal: AbortSignal) => {
    if (!currentReadingDocument?.id) throw new Error('当前文档不可用');
    const docId = currentReadingDocument.id;
    const records = await listCachedAudioRecords('document');
    const cachedId =
      records.find((r) => r.ownerId === docId)?.ownerId ??
      records.find((r) => r.ownerId.startsWith('tts-cloud:') && r.ownerId.endsWith(':' + docId))?.ownerId ??
      records.find((r) => r.ownerId.startsWith('tts-mock:') && r.ownerId.endsWith(':' + docId))?.ownerId ??
      podcastOwner(docId);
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
        currentReadingDocument.id,
      ),
      {
        documentPodcastId: cached.podcastId || null,
        cacheOwnerId: cached.ownerId,
        documentId: currentReadingDocument.id,
        theme: cached.theme || readingTitle,
        audioKind: 'document',
      },
    );
    seekTo(0);
    togglePlay();
    onNavigate('player');
  };

  const handleOpenPodcast = async () => {
    if (isPodcastLoading || podcastLookup.current) return;
    if (!currentReadingDocument?.id) {
      setPodcastModalTitle('当前文章暂不可生成');
      setPodcastModalMessage('请先进入真实上传文档，再使用单篇伴读播客能力。');
      setPodcastModalCanGenerate(false);
      setPodcastModalOpen(true);
      return;
    }
    if (readerReadBlockReason) {
      setPodcastModalTitle('文章仍在处理');
      setPodcastModalMessage(readerReadBlockReason);
      setPodcastModalCanGenerate(false);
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
    setPodcastModalTitle('正在检查本篇播客…');
    setPodcastModalMessage('正在查找可播放的伴读播客。');
    setPodcastModalCanGenerate(false);
    setPodcastModalOpen(true);
    try {
      if (isClientPodcast) {
        try {
          await openCachedDocumentPodcastPlayer(signal);
          return;
        } catch {
          if (signal.aborted) return;
        }
        if (!navigator.onLine) throw new Error('offline');
      }
      const matched = await fetchLatestDocumentPodcast(currentReadingDocument.id, signal);
      if (signal.aborted) return;
      if (matched?.status === 'ready' && matched.audio_url) {
        await openDocumentPodcastPlayer(matched, signal);
        return;
      }
      if (!isClientPodcast && (matched?.status === 'processing' || matched?.status === 'pending')) {
        setPodcastModalTitle('播客正在生成中');
        setPodcastModalMessage('这篇文章的单篇伴读播客已在后台生成中，请稍后在本页再次点击耳机播放。');
        setPodcastModalCanGenerate(false);
        setPodcastModalOpen(true);
        return;
      }
      if (matched?.status === 'failed') {
        setPodcastModalTitle('重新生成本篇播客');
        setPodcastModalMessage('上次生成未成功，是否现在重新异步生成？');
        setPodcastModalCanGenerate(true);
        setPodcastModalOpen(true);
        return;
      }
      setPodcastModalTitle('生成本篇伴读播客');
      setPodcastModalMessage(podcastDescription);
      setPodcastModalCanGenerate(true);
      setPodcastModalOpen(true);
    } catch (error) {
      if (signal.aborted) return;
      const message = error instanceof Error ? error.message : '';
      try {
        await openCachedDocumentPodcastPlayer(signal);
        return;
      } catch {
        if (signal.aborted) return;
      }
      if (isClientPodcast || message.startsWith('API request failed: 404 ')) {
        setPodcastModalTitle('生成本篇伴读播客');
        setPodcastModalMessage(podcastDescription);
        setPodcastModalCanGenerate(true);
        setPodcastModalOpen(true);
      } else {
        setPodcastModalTitle('播客服务暂不可用');
        setPodcastModalMessage(
          message.startsWith('API request failed: 429 ')
            ? '请求过于频繁，请稍后再试。'
            : '暂时无法读取单篇伴读播客状态，请检查网络后重试。',
        );
        setPodcastModalCanGenerate(false);
        setPodcastModalOpen(true);
      }
    } finally {
      if (podcastLookup.current === controller) {
        podcastLookup.current = null;
        setCheckingPodcast(false);
      }
    }
  };

  const handleConfirmGeneratePodcast = async () => {
    if (isPodcastLoading) return;
    const controller = new AbortController();
    if (podcastLookup.current) return;
    podcastLookup.current = controller;
    setIsPodcastLoading(true);
    try {
      if (!currentReadingDocument?.id) {
        setPodcastModalTitle('当前文章暂不可生成');
        setPodcastModalMessage('请先进入真实上传文档，再使用单篇伴读播客能力。');
        setPodcastModalCanGenerate(false);
        return;
      }
      if (isClientPodcast) {
        if (!readingSourceContent.trim() || currentReadingDocument.content_is_preview) {
          throw new Error('请先打开并缓存完整正文，再生成伴读播客。');
        }
        setPodcastModalTitle('正在生成本篇伴读播客');
        setPodcastModalMessage(podcastDescription);
        await generateLocalPodcast(
          currentReadingDocument.id,
          readingTitle,
          readingSourceContent,
          readingBlocks,
          ttsPreferences.speechRate,
          controller.signal,
          ttsPreferences.hostA,
          ttsPreferences.hostB,
        );
        if (!controller.signal.aborted) await openCachedDocumentPodcastPlayer(controller.signal);
        return;
      }
      let task = await generateDocumentPodcast(currentReadingDocument.id, {
        host_a: ttsPreferences.hostA,
        host_b: ttsPreferences.hostB,
        force_regenerate: true,
        speech_rate: ttsPreferences.speechRate,
      });
      setPodcastModalTitle('正在生成本篇伴读播客');
      setPodcastModalMessage(podcastDescription);
      while (task.status === 'pending' || task.status === 'processing') {
        await new Promise((resolve) => setTimeout(resolve, 2000));
        if (controller.signal.aborted) return;
        const latest = await fetchLatestDocumentPodcast(currentReadingDocument.id, controller.signal);
        if (latest.podcast_id !== task.podcast_id) throw new Error('播客记录已更新，请重新打开。');
        task = latest;
      }
      if (task.status !== 'ready') throw new Error(task.error_message || '生成失败，请重试。');
      await openDocumentPodcastPlayer(task, controller.signal);
    } catch (error) {
      if (controller.signal.aborted) return;
      setPodcastModalTitle('生成请求失败');
      setPodcastModalMessage(error instanceof Error ? error.message : '生成失败，请稍后重试。');
      setPodcastModalCanGenerate(true);
    } finally {
      if (podcastLookup.current === controller) podcastLookup.current = null;
      setIsPodcastLoading(false);
    }
  };

  return {
    podcastDescription,
    podcastModalOpen,
    podcastModalTitle,
    podcastModalMessage,
    podcastModalCanGenerate,
    podcastStudioOpen,
    setPodcastStudioOpen,
    isPodcastLoading,
    checkingPodcast,
    dismissPodcastModal,
    handleOpenPodcast,
    handleConfirmGeneratePodcast,
  };
}
