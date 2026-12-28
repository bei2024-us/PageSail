import { useCallback, useEffect, useRef, useState } from 'react';
import { createDocument, uploadVoiceNote } from '../api/documents';
import { isPassiveCloudBlocked } from '../lib/outboundPolicy';
import { startVoiceRippleMeter } from '../lib/voiceRippleMeter';
import { enqueuePendingTextDraft, enqueuePendingVoiceUpload } from '../offline/uploadQueue';
import {
  canAttemptAutoNetwork,
  explainDocumentsError,
  shouldQueueAsOfflineTask,
} from '../offline/uploadReplayRunner';
import type { DocumentItem } from '../types/document';

export const formatVoiceRecordingTime = (seconds: number): string => {
  const safeSeconds = Math.max(0, seconds);
  const hours = Math.floor(safeSeconds / 3600);
  const minutes = Math.floor((safeSeconds % 3600) / 60);
  const remainder = safeSeconds % 60;
  if (hours > 0) {
    return `${hours.toString().padStart(2, '0')}:${minutes
      .toString()
      .padStart(2, '0')}:${remainder.toString().padStart(2, '0')}`;
  }
  return `${minutes.toString().padStart(2, '0')}:${remainder.toString().padStart(2, '0')}`;
};

const resolveVoiceFileExtension = (mimeType: string): string => {
  if (mimeType.includes('mp4') || mimeType.includes('m4a')) return '.m4a';
  if (mimeType.includes('mpeg') || mimeType.includes('mp3')) return '.mp3';
  if (mimeType.includes('ogg')) return '.ogg';
  if (mimeType.includes('wav')) return '.wav';
  return '.webm';
};

export function useHomeVoiceRecorder({
  active,
  activeFabPanel,
  outboundPolicyRevision,
  documents,
  importPurpose,
  setFabPanel,
  fetchDocuments,
  refreshPendingUploadCount,
  syncDocumentVectorsThenBackfill,
  setQueueNoticeMessage,
  openDocumentById,
}: {
  active?: boolean;
  activeFabPanel: string | null;
  outboundPolicyRevision: number;
  documents: DocumentItem[];
  importPurpose: 'study' | 'record';
  setFabPanel: (panel: 'text' | 'link' | 'file' | 'voice' | null) => void;
  fetchDocuments: (options?: { silent?: boolean }) => Promise<unknown>;
  refreshPendingUploadCount: () => void;
  syncDocumentVectorsThenBackfill: (docIds: string[]) => Promise<void>;
  setQueueNoticeMessage: (message: string | null) => void;
  openDocumentById: (docId: string) => Promise<void>;
}) {
  const [recordingTime, setRecordingTime] = useState(0);
  const [isVoiceRecording, setIsVoiceRecording] = useState(false);
  const [voiceDraft, setVoiceDraft] = useState('');
  const [voiceErrorMessage, setVoiceErrorMessage] = useState<string | null>(null);
  const [isSavingVoice, setIsSavingVoice] = useState(false);
  const [recordedVoiceByteSize, setRecordedVoiceByteSize] = useState(0);
  const [pendingVoiceNoteDocIds, setPendingVoiceNoteDocIds] = useState<string[]>([]);
  const [readyVoiceNoteNotice, setReadyVoiceNoteNotice] = useState<DocumentItem | null>(null);

  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const voiceOrbRef = useRef<HTMLDivElement>(null);
  const stopRippleMeterRef = useRef<(() => void) | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const voiceChunksRef = useRef<Blob[]>([]);
  const voiceMimeTypeRef = useRef('audio/webm');
  const recordedVoiceFileRef = useRef<File | null>(null);

  const getCurrentRecordedSeconds = useCallback((): number => {
    if (recordedVoiceByteSize > 0 || isVoiceRecording) {
      return Math.max(1, recordingTime);
    }
    return recordingTime;
  }, [recordedVoiceByteSize, isVoiceRecording, recordingTime]);

  const resetRecordedVoice = useCallback(() => {
    voiceChunksRef.current = [];
    recordedVoiceFileRef.current = null;
    voiceMimeTypeRef.current = 'audio/webm';
    setRecordedVoiceByteSize(0);
  }, []);

  const stopVoiceStreamTracks = useCallback(() => {
    stopRippleMeterRef.current?.();
    stopRippleMeterRef.current = null;
    mediaStreamRef.current?.getTracks().forEach((track) => track.stop());
    mediaStreamRef.current = null;
  }, []);

  const stopCurrentVoiceCapture = useCallback((clearChunks = false) => {
    const recorder = mediaRecorderRef.current;
    mediaRecorderRef.current = null;
    if (recorder && recorder.state !== 'inactive') {
      recorder.stop();
    }
    stopVoiceStreamTracks();
    if (clearChunks) {
      resetRecordedVoice();
    }
  }, [resetRecordedVoice, stopVoiceStreamTracks]);

  const buildRecordedVoiceFile = useCallback((): File | null => {
    if (voiceChunksRef.current.length === 0) return null;
    const blob = new Blob(voiceChunksRef.current, {
      type: voiceMimeTypeRef.current || 'audio/webm',
    });
    if (blob.size === 0) return null;
    setRecordedVoiceByteSize(blob.size);
    const file = new File(
      [blob],
      `voice-note-${Date.now()}${resolveVoiceFileExtension(blob.type)}`,
      {
        type: blob.type || 'audio/webm',
        lastModified: Date.now(),
      },
    );
    recordedVoiceFileRef.current = file;
    return file;
  }, []);

  const flushRecordedVoiceFile = useCallback(async (): Promise<File | null> => {
    if (recordedVoiceFileRef.current) return recordedVoiceFileRef.current;
    const recorder = mediaRecorderRef.current;
    if (recorder && typeof recorder.requestData === 'function' && recorder.state !== 'inactive') {
      recorder.requestData();
      await new Promise((resolve) => window.setTimeout(resolve, 180));
    }
    return buildRecordedVoiceFile();
  }, [buildRecordedVoiceFile]);

  const closeVoicePanel = useCallback(() => {
    setFabPanel(null);
    setIsVoiceRecording(false);
    setVoiceErrorMessage(null);
    stopCurrentVoiceCapture(true);
    setVoiceDraft('');
    setRecordingTime(0);
  }, [setFabPanel, stopCurrentVoiceCapture]);

  const openVoicePanel = useCallback(() => {
    setFabPanel('voice');
    setRecordingTime(0);
    resetRecordedVoice();
    setIsVoiceRecording(true);
    setVoiceErrorMessage(null);
  }, [resetRecordedVoice, setFabPanel]);

  const resetVoiceDraft = useCallback(() => {
    stopCurrentVoiceCapture(true);
    setRecordingTime(0);
    setIsVoiceRecording(false);
    setVoiceDraft('');
    setVoiceErrorMessage(null);
  }, [stopCurrentVoiceCapture]);

  useEffect(() => {
    if (activeFabPanel !== 'voice' || !isVoiceRecording) return;
    const timer = window.setInterval(() => setRecordingTime((prev) => prev + 1), 1000);
    return () => window.clearInterval(timer);
  }, [activeFabPanel, isVoiceRecording]);

  useEffect(() => {
    if (pendingVoiceNoteDocIds.length === 0) return;
    let stopped = false;
    const poll = async () => {
      if (!active || isPassiveCloudBlocked()) return;
      if (canAttemptAutoNetwork()) {
        try {
          await fetchDocuments({ silent: true });
        } catch {
          // fetchDocuments internally degrades to cache if needed.
        }
      }
      if (!stopped) window.setTimeout(poll, 4000);
    };
    const timer = window.setTimeout(poll, 1800);
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [active, outboundPolicyRevision, fetchDocuments, pendingVoiceNoteDocIds]);

  useEffect(() => {
    if (pendingVoiceNoteDocIds.length === 0 || documents.length === 0) return;
    const readyDoc = documents.find(
      (item) =>
        pendingVoiceNoteDocIds.includes(item.id) &&
        item.document_type === 'voice_note' &&
        item.parse_status === 'ready',
    );
    if (readyDoc) {
      setReadyVoiceNoteNotice(readyDoc);
      setPendingVoiceNoteDocIds((current) => current.filter((docId) => docId !== readyDoc.id));
      void syncDocumentVectorsThenBackfill([readyDoc.id]);
      return;
    }
    const failedDoc = documents.find(
      (item) =>
        pendingVoiceNoteDocIds.includes(item.id) &&
        item.document_type === 'voice_note' &&
        item.parse_status === 'error',
    );
    if (failedDoc) {
      setPendingVoiceNoteDocIds((current) => current.filter((docId) => docId !== failedDoc.id));
      setQueueNoticeMessage('一条语音速记后台处理失败，请稍后重试。');
    }
  }, [documents, pendingVoiceNoteDocIds, setQueueNoticeMessage, syncDocumentVectorsThenBackfill]);

  useEffect(() => {
    if (activeFabPanel !== 'voice') return;
    if (!isVoiceRecording) {
      stopCurrentVoiceCapture(false);
      return;
    }
    if (typeof window === 'undefined' || typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      setVoiceErrorMessage('当前环境暂不支持麦克风录音，请改用手动输入转写内容。');
      setIsVoiceRecording(false);
      return;
    }

    let cancelled = false;
    const startVoiceCapture = async () => {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        if (cancelled) {
          stream.getTracks().forEach((track) => track.stop());
          return;
        }
        stopVoiceStreamTracks();
        mediaStreamRef.current = stream;
        const supportedMimeType =
          typeof MediaRecorder !== 'undefined' && typeof MediaRecorder.isTypeSupported === 'function'
            ? ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/mp4;codecs=mp4a.40.2']
                .find((candidate) => MediaRecorder.isTypeSupported(candidate))
            : undefined;
        const recorder = supportedMimeType
          ? new MediaRecorder(stream, { mimeType: supportedMimeType })
          : new MediaRecorder(stream);
        voiceMimeTypeRef.current = recorder.mimeType || supportedMimeType || 'audio/webm';
        recorder.ondataavailable = (event) => {
          if (event.data.size <= 0) return;
          voiceChunksRef.current = [...voiceChunksRef.current, event.data];
          setRecordedVoiceByteSize(
            new Blob(voiceChunksRef.current, { type: voiceMimeTypeRef.current || event.data.type || 'audio/webm' }).size,
          );
        };
        recorder.onerror = () => {
          setVoiceErrorMessage('录音失败，请检查麦克风权限后重试。');
          setIsVoiceRecording(false);
        };
        recorder.onstop = () => {
          if (mediaRecorderRef.current !== recorder) return;
          stopVoiceStreamTracks();
          mediaRecorderRef.current = null;
        };
        mediaRecorderRef.current = recorder;
        recorder.start(800);
        if (voiceOrbRef.current) stopRippleMeterRef.current = startVoiceRippleMeter(stream, voiceOrbRef.current);
        setVoiceErrorMessage(null);
      } catch (error) {
        if (cancelled) return;
        const errorName = error instanceof DOMException ? error.name : '';
        if (errorName === 'NotAllowedError' || errorName === 'PermissionDeniedError') {
          setVoiceErrorMessage('麦克风权限未授予，请在系统权限设置中允许录音后重试。');
        } else if (errorName === 'NotReadableError' || errorName === 'TrackStartError') {
          setVoiceErrorMessage('麦克风当前不可读，可能被其他应用占用，请稍后重试。');
        } else if (errorName === 'SecurityError') {
          setVoiceErrorMessage('当前容器未通过录音安全校验，请改用离线构建模式或真机正式包验证。');
        } else {
          setVoiceErrorMessage('麦克风权限未授予或当前容器不支持录音，请允许录音后重试。');
        }
        setIsVoiceRecording(false);
      }
    };
    void startVoiceCapture();
    return () => {
      cancelled = true;
    };
  }, [activeFabPanel, isVoiceRecording, stopCurrentVoiceCapture, stopVoiceStreamTracks]);

  useEffect(() => () => stopCurrentVoiceCapture(true), [stopCurrentVoiceCapture]);

  useEffect(() => {
    if (active) return;
    setIsVoiceRecording(false);
    stopCurrentVoiceCapture(true);
    setRecordingTime(0);
  }, [active, stopCurrentVoiceCapture]);

  const handleSaveVoiceDraft = async () => {
    const normalized = voiceDraft.trim();
    const hasRecordedVoice = recordedVoiceByteSize > 0 || isVoiceRecording;
    if (!hasRecordedVoice && !normalized) {
      setVoiceErrorMessage('请先输入语音转写内容，再保存。');
      return;
    }

    setIsSavingVoice(true);
    setVoiceErrorMessage(null);
    try {
      if (hasRecordedVoice) {
        const consumedSeconds = getCurrentRecordedSeconds();
        setIsVoiceRecording(false);
        const voiceFile = await flushRecordedVoiceFile();
        if (!voiceFile) throw new Error('No recorded voice note available');
        const response = await uploadVoiceNote({
          file: voiceFile,
          document_purpose: importPurpose,
          durationSec: consumedSeconds,
          note: normalized,
        });
        closeVoicePanel();
        setPendingVoiceNoteDocIds((current) =>
          current.includes(response.doc_id) ? current : [response.doc_id, ...current],
        );
        setQueueNoticeMessage('语音速记已提交后台处理，可继续记录其他内容，完成后会在首页提示你查看。');
        void fetchDocuments({ silent: true });
      } else {
        const title = `语音速记 ${new Date().toLocaleString('zh-CN', { hour12: false })}`;
        const rawContent = `【语音速记】\n录制时长：${getCurrentRecordedSeconds()} 秒\n\n${normalized}`;
        const response = await createDocument({
          title,
          raw_content: rawContent,
          document_purpose: importPurpose,
        });
        void syncDocumentVectorsThenBackfill([response.doc_id]);
        closeVoicePanel();
        await openDocumentById(response.doc_id);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : '语音速记保存失败';
      if (!hasRecordedVoice && shouldQueueAsOfflineTask(message)) {
        const title = `语音速记 ${new Date().toLocaleString('zh-CN', { hour12: false })}`;
        const rawContent = `【语音速记】\n录制时长：${getCurrentRecordedSeconds()} 秒\n\n${normalized}`;
        try {
          await enqueuePendingTextDraft({ documentPurpose: importPurpose, title, raw_content: rawContent });
          refreshPendingUploadCount();
          setQueueNoticeMessage('当前离线，语音速记已加入待同步队列。');
          closeVoicePanel();
        } catch (queueError) {
          setVoiceErrorMessage(queueError instanceof Error ? queueError.message : '本机保存失败，请保留输入内容后重试');
        }
      } else if (hasRecordedVoice && shouldQueueAsOfflineTask(message)) {
        const voiceFile = await flushRecordedVoiceFile();
        if (!voiceFile) {
          setVoiceErrorMessage('当前离线，录音副本生成失败，请重新录制后再试。');
        } else {
          try {
            await enqueuePendingVoiceUpload({ documentPurpose: importPurpose, file: voiceFile, durationSec: getCurrentRecordedSeconds(), note: normalized });
            refreshPendingUploadCount();
            setQueueNoticeMessage('当前离线，语音录音已加入待同步队列，联网后会自动上传并转写。');
            closeVoicePanel();
          } catch (queueError) {
            setVoiceErrorMessage(queueError instanceof Error ? queueError.message : '录音暂未保存，请重试');
          }
        }
      } else {
        setVoiceErrorMessage(explainDocumentsError(message));
      }
    } finally {
      setIsSavingVoice(false);
    }
  };

  return {
    recordingTime,
    isVoiceRecording,
    setIsVoiceRecording,
    voiceDraft,
    setVoiceDraft,
    voiceErrorMessage,
    setVoiceErrorMessage,
    isSavingVoice,
    recordedVoiceByteSize,
    readyVoiceNoteNotice,
    setReadyVoiceNoteNotice,
    voiceOrbRef,
    getCurrentRecordedSeconds,
    stopCurrentVoiceCapture,
    closeVoicePanel,
    openVoicePanel,
    resetVoiceDraft,
    handleSaveVoiceDraft,
  };
}
