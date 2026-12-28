import type { ReaderRagDisplayState, ReaderRagHitSource } from './readerRagLocalFirst';
import type { TranscriptItem } from '../store/useAppStore';
import type { DocumentPodcastItem } from '../types/documentPodcast';
import type { RagInlineHit, RagInlineResponse, RagRetrievalTrace } from '../types/rag';

export type AnchoredTranscriptChunk = {
  id?: string;
  speaker?: string;
  text?: string;
  startTime?: number;
  endTime?: number;
  voice?: string;
  source_doc_id?: string | null;
  source_paragraph_id?: string | null;
  source_paragraph_index?: number | null;
};

export type AnchoredDocumentPodcastItem = DocumentPodcastItem & {
  transcript?: AnchoredTranscriptChunk[];
};

export const FALLBACK_TITLE = '端侧大模型部署白皮书：重塑移动计算的未来';
export const NO_PARAGRAPHS: string[] = [];
export const VOICE_NOTE_EMPTY_PARAGRAPHS = [
  '原始录音已保存。',
  '自动转写能力接入后，这里会展示整理后的正文内容。',
];
export const READER_RAG_CLOUD_SOFT_TIMEOUT_MS = 1200;
export const READER_RAG_CLOUD_HARD_TIMEOUT_MS = 2500;
export const READING_POSITION_WRITE_DEBOUNCE_MS = 500;
export const PODCAST_RESUME_RESTART_THRESHOLD_SEC = 2;

export type ReaderRagDebugInfo = {
  stage: 'idle' | 'scheduled' | 'local-ready' | 'cloud-waiting' | 'cloud-done';
  activeParagraphId: string | null;
  paragraphPreview: string;
  localVectorChunks: number;
  localHits: number;
  cloudHits: number | null;
  displayedHits: number;
  hitSource: ReaderRagHitSource;
  loading: boolean;
  error: string | null;
  cloudStatus: 'idle' | 'skipped' | 'pending' | 'soft-timeout' | 'hard-timeout' | 'responded' | 'error';
  highlightPhrase: string | null;
  noHighlightReason: string | null;
  preserveReason: string | null;
  updatedAt: string;
};

export type ReaderRagCloudResult =
  | { kind: 'response'; response: RagInlineResponse }
  | { kind: 'error'; error: unknown };

export const applyReaderRagDisplayState = (
  state: ReaderRagDisplayState,
  setters: {
    setRagHits: (hits: RagInlineHit[]) => void;
    setRagTrace: (trace: RagRetrievalTrace | null) => void;
    setRagError: (error: string | null) => void;
    setRagLoading: (loading: boolean) => void;
  },
) => {
  setters.setRagHits(state.hits);
  setters.setRagTrace(state.trace);
  setters.setRagError(state.error);
  setters.setRagLoading(state.loading);
};

export const isHttpSourceUrl = (sourceUrl: string | null | undefined): sourceUrl is string => {
  if (!sourceUrl) {
    return false;
  }
  return /^https?:\/\//i.test(sourceUrl.trim());
};

export const buildFallbackTranscript = (theme: string): TranscriptItem[] => [
  {
    id: '1',
    speaker: '主持人A',
    text: `这里是本篇单篇伴读播客：${theme}。`,
    startTime: 0,
    endTime: 8,
    sourceDocId: null,
    sourceParagraphIndex: 0,
  },
  {
    id: '2',
    speaker: '主持人B',
    text: '播客正文准备中，请稍后在本页再次点击耳机进入播放。',
    startTime: 8,
    endTime: 20,
    sourceDocId: null,
    sourceParagraphIndex: 1,
  },
];

export const buildTranscriptFromScript = (
  scriptText: string,
  theme: string,
  sourceDocId?: string,
): TranscriptItem[] => {
  const normalized = scriptText.trim();
  if (!normalized) {
    return buildFallbackTranscript(theme);
  }

  const segments = normalized
    .split(/(?=主持人[AB]：)/g)
    .map((item) => item.trim())
    .filter(Boolean);

  if (segments.length === 0) {
    return buildFallbackTranscript(theme);
  }

  return segments.map((segment, index) => {
    const match = segment.match(/^主持人([AB])：(.+)$/);
    const speaker = match ? `主持人${match[1]}` : '主持人';
    const text = match ? match[2].trim() : segment;
    const startTime = index * 8;
    return {
      id: String(index + 1),
      speaker,
      text,
      startTime,
      endTime: startTime + 8,
      sourceDocId: sourceDocId || null,
      sourceParagraphIndex: index,
    };
  });
};

export const buildTranscriptFromAnchors = (
  transcript: AnchoredTranscriptChunk[] | undefined,
  scriptText: string,
  theme: string,
  fallbackDocId: string,
): TranscriptItem[] => {
  const normalizedTranscript: TranscriptItem[] = [];
  const sourceTranscript = transcript || [];

  for (let index = 0; index < sourceTranscript.length; index += 1) {
    const item = sourceTranscript[index];
    const text = item.text?.trim() || '';
    if (!text) {
      continue;
    }
    const paragraphIndex =
      typeof item.source_paragraph_index === 'number' && item.source_paragraph_index >= 0
        ? item.source_paragraph_index
        : index;
    const startTime = item.startTime ?? index * 8;
    normalizedTranscript.push({
      id: item.id?.trim() || String(index + 1),
      speaker: item.speaker?.trim() || '主持人',
      text,
      startTime,
      endTime: item.endTime ?? startTime + 8,
      measuredTiming: typeof item.endTime === 'number',
      voice: item.voice,
      sourceDocId: item.source_doc_id?.trim() || fallbackDocId,
      sourceParagraphId: item.source_paragraph_id?.trim() || null,
      sourceParagraphIndex: paragraphIndex,
    });
  }

  if (normalizedTranscript.length > 0) {
    return normalizedTranscript;
  }

  return buildTranscriptFromScript(scriptText, theme, fallbackDocId);
};
