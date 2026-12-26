import { classic } from '../lib/quietMode';
import { scheduledFor } from '../lib/exploration';
import { shouldDeferReaderBlock } from '../lib/readerBlockDefer';
import { Ellipsis as ReaderMore, ChevronDown as ExpandIdeas } from 'lucide-react';
import { Fragment } from 'react';
import { Rediscovery } from '../components/Rediscovery';
import { MathRichText } from '../components/MathRichText';
import { ReaderModeToolbar } from '../components/ReaderModeToolbar';
import { DualPaneModeToggle, DualPaneReaderShell } from '../components/DualPaneReaderShell';
import { TextFoldToggle, TextFoldView } from '../components/TextFoldView';
import type { TextFoldLevel } from '../lib/textFold';
import {
  ReaderTranslationBar,
  type ReaderTranslationStatus,
} from '../components/ReaderTranslationBar';
import {
  deleteDocumentTranslations,
  fetchDocumentTranslations,
  translateDocumentBatch,
  type TargetLang,
  type TranslationItem,
} from '../api/translations';
import {
  clearDocumentTranslationCache,
  clearDocumentTranslationPendingDelete,
  flushPendingDocumentTranslationDeletes,
  isDocumentTranslationPendingDelete,
  markDocumentTranslationPendingDelete,
  listPendingDocumentTranslationDeletes,
  mergeDocumentTranslations,
  readDocumentTranslationCache,
} from '../offline/translationCache';
import {
  buildTranslationBatches,
  computeTranslationProgress,
  isSkippableTranslationBlock,
  resolveBlockTranslationText,
  splitTranslationBlockSegments,
  type TranslationViewMode,
} from '../lib/progressiveTranslation';
import { updateDocumentPurpose } from '../api/studyGuides';
import { IndexabilityGateBanner } from '../components/IndexabilityGateBanner';
import { HandwrittenCardViewer } from '../components/HandwrittenCardViewer';
import { isImageOrHandwrittenDocument } from '../lib/indexabilityGate';
import {
  hasOriginalPdfSource,
  resolvePageNumberForParagraph,
  type ReaderLayoutMode,
} from '../lib/dualPaneMapping';
import { SkyModeWhisperCard } from '../components/SkyModeWhisperCard';
import { ReaderQaControls, ReaderQaMetaBadges } from '../components/ReaderQaControls';
import { loadFiling, type Filing } from '../lib/folders';
import {
  buildSkyModeCacheKey,
  loadReadingModePreference,
  resolveEffectiveReadingMode,
  resolveReaderFolderScope,
  sanitizeReaderQaDisplayAnswer,
  saveReadingModePreference,
  selectSkyWhisperHits,
  type ReaderQaScope,
  type ReaderQaTier,
} from '../lib/readerTieredQa';
import { buildConnections, type Connection } from '../offline/connections';
import { getOrCreateDeviceUUID } from '../utils/device';
import { sharedUrl } from '../lib/sharedUrl';
import { Exploration } from '../components/Exploration';
import { RecallPicker } from '../components/RecallPicker';
import { sheetMotion } from '../lib/sheetMotion';
import { ReaderOutlineContents } from '../components/ReaderOutlineContents';
import { memo, useState, useEffect, useLayoutEffect, useMemo, useRef, useCallback, type CSSProperties, type ReactNode } from 'react';
import ReactMarkdown from 'react-markdown';
import { ReaderMarkdownParagraph } from '../components/ReaderMarkdownParagraph';
import rehypeKatex from 'rehype-katex';
import rehypeRaw from 'rehype-raw';
import rehypeSanitize, { defaultSchema } from 'rehype-sanitize';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import 'katex/dist/katex.min.css';
import { motion, AnimatePresence } from 'motion/react';
import {
  ChevronLeft,
  Headphones,
  Sparkles,
  FileText,
  Sun,
  Moon,
  Type,
  Play,
  Pause,
  MessageCircle,
  Send,
  ExternalLink,
  Globe2,
  ThumbsDown,
  ThumbsUp,
  AlertTriangle,
  Check,
  Copy,
  List,
  Highlighter,
  PenLine,
  BookmarkPlus,
  X,
} from 'lucide-react';
import { useAppStore, type TranscriptItem } from '../store/useAppStore';
import { cn } from '../lib/utils';
import { fetchInlineRag } from '../api/rag';
import { retrieveCurrentDocumentRagHits, retrieveLocalRagHits } from '../offline/localRagRetriever';
import { readLocalEmbeddingModelState } from '../offline/localEmbeddingModelManager';
import { embedTexts } from '../offline/localEmbeddingRuntime';
import type { LocalEmbeddingProfile } from '../offline/localEmbeddingIndex';
import {
  listCachedAudioRecords,
  resolveArchiveAudio,
  resolvePreferredAudioSource,
} from '../offline/audioCache';
import { ensureLocalVectorStoreHydrated, getLocalVectorChunkCount, markVectorDocAccessed } from '../offline/vectorStore';
import { upsertReadingProgress } from '../offline/readingProgress';
import { askReaderQaLocalFirst } from '../api/readerQa';
import {
  fetchLatestDocumentPodcast,
  generateDocumentPodcast,
} from '../api/documentPodcast';
import type { RagInlineHit, RagInlineResponse, RagRetrievalTrace } from '../types/rag';
import type {
  ReaderQaActionMode,
  ReaderQaHistoryItem,
  ReaderQaRagContext,
  ReaderQaSource,
} from '../types/readerQa';
import type { DocumentPodcastItem } from '../types/documentPodcast';
import type { AppView } from '../lib/navigation';
import VoiceNoteCard from '../components/VoiceNoteCard';
import { parseVoiceNoteContent } from '../lib/voiceNote';
import { resolveDegradedNotice, type DegradedDocumentNotice } from '../lib/degradedDocument';
import { getDocumentReadBlockReason } from '../lib/documentReadiness';
import { sanitizeExternalHref } from '../lib/safeUrl';
import { formatReadableDocumentTitle } from '../lib/documentTitle';
import {
  resolveReaderImageAspectRatio,
  resolveReaderImageSource,
} from '../lib/readerImageSource';
import {
  FONT_SIZE_MAX,
  FONT_SIZE_MIN,
  LINE_HEIGHT_OPTIONS,
  resolveParagraphSpacingClass,
  resolveReadingWidthClass,
  type ParagraphSpacing,
} from '../lib/readingPreferences';
import { buildReaderOutline } from '../lib/readerOutline';
import {
  buildStableParagraphIds,
  paragraphIdFromIndex,
  paragraphIndexFromId,
  resolveParagraphIndexByContent,
  splitMarkdownBlockSegments,
} from '../lib/readerAnchor';
import {
  addReaderAnnotation,
  isReaderAnnotationLimitReached,
  incomingRecalls,
  listReaderAnnotationsByDoc,
  removeReaderAnnotation,
  type ReaderAnnotation,
} from '../offline/readerAnnotations';
import {
  pickFocusedReaderParagraph,
  selectReaderFocusCandidateIds,
} from '../lib/readerFocusScoring';
import {
  createReaderRagTriggerState,
  isCurrentReaderRagRequest,
  resetReaderRagTrigger,
  scheduleReaderRagTrigger,
  setPendingReaderRagTimer,
  startReaderRagRequest,
} from '../lib/readerRagTriggerGate';
import {
  applyCloudRagError,
  applyCloudRagResponse,
  applyCloudRagTimeout,
  applyLocalSemanticUpgrade,
  isLocalRagConfidenceSufficient,
  startLocalFirstRag,
  type OpenMode,
  type ReadingMode,
  type ReaderRagDisplayState,
  type ReaderRagHitSource,
} from '../lib/readerRagLocalFirst';
import { getActiveTempReadingOpenMode, subscribeActiveTempReadingOpenMode } from '../lib/tempReadingBridge';
import { isPassiveCloudBlocked, setOutboundPolicyState } from '../lib/outboundPolicy';
import {
  buildReaderRagVisibilityStatus,
  type ReaderRagVisibilityStatus,
} from '../lib/readerRagVisibility';
import {
  expandReaderRenderLimitByBatch,
  expandReaderRenderLimitForIndex,
  getInitialReaderRenderLimit,
  isReaderRenderComplete,
  shouldUseProgressiveReaderRender,
} from '../lib/readerProgressiveRender';
import { formatRagHitSourceLabel, normalizeRagHitSource } from '../lib/ragHitSource';
import {
  appendRagUserEvent,
  installRagUserFeedbackDebugHooks,
  summarizeRagHitsForUserEvent,
  summarizeReaderQaSourcesForUserEvent,
  type RagUserFeedbackValue,
} from '../offline/userRagFeedback';
import type { ImageAssetItem } from '../types/document';

import { stripMarkdownSyntax } from '../lib/readerAnchor';
import { normalizeMathText } from '../lib/mathText';
import { generateLocalPodcast } from '../offline/localPodcast';

import { isClientPodcast, podcastOwner, describePodcast } from '../lib/podcastBackend';

type AnchoredTranscriptChunk = {
  voice?: string;
  startTime?: number;
  endTime?: number;
  id?: string;
  speaker?: string;
  text?: string;
  source_doc_id?: string | null;
  source_paragraph_id?: string | null;
  source_paragraph_index?: number | null;
};

type AnchoredDocumentPodcastItem = DocumentPodcastItem & {
  transcript?: AnchoredTranscriptChunk[];
};

const READER_QA_ACTIONS: Array<{
  mode: Exclude<ReaderQaActionMode, 'freeform'>;
  label: string;
  question: string;
  icon: typeof Sparkles;
}> = [
  {
    mode: 'explain',
    label: '解释概念',
    question: '请解释当前段落里的关键概念，并结合上下文说明它在这里的作用。',
    icon: Sparkles,
  },
  {
    mode: 'example',
    label: '举例理解',
    question: '请用正例和反例帮助我理解当前段落里的关键概念。',
    icon: List,
  },
  {
    mode: 'challenge',
    label: '反驳疑问',
    question: '请帮我质疑当前段落的结论：哪些有材料支持，哪些证据不足或不能推出？',
    icon: AlertTriangle,
  },
];

const FALLBACK_TITLE = '端侧大模型部署白皮书：重塑移动计算的未来';
const NO_PARAGRAPHS: string[] = [];
const FALLBACK_PARAGRAPHS = [
  '在过去的几年里，人工智能的重心主要集中在云端。巨大的算力池和海量的数据让云端模型变得无所不能。然而，随着用户对隐私、延迟和离线可用性的要求不断提高，将 AI 能力下放到边缘设备已成为不可逆转的趋势。',
  '端侧部署的核心挑战在于如何在极其有限的内存和功耗预算下，运行参数量庞大的模型。这需要我们在模型压缩、量化技术以及异构计算调度上取得突破。',
  '通过利用 NPU（神经网络处理单元）的专用矩阵运算能力，我们不仅能够显著降低推理延迟，还能将功耗控制在移动设备可接受的范围内。这使得“始终在线”的个人 AI 助理成为可能，它们能够理解你的上下文，却无需将你的私人数据发送到云端。',
  '未来的操作系统将深度整合这些端侧模型，使其成为系统级的基础设施，为所有应用提供统一的认知能力接口。',
];
const VOICE_NOTE_EMPTY_PARAGRAPHS = [
  '原始录音已保存。',
  '自动转写能力接入后，这里会展示整理后的正文内容。',
];
const SHOW_RAG_DEBUG = import.meta.env.VITE_SHOW_RAG_DEBUG === 'true';
const SHOW_RAG_TRACE = SHOW_RAG_DEBUG && import.meta.env.VITE_SHOW_RAG_TRACE === 'true';
const READER_RAG_CLOUD_SOFT_TIMEOUT_MS = 1200;
const READER_RAG_CLOUD_HARD_TIMEOUT_MS = 2500;
// 阅读位置写盘防抖窗口：快速滚动时段落 index 频繁变化，合并为停顿后单次写，避免每段同步写 localStorage 掉帧。
const READING_POSITION_WRITE_DEBOUNCE_MS = 500;

type ReaderRagDebugInfo = {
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

type ReaderRagCloudResult =
  | { kind: 'response'; response: RagInlineResponse }
  | { kind: 'error'; error: unknown };

const applyReaderRagDisplayState = (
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

const resolveSourceHost = (sourceUrl: string): string => {
  try {
    return new URL(sourceUrl).host.replace(/^www\./, '');
  } catch {
    return sourceUrl.replace(/^https?:\/\//, '').split('/')[0] || '原文链接';
  }
};

const isHttpSourceUrl = (sourceUrl: string | null | undefined): sourceUrl is string => {
  if (!sourceUrl) {
    return false;
  }
  return /^https?:\/\//i.test(sourceUrl.trim());
};

function WebSourceCard({
  sourceUrl,
  parseStatus,
  isDarkMode,
}: {
  sourceUrl: string;
  parseStatus?: string | null;
  isDarkMode: boolean;
}) {
  const host = resolveSourceHost(sourceUrl);
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const copyResetTimerRef = useRef<number | null>(null);
  const normalizedStatus = parseStatus?.trim().toLowerCase() || '';
  const statusMeta =
    normalizedStatus === 'degraded'
      ? { label: '需处理', dark: 'border-amber-300/30 bg-amber-500/10 text-amber-200', light: 'border-amber-200 bg-amber-50 text-amber-700' }
      : normalizedStatus === 'error'
        ? { label: '解析失败', dark: 'border-red-300/30 bg-red-500/10 text-red-200', light: 'border-red-200 bg-red-50 text-red-600' }
        : normalizedStatus === 'ready'
          ? { label: '已就绪', dark: 'border-emerald-300/25 bg-emerald-500/10 text-emerald-200', light: 'border-emerald-200 bg-emerald-50 text-emerald-700' }
          : null;

  useEffect(() => {
    return () => {
      if (copyResetTimerRef.current !== null) {
        window.clearTimeout(copyResetTimerRef.current);
      }
    };
  }, []);

  const handleCopySourceUrl = async (event: React.MouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
    let copied = false;
    try {
      await navigator.clipboard.writeText(sourceUrl);
      copied = true;
    } catch {
      // WebView 下 Clipboard API 可能未授权，回退到隐藏 textarea 复制。
      try {
        const textarea = document.createElement('textarea');
        textarea.value = sourceUrl;
        textarea.setAttribute('readonly', '');
        textarea.style.position = 'fixed';
        textarea.style.opacity = '0';
        document.body.appendChild(textarea);
        textarea.select();
        copied = document.execCommand('copy');
        document.body.removeChild(textarea);
      } catch {
        copied = false;
      }
    }
    setCopyState(copied ? 'copied' : 'failed');
    if (copyResetTimerRef.current !== null) {
      window.clearTimeout(copyResetTimerRef.current);
    }
    copyResetTimerRef.current = window.setTimeout(() => setCopyState('idle'), 2000);
  };

  return (
    <motion.a
      href={sourceUrl}
      target="_blank"
      rel="noreferrer"
      initial={{ opacity: 0, y: 10, scale: 0.99 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      transition={{ type: 'spring', stiffness: 230, damping: 24 }}
      className={cn(
        'group mb-8 block overflow-hidden rounded-[24px] border shadow-[0_16px_42px_rgba(0,0,0,0.09)] backdrop-blur-2xl transition-transform hover:-translate-y-0.5',
        isDarkMode ? 'border-white/10 bg-[#1B1D22]/82' : 'border-[#D6DCE8] bg-white/84',
      )}
    >
      <div className="relative px-4 py-4">
        <div
          className={cn(
            'absolute inset-0 opacity-80',
            isDarkMode
              ? 'bg-[radial-gradient(circle_at_top_right,rgba(98,139,166,0.26),transparent_36%),linear-gradient(135deg,rgba(255,255,255,0.04),rgba(255,255,255,0))]'
              : 'bg-[radial-gradient(circle_at_top_right,rgba(98,139,166,0.15),transparent_36%),linear-gradient(135deg,rgba(107,70,193,0.04),rgba(255,255,255,0))]',
          )}
        />
        <div className="relative flex items-center gap-3">
          <div
            className={cn(
              'flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl border',
              isDarkMode
                ? 'border-white/10 bg-white/10 text-[#C8D5E6]'
                : 'border-[#C7D2E2] bg-[#F7F8FB] text-[#42536B]',
            )}
          >
            <Globe2 className="h-5 w-5" />
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.24em] text-[#6B46C1]">
              原文来源
              {statusMeta && (
                <span
                  className={cn(
                    'inline-flex rounded-full border px-2 py-0.5 text-[10px] font-semibold normal-case tracking-normal',
                    isDarkMode ? statusMeta.dark : statusMeta.light,
                  )}
                >
                  {statusMeta.label}
                </span>
              )}
            </div>
            <div className="mt-1 flex min-w-0 items-center gap-2">
              <span className={cn('truncate text-[15px] font-semibold', isDarkMode ? 'text-gray-100' : 'text-gray-900')}>
                {host}
              </span>
              <ExternalLink className={cn('h-4 w-4 shrink-0 transition-transform group-hover:translate-x-0.5', isDarkMode ? 'text-gray-400' : 'text-[#6C7D96]')} />
            </div>
            <p className={cn('mt-1 truncate text-xs', isDarkMode ? 'text-gray-400' : 'text-[#5E708B]')}>
              {sourceUrl}
            </p>
          </div>
          <button
            type="button"
            aria-label="复制原文链接"
            onClick={handleCopySourceUrl}
            className={cn(
              'flex h-9 shrink-0 items-center gap-1.5 rounded-full border px-3 text-xs font-medium transition-colors',
              copyState === 'copied'
                ? isDarkMode
                  ? 'border-emerald-300/30 bg-emerald-500/10 text-emerald-200'
                  : 'border-emerald-200 bg-emerald-50 text-emerald-700'
                : isDarkMode
                  ? 'border-white/10 bg-white/5 text-gray-300 hover:bg-white/10'
                  : 'border-[#C7D2E2] bg-white/70 text-[#42536B] hover:bg-[#F1F4F9]',
            )}
          >
            {copyState === 'copied' ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
            {copyState === 'copied' ? '已复制' : copyState === 'failed' ? '复制失败' : '复制链接'}
          </button>
        </div>
      </div>
    </motion.a>
  );
}

function WebImportFeedback({
  selected,
  onFeedback,
  isDarkMode,
}: {
  selected?: RagUserFeedbackValue;
  onFeedback: (feedback: RagUserFeedbackValue) => void;
  isDarkMode: boolean;
}) {
  const idleClass = isDarkMode
    ? 'border-white/10 bg-white/6 text-white/72 hover:bg-white/10'
    : 'border-[#D5DCE8] bg-white text-[#5D6F8B] hover:bg-[#F7F9FC]';

  return (
    <div className={cn(
      '-mt-5 mb-8 flex items-center justify-between gap-3 rounded-2xl border px-4 py-3 font-sans text-xs',
      isDarkMode ? 'border-white/8 bg-white/[0.04] text-gray-400' : 'border-[#D9E0EA] bg-white/65 text-[#5E708B]',
    )}>
      <span>这次网页导入结果准确吗？</span>
      <span className="inline-flex shrink-0 items-center gap-1.5">
        <button
          type="button"
          onClick={() => onFeedback('helpful')}
          className={cn(
            'inline-flex h-7 items-center gap-1 rounded-full border px-2.5 font-medium transition-colors',
            selected === 'helpful'
              ? isDarkMode
                ? 'border-emerald-300/35 bg-emerald-300/14 text-emerald-100'
                : 'border-emerald-300 bg-emerald-50 text-emerald-700'
              : idleClass,
          )}
        >
          <ThumbsUp className="h-3.5 w-3.5" />
          有帮助
        </button>
        <button
          type="button"
          onClick={() => onFeedback('not_helpful')}
          className={cn(
            'inline-flex h-7 items-center gap-1 rounded-full border px-2.5 font-medium transition-colors',
            selected === 'not_helpful'
              ? isDarkMode
                ? 'border-amber-300/35 bg-amber-300/12 text-amber-100'
                : 'border-amber-300 bg-amber-50 text-amber-700'
              : idleClass,
          )}
        >
          <ThumbsDown className="h-3.5 w-3.5" />
          不准确
        </button>
      </span>
    </div>
  );
}

function DegradedNoticeCard({
  notice,
  sourceUrl,
  isDarkMode,
}: {
  notice: DegradedDocumentNotice;
  sourceUrl: string | null;
  isDarkMode: boolean;
}) {
  return (
    <motion.section
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ type: 'spring', stiffness: 230, damping: 24 }}
      className={cn(
        'mb-8 overflow-hidden rounded-[24px] border px-5 py-4 shadow-[0_16px_42px_rgba(0,0,0,0.09)] backdrop-blur-2xl',
        isDarkMode ? 'border-amber-300/25 bg-[#2A2113]/85' : 'border-amber-200 bg-[#FFFBEB]/90',
      )}
    >
      <div className={cn('flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.24em]', isDarkMode ? 'text-amber-200' : 'text-amber-700')}>
        <AlertTriangle className="h-3.5 w-3.5" />
        网页导入已降级保存
      </div>
      <p className={cn('mt-2 text-[13px] leading-6', isDarkMode ? 'text-amber-100/90' : 'text-amber-900')}>
        {notice.friendlyLabel}。下方内容是降级占位说明，不是原网页正文，不会作为知识库正文参与 AI 联想检索。
      </p>
      <p className={cn('mt-1 text-xs leading-5', isDarkMode ? 'text-amber-200/70' : 'text-amber-700/90')}>
        {sourceUrl
          ? '建议打开原网页确认内容后重新导入，或改用文本速记手动保存正文。'
          : '建议确认原网页内容后重新导入，或改用文本速记手动保存正文。'}
        {notice.reasonCode ? `（原因码：${notice.reasonCode}）` : null}
      </p>
    </motion.section>
  );
}

type ReaderBlockKind = 'paragraph' | 'heading' | 'unordered-list' | 'ordered-list' | 'blockquote' | 'code' | 'table';
type ReaderBlock = {
  id: string;
  legacyId: string;
  kind: ReaderBlockKind;
  markdown: string;
  plainText: string;
  level?: number;
  items?: string[];
};

type ReaderMarkdownImageProps = {
  src?: string | null;
  alt?: string | null;
  title?: string | null;
  width?: string | number | null;
  height?: string | number | null;
  imageAssets?: ImageAssetItem[] | null;
  documentSourceUrl?: string | null;
  isDarkMode: boolean;
};

const ReaderMarkdownImage = memo(function ReaderMarkdownImage({
  src,
  alt,
  title,
  width,
  height,
  imageAssets,
  documentSourceUrl,
  isDarkMode,
}: ReaderMarkdownImageProps) {
  const [loadState, setLoadState] = useState<'loading' | 'loaded' | 'error'>('loading');
  const resolved = useMemo(
    () => resolveReaderImageSource(src, imageAssets, documentSourceUrl),
    [src, imageAssets, documentSourceUrl],
  );
  const previousSrcRef = useRef<string | null>(resolved.src);
  const imageDescription = alt || title || resolved.asset?.caption || '文档图片';
  // Keep the reserved frame stable even when the decoded image has a different ratio.
  const aspectRatio = resolveReaderImageAspectRatio(width, height, resolved.asset?.bbox);
  const aspectRatioStyle = `${Math.min(6, Math.max(0.45, aspectRatio))}`;

  useEffect(() => {
    if (previousSrcRef.current === resolved.src) {
      return;
    }
    previousSrcRef.current = resolved.src;
    setLoadState(resolved.src ? 'loading' : 'error');
  }, [resolved.src]);

  return (
    <figure className="my-3 flex w-full flex-col items-center gap-2">
      <div
        className={cn(
          'reader-markdown-image-frame',
          'relative w-full max-w-full overflow-hidden rounded-2xl border shadow-[0_10px_30px_rgba(0,0,0,0.08)]',
          isDarkMode ? 'border-white/8 bg-white/[0.04]' : 'border-black/6 bg-black/[0.02]',
        )}
        style={{ aspectRatio: aspectRatioStyle }}
      >
        {resolved.src && loadState !== 'error' ? (
          <img
            src={resolved.src}
            alt={imageDescription}
            title={title || undefined}
            loading="lazy"
            decoding="async"
            draggable={false}
            referrerPolicy="no-referrer"
            onLoad={() => setLoadState('loaded')}
            onError={() => setLoadState((current) => (current === 'error' ? current : 'error'))}
            className={cn(
              'reader-markdown-image absolute inset-0 h-full w-full object-contain',
              loadState === 'loaded' ? 'opacity-100' : 'opacity-0',
            )}
          />
        ) : null}
        {loadState !== 'loaded' ? (
          <div
            className={cn(
              'absolute inset-0 flex items-center justify-center px-4 text-center font-sans text-xs leading-5',
              isDarkMode ? 'text-gray-400' : 'text-gray-500',
            )}
          >
            {resolved.src && loadState !== 'error' ? '图片加载中' : '图片暂不可用'}
          </div>
        ) : null}
      </div>
    </figure>
  );
}, (previous, next) =>
  previous.src === next.src &&
  previous.alt === next.alt &&
  previous.title === next.title &&
  previous.width === next.width &&
  previous.height === next.height &&
  previous.imageAssets === next.imageAssets &&
  previous.documentSourceUrl === next.documentSourceUrl &&
  previous.isDarkMode === next.isDarkMode
);

type ReaderBlockViewProps = {
  block: ReaderBlock;
  isDarkMode: boolean;
  isDeferred: boolean;
  isWormholeHit: boolean;
  shouldShowRagVisibility: boolean;
  ragRenderKey: string;
  ragVisibilityStatus: ReaderRagVisibilityStatus | null;
  annotationItems: ReaderAnnotation[] | undefined;
  documentImageAssetsVersion: string;
  renderBlockBody: (block: ReaderBlock) => ReactNode;
  renderRagVisibilityStatus: (status: ReaderRagVisibilityStatus | null) => ReactNode;
  onRecallJump: (docId: string, excerpt: string) => void;
  onRemoveAnnotation: (annotationId: string) => void;
  translationViewMode?: TranslationViewMode;
  translatedText?: string | null;
  isTranslationPending?: boolean;
  isTranslationSkipped?: boolean;
};

const ReaderBlockView = memo(function ReaderBlockView({
  block,
  isDarkMode,
  isDeferred,
  isWormholeHit,
  shouldShowRagVisibility,
  ragVisibilityStatus,
  annotationItems,
  renderBlockBody,
  renderRagVisibilityStatus,
  onRemoveAnnotation,
  onRecallJump,
  translationViewMode = 'original',
  translatedText = null,
  isTranslationPending = false,
  isTranslationSkipped = false,
}: ReaderBlockViewProps) {
  return (
    <motion.div
      data-rag-paragraph={block.id}
      data-active={shouldShowRagVisibility || undefined}
      data-rag-legacy-paragraph={block.legacyId}
      initial={false}
      animate={
        isWormholeHit
          ? {
              backgroundColor: isDarkMode
                ? ['rgba(107, 70, 193, 0.08)', 'rgba(107, 70, 193, 0.18)', 'rgba(107, 70, 193, 0.08)']
                : ['rgba(107, 70, 193, 0.05)', 'rgba(107, 70, 193, 0.12)', 'rgba(107, 70, 193, 0.05)'],
              boxShadow: isDarkMode
                ? [
                    '0 0 0 rgba(107,70,193,0)',
                    '0 12px 40px rgba(107,70,193,0.14)',
                    '0 0 0 rgba(107,70,193,0)',
                  ]
                : [
                    '0 0 0 rgba(107,70,193,0)',
                    '0 12px 30px rgba(107,70,193,0.10)',
                    '0 0 0 rgba(107,70,193,0)',
                  ],
            }
          : {
              backgroundColor: 'rgba(0,0,0,0)',
              boxShadow: '0 0 0 rgba(0,0,0,0)',
            }
      }
      transition={
        isWormholeHit
          ? { duration: 3, ease: 'easeInOut', times: [0, 0.5, 1] }
          : { duration: 0.2 }
      }
      className={cn(
        "wormhole-target-shell relative -mx-4 rounded-[28px] px-4 py-3",
        isDeferred && 'reader-block-deferred',
        isWormholeHit && "wormhole-jump-hit",
        isWormholeHit && (isDarkMode ? "wormhole-jump-hit-dark" : "wormhole-jump-hit-light"),
      )}
    >
      {isWormholeHit && (
        <span
          aria-hidden="true"
          className={cn(
            "wormhole-jump-rail absolute left-0 top-3 bottom-3 w-[2px] rounded-full",
            isDarkMode ? "wormhole-jump-rail-dark" : "wormhole-jump-rail-light",
          )}
        />
      )}
      {translationViewMode === 'translated' && !isTranslationSkipped && translatedText ? (
        <div
          data-testid="reader-translated-block"
          className={cn(
            'font-sans text-[0.98em] leading-relaxed',
            isDarkMode ? 'text-[#E2E4EC]' : 'text-[#242934]',
          )}
        >
          <MathRichText text={translatedText} />
        </div>
      ) : (
        renderBlockBody(block)
      )}
      {translationViewMode === 'bilingual' && !isTranslationSkipped && translatedText ? (
        <div
          data-testid="reader-bilingual-translation"
          className={cn(
            'mt-2 rounded-xl border-l-2 px-3 py-2 font-sans text-[0.93em] leading-relaxed',
            isDarkMode
              ? 'border-[#A78BFA]/50 bg-white/[0.03] text-[#D7DBE6]'
              : 'border-[#6B46C1]/45 bg-[#6B46C1]/[0.04] text-[#353C4A]',
          )}
        >
          <MathRichText text={translatedText} />
        </div>
      ) : null}
      {translationViewMode !== 'original' && !isTranslationSkipped && !translatedText && isTranslationPending ? (
        <span className={cn('mt-1 inline-block rounded-full px-2 py-0.5 font-sans text-[10px] opacity-65', isDarkMode ? 'bg-white/10' : 'bg-black/5')}>
          正在翻译此段…
        </span>
      ) : null}
      {annotationItems?.map((annotation) => (
        <div
          key={annotation.id}
          className={cn(
            'mt-2 flex items-start gap-2 rounded-2xl border px-3 py-2 text-[12px] leading-5 font-sans',
            annotation.kind === 'highlight'
              ? isDarkMode
                ? 'border-amber-300/25 bg-amber-500/[0.07] text-amber-100'
                : 'border-amber-200 bg-amber-50/80 text-amber-900'
              : annotation.kind === 'note'
                ? isDarkMode
                  ? 'border-[#D6BCFA]/25 bg-[#6B46C1]/[0.10] text-[#E6DBFF]'
                  : 'border-[#E9D5FF] bg-[#F8F4FF]/90 text-[#4C3A78]'
                : isDarkMode
                  ? 'border-sky-300/25 bg-sky-500/[0.08] text-sky-100'
                  : 'border-sky-200 bg-sky-50/80 text-sky-900',
          )}
        >
          <span className="mt-0.5 shrink-0">
            {annotation.kind === 'highlight' ? (
              <Highlighter className="h-3.5 w-3.5" />
            ) : annotation.kind === 'note' ? (
              <PenLine className="h-3.5 w-3.5" />
            ) : (
              <BookmarkPlus className="h-3.5 w-3.5" />
            )}
          </span>
          <div className="min-w-0 flex-1 break-words">
            {annotation.kind === 'recall' ? (
              <details>
                <summary className="cursor-pointer font-medium">先回忆一下 · <MathRichText text={annotation.question} inline compact /></summary>
                {annotation.originalIdea && <div className="break-words"><MathRichText text={annotation.originalIdea} inline compact /></div>}
                <span className="block opacity-75">「{annotation.selectedText}」{annotation.via && ' · ' + annotation.via}</span>
                <div className="my-2 border-l-2 border-current/30 pl-3"><MathRichText text={annotation.note} compact /></div>
                <button type="button" className="text-left font-semibold underline underline-offset-4"
                  onClick={() => annotation.sourceDocId && onRecallJump(annotation.sourceDocId, annotation.note)}>
                  回到原文 · {annotation.sourceTitle || '来源文档'} ↗
                </button>
              </details>
            ) : annotation.kind === 'qa_excerpt' ? (
              <>
                <span className="font-medium">Q：<MathRichText text={annotation.question} inline compact /></span>
                <br />
                <MathRichText text={annotation.note} inline compact />
              </>
            ) : (
              <>
                {annotation.selectedText && (
                  <span className={cn('opacity-80', annotation.kind === 'note' && 'block')}>
                    「{annotation.selectedText}」
                  </span>
                )}
                {annotation.note && <span className="font-medium"><MathRichText text={annotation.note} inline compact /></span>}
              </>
            )}
          </div>
          <button
            type="button"
            aria-label="删除批注"
            onClick={() => onRemoveAnnotation(annotation.id)}
            className={cn(
              'mt-0.5 shrink-0 rounded-full p-0.5 transition-colors',
              isDarkMode ? 'hover:bg-white/10' : 'hover:bg-black/10',
            )}
          >
            <X className="h-3 w-3" />
          </button>
        </div>
      ))}
      <AnimatePresence>
        {shouldShowRagVisibility ? renderRagVisibilityStatus(ragVisibilityStatus) : null}
      </AnimatePresence>
    </motion.div>
  );
}, (previous, next) =>
  previous.block === next.block &&
  previous.isDarkMode === next.isDarkMode &&
  previous.isDeferred === next.isDeferred &&
  previous.isWormholeHit === next.isWormholeHit &&
  previous.shouldShowRagVisibility === next.shouldShowRagVisibility &&
  previous.ragRenderKey === next.ragRenderKey &&
  previous.ragVisibilityStatus === next.ragVisibilityStatus &&
  previous.annotationItems === next.annotationItems &&
  previous.documentImageAssetsVersion === next.documentImageAssetsVersion &&
  previous.onRemoveAnnotation === next.onRemoveAnnotation &&
  previous.translationViewMode === next.translationViewMode &&
  previous.translatedText === next.translatedText &&
  previous.isTranslationPending === next.isTranslationPending &&
  previous.isTranslationSkipped === next.isTranslationSkipped
);

const readerSanitizeSchema = {
  ...defaultSchema,
  tagNames: Array.from(
    new Set([
      ...(defaultSchema.tagNames || []),
      'table',
      'thead',
      'tbody',
      'tfoot',
      'tr',
      'th',
      'td',
      'colgroup',
      'col',
      'img',
      'figure',
      'figcaption',
      'div',
      'span',
      'math',
      'semantics',
      'mrow',
      'mi',
      'mn',
      'mo',
      'msup',
      'msub',
      'msubsup',
      'mfrac',
      'msqrt',
      'mroot',
      'mtable',
      'mtr',
      'mtd',
      'annotation',
    ]),
  ),
  attributes: {
    ...(defaultSchema.attributes || {}),
    div: [
      ...((defaultSchema.attributes && defaultSchema.attributes.div) || []),
      ['className'],
    ],
    span: [
      ...((defaultSchema.attributes && defaultSchema.attributes.span) || []),
      ['className'],
      ['style'],
    ],
    code: [
      ['className', /^language-./, 'math-display', 'math-inline'],
    ],
    table: [
      ...((defaultSchema.attributes && defaultSchema.attributes.table) || []),
      ['className'],
    ],
    img: [
      ...((defaultSchema.attributes && defaultSchema.attributes.img) || []),
      ['src'],
      ['alt'],
      ['title'],
      ['width'],
      ['height'],
      ['loading'],
      ['decoding'],
      ['className'],
    ],
    figure: [
      ...((defaultSchema.attributes && defaultSchema.attributes.figure) || []),
      ['className'],
    ],
    figcaption: [
      ...((defaultSchema.attributes && defaultSchema.attributes.figcaption) || []),
      ['className'],
    ],
    thead: [
      ...((defaultSchema.attributes && defaultSchema.attributes.thead) || []),
      ['className'],
    ],
    tbody: [
      ...((defaultSchema.attributes && defaultSchema.attributes.tbody) || []),
      ['className'],
    ],
    tr: [
      ...((defaultSchema.attributes && defaultSchema.attributes.tr) || []),
      ['className'],
    ],
    th: [
      ...((defaultSchema.attributes && defaultSchema.attributes.th) || []),
      ['className'],
      ['colSpan'],
      ['rowSpan'],
      ['align'],
    ],
    td: [
      ...((defaultSchema.attributes && defaultSchema.attributes.td) || []),
      ['className'],
      ['colSpan'],
      ['rowSpan'],
      ['align'],
    ],
    col: [
      ...((defaultSchema.attributes && defaultSchema.attributes.col) || []),
      ['span'],
      ['width'],
    ],
    math: [['xmlns']],
    annotation: [['encoding']],
    '*': [
      ...((defaultSchema.attributes && defaultSchema.attributes['*']) || []),
      ['className'],
    ],
  },
};

const HIGHLIGHT_STOPWORDS = new Set([
  '用户',
  '系统',
  '内容',
  '方法',
  '结果',
  '能力',
  '场景',
  '流程',
  '方式',
  '问题',
  '方案',
]);

const normalizeForMatch = (text: string): string =>
  text
    .replace(/[，。！？；：、“”‘’（）《》【】,.!?;:()\[\]\-]/g, '')
    .replace(/\s+/g, '');

const buildReaderBlocks = (
  raw: string,
  readingTitle: string,
  fallbackParagraphs: string[] = FALLBACK_PARAGRAPHS,
): ReaderBlock[] => {
  const normalized = raw.replace(/\r\n/g, '\n').trim();
  const sourceSegments = normalized
    ? splitMarkdownBlockSegments(normalized)
    : fallbackParagraphs;

  const parsedBlocks = sourceSegments.map((segment) => {
    const lines = segment.split('\n').map((line) => line.trimEnd());
    const firstLine = lines[0]?.trim() || '';
    const plainText = stripMarkdownSyntax(segment);

    let kind: ReaderBlockKind = 'paragraph';
    let level: number | undefined;
    let items: string[] | undefined;

    if (/^#{1,6}\s+/.test(firstLine)) {
      kind = 'heading';
      level = firstLine.match(/^#+/)?.[0].length || 1;
    } else if (lines.length > 1 && lines.every((line) => /^\s*[-*+]\s+/.test(line))) {
      kind = 'unordered-list';
      items = lines.map((line) => line.replace(/^\s*[-*+]\s+/, '').trim()).filter(Boolean);
    } else if (lines.length > 1 && lines.every((line) => /^\s*\d+\.\s+/.test(line))) {
      kind = 'ordered-list';
      items = lines.map((line) => line.replace(/^\s*\d+\.\s+/, '').trim()).filter(Boolean);
    } else if (lines.every((line) => /^\s*>/.test(line))) {
      kind = 'blockquote';
    } else if (segment.startsWith('```') && segment.endsWith('```')) {
      kind = 'code';
    } else if (lines.length >= 2 && lines[0].includes('|') && /^\s*\|?[-:\s|]+\|?\s*$/.test(lines[1])) {
      kind = 'table';
    }

    return {
      kind,
      markdown: segment,
      plainText,
      level,
      items,
    };
  });

  const normalizedTitle = normalizeForMatch(readingTitle);
  const blocksWithoutTitle =
    parsedBlocks.length > 1 &&
    parsedBlocks[0].kind === 'heading' &&
    normalizeForMatch(parsedBlocks[0].plainText) === normalizedTitle
      ? parsedBlocks.slice(1)
      : parsedBlocks;
  const stableIds = buildStableParagraphIds(
    blocksWithoutTitle.map((block) => block.plainText || block.markdown),
  );

  return blocksWithoutTitle.map((block, index) => ({
    ...block,
    id: stableIds[index],
    legacyId: paragraphIdFromIndex(index),
  })) satisfies ReaderBlock[];
};

const findEarliestInlineMatch = (text: string) => {
  const patterns = [
    { type: 'link', regex: /\[([^\]]+)\]\(([^)]+)\)/ },
    { type: 'bold', regex: /\*\*([^*]+)\*\*|__([^_]+)__/ },
    { type: 'italic', regex: /\*([^*]+)\*|_([^_]+)_/ },
    { type: 'code', regex: /`([^`]+)`/ },
  ] as const;

  let earliest: {
    type: 'link' | 'bold' | 'italic' | 'code';
    index: number;
    match: RegExpExecArray;
  } | null = null;

  for (const pattern of patterns) {
    const match = pattern.regex.exec(text);
    if (!match || match.index < 0) {
      continue;
    }
    if (!earliest || match.index < earliest.index) {
      earliest = { type: pattern.type, index: match.index, match };
    }
  }

  return earliest;
};

const renderInlineMarkdown = (text: string, keyPrefix: string): ReactNode[] => {
  const earliest = findEarliestInlineMatch(text);
  if (!earliest) {
    return [text];
  }

  const { type, index, match } = earliest;
  const full = match[0];
  const before = text.slice(0, index);
  const after = text.slice(index + full.length);
  const nodes: ReactNode[] = [];

  if (before) {
    nodes.push(...renderInlineMarkdown(before, `${keyPrefix}-b`));
  }

  if (type === 'link') {
    const safeHref = sanitizeExternalHref(match[2]);
    nodes.push(
      safeHref ? (
        <a
          key={`${keyPrefix}-link-${index}`}
          href={safeHref}
          target="_blank"
          rel="noreferrer"
          className="text-[#6B46C1] underline decoration-[#8A8BE8]/70 underline-offset-4"
        >
          {match[1]}
        </a>
      ) : (
        <span key={`${keyPrefix}-link-${index}`}>{match[1]}</span>
      ),
    );
  } else if (type === 'bold') {
    nodes.push(
      <strong key={`${keyPrefix}-strong-${index}`} className="font-semibold text-inherit">
        {renderInlineMarkdown(match[1] || match[2] || '', `${keyPrefix}-strong-inner`)}
      </strong>,
    );
  } else if (type === 'italic') {
    nodes.push(
      <em key={`${keyPrefix}-italic-${index}`} className="italic text-inherit">
        {renderInlineMarkdown(match[1] || match[2] || '', `${keyPrefix}-italic-inner`)}
      </em>,
    );
  } else if (type === 'code') {
    nodes.push(
      <code
        key={`${keyPrefix}-code-${index}`}
        className="rounded-md bg-black/8 px-1.5 py-0.5 font-mono text-[0.92em] dark:bg-white/8"
      >
        {match[1] || ''}
      </code>,
    );
  }

  if (after) {
    nodes.push(...renderInlineMarkdown(after, `${keyPrefix}-a`));
  }

  return nodes;
};

const hasComplexInlineMarkdown = (text: string): boolean =>
  /!\[[^\]]*\]\(([^)]+)\)|\[[^\]]+\]\(([^)]+)\)|\*\*|__|`|\$\$?[^$]+\$\$?|(?<!\*)\*(?!\*)|(?<!_)_(?!_)|~~|^\s*[-*+]\s+\[[ xX]\]/m.test(text);

const hasRawHtml = (text: string): boolean => /<\/?[a-z][\s\S]*?>/i.test(text);

const shouldUseRichMarkdown = (text: string, normalizedText: string): boolean =>
  normalizedText !== text ||
  hasComplexInlineMarkdown(text) ||
  hasRawHtml(text) ||
  /[|]|\\\(|\\\[|\\begin\{/.test(text);

const pickHighlightPhrase = (paragraph: string, hitContent: string): string | null => {
  const source = hitContent.replace(/\s+/g, ' ').trim();
  if (!source) {
    return null;
  }

  const cnCandidates = source.match(/[\u4e00-\u9fff]{3,16}/g) || [];
  const enCandidates = source.match(/[a-zA-Z][a-zA-Z0-9\-\s]{3,20}/g) || [];
  const candidates = [...cnCandidates, ...enCandidates]
    .map((item) => item.trim())
    .filter((item) => item.length >= 4)
    .filter((item) => !HIGHLIGHT_STOPWORDS.has(item))
    .filter(Boolean)
    .sort((a, b) => b.length - a.length);

  for (const candidate of candidates) {
    // Keep highlight conservative: only show when overlap is explicit enough.
    if (paragraph.includes(candidate) && candidate.length >= 4) {
      return candidate;
    }
  }

  // Fallback: longest explicit common phrase (still exact, min length 4)
  const normalizedParagraph = normalizeForMatch(paragraph);
  const normalizedSource = normalizeForMatch(source);
  const maxLen = Math.min(14, normalizedSource.length);
  for (let len = maxLen; len >= 4; len -= 1) {
    for (let i = 0; i + len <= normalizedSource.length; i += 1) {
      const piece = normalizedSource.slice(i, i + len);
      if (HIGHLIGHT_STOPWORDS.has(piece)) {
        continue;
      }
      if (normalizedParagraph.includes(piece) && paragraph.includes(piece)) {
        return piece;
      }
    }
  }
  return null;
};

const resolveRagDebugHighlight = (
  paragraphText: string,
  hits: RagInlineHit[],
  options?: { loading?: boolean; error?: string | null },
): Pick<ReaderRagDebugInfo, 'highlightPhrase' | 'noHighlightReason'> => {
  if (options?.loading) {
    return {
      highlightPhrase: null,
      noHighlightReason: 'RAG 请求仍在等待中，暂不渲染波浪线',
    };
  }
  if (options?.error) {
    return {
      highlightPhrase: null,
      noHighlightReason: `RAG 状态为错误：${options.error}`,
    };
  }
  if (hits.length === 0) {
    return {
      highlightPhrase: null,
      noHighlightReason: '当前没有可展示的 RAG 命中',
    };
  }

  for (const hit of hits) {
    const phrase = pickHighlightPhrase(paragraphText, hit.content);
    if (phrase) {
      return {
        highlightPhrase: phrase,
        noHighlightReason: null,
      };
    }
  }

  return {
    highlightPhrase: null,
    noHighlightReason: '命中内容与当前段落没有形成可高亮的连续短语',
  };
};

const PODCAST_RESUME_RESTART_THRESHOLD_SEC = 2;

const buildFallbackTranscript = (theme: string): TranscriptItem[] => [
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

const buildTranscriptFromScript = (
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

const buildTranscriptFromAnchors = (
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

export default function Reader({
  onNavigate,
  onBack,
}: {
  onNavigate: (view: AppView) => void;
  onBack: () => void;
}) {
  // Reset after React captures the outgoing page, before restoring a reading target.
  useLayoutEffect(() => {
    window.scrollTo(0, 0);
  }, []);

  const {
    theme,
    toggleTheme,
    isInsightOpen,
    currentInsight,
    openInsight,
    closeInsight,
    isPlaying,
    togglePlay,
    currentTime,
    duration,
    audioUrl,
    currentAudioKind,
    currentAudioDocumentId,
    currentDocumentPodcastId,
    currentMindSyncArchiveId,
    currentReadingDocument,
    isReaderQaOpen,
    setReaderQaOpen,
    readerQaHistoryByDocId,
    appendReaderQaHistory,
    pendingWormholeTarget,
    clearPendingWormholeTarget,
    setPendingWormholeTarget,
    setCurrentReadingDocument,
    documents,
    findDocumentById,
    ensureDocumentDetail,
    pausePlayback,
    clearAudio,
    setAudioData,
    seekTo,
    readingPreferences,
    updateReadingPreferences,
    readerQaPreferences,
    ttsPreferences,
  } = useAppStore();
  const isDarkMode = theme === 'dark';
  const moreTools = useRef<HTMLDialogElement>(null);
  const [isTypographyOpen, setIsTypographyOpen] = useState(false);
  const insightTriggerRef = useRef<HTMLElement | null>(null);
  const [insightAnchor, setInsightAnchor] = useState<DOMRect | null>(null);
  useEffect(() => {
    if (!isInsightOpen) return;
    const update = () => setInsightAnchor(insightTriggerRef.current?.getBoundingClientRect() ?? null);
    window.addEventListener('resize', update);
    return () => window.removeEventListener('resize', update);
  }, [isInsightOpen]);

  const [isOutlineOpen, setIsOutlineOpen] = useState(() => classic && window.matchMedia('(min-width: 1000px) and (orientation: landscape)').matches);
  const [sourceJumpNotice, setSourceJumpNotice] = useState<string | null>(null);
  const sourceJumpNoticeTimerRef = useRef<number | null>(null);
  const [annotations, setAnnotations] = useState<ReaderAnnotation[]>([]);
  const [pendingSelection, setPendingSelection] = useState<{
    paragraphId: string;
    text: string;
  } | null>(null);
  const [isRecallOpen, setRecallOpen] = useState(false);
  const [isNoteInputOpen, setIsNoteInputOpen] = useState(false);
  const [noteDraft, setNoteDraft] = useState('');

  useEffect(() => {
    return () => {
      if (sourceJumpNoticeTimerRef.current !== null) {
        window.clearTimeout(sourceJumpNoticeTimerRef.current);
      }
    };
  }, []);
  const fontSize = readingPreferences.fontSize;
  const setFontSize = (value: number) => updateReadingPreferences({ fontSize: value });
  const [ragHits, setRagHits] = useState<RagInlineHit[]>([]);
  const [ragLoading, setRagLoading] = useState(false);
  const [ragError, setRagError] = useState<string | null>(null);
  const [ragTrace, setRagTrace] = useState<RagRetrievalTrace | null>(null);
  const [activeParagraphId, setActiveParagraphId] = useState<string | null>(null);
  const [ragDebugOpen, setRagDebugOpen] = useState(false);
  const [ragDebugInfo, setRagDebugInfo] = useState<ReaderRagDebugInfo>({
    stage: 'idle',
    activeParagraphId: null,
    paragraphPreview: '',
    localVectorChunks: 0,
    localHits: 0,
    cloudHits: null,
    displayedHits: 0,
    hitSource: null,
    loading: false,
    error: null,
    cloudStatus: 'idle',
    highlightPhrase: null,
    noHighlightReason: '尚未触发段落 RAG',
    preserveReason: null,
    updatedAt: '',
  });
  const [podcastModalOpen, setPodcastModalOpen] = useState(false);
  const [podcastModalTitle, setPodcastModalTitle] = useState('生成本篇伴读播客');
  const podcastDescription = describePodcast(ttsPreferences.hostA, ttsPreferences.hostB);
  const [podcastModalMessage, setPodcastModalMessage] = useState(podcastDescription);
  const [podcastModalCanGenerate, setPodcastModalCanGenerate] = useState(true);
  const [isPodcastLoading, setIsPodcastLoading] = useState(false);
  const [wormholeParagraphId, setWormholeParagraphId] = useState<string | null>(null);
  const [qaQuestion, setQaQuestion] = useState('');
  const [qaLoading, setQaLoading] = useState(false);
  const [qaError, setQaError] = useState<string | null>(null);
  const [qaStreamingItem, setQaStreamingItem] = useState<ReaderQaHistoryItem | null>(null);
  const [qaScope, setQaScope] = useState<ReaderQaScope>('library');
  const [qaTier, setQaTier] = useState<ReaderQaTier>('auto');
  const [readingModePref, setReadingModePref] = useState<ReadingMode>(() =>
    loadReadingModePreference(getOrCreateDeviceUUID()),
  );
  const [layoutMode, setLayoutMode] = useState<ReaderLayoutMode>('markdown');
  const [textFoldLevel, setTextFoldLevel] = useState<TextFoldLevel>('l3_full');
  const [translationViewMode, setTranslationViewMode] = useState<TranslationViewMode>('original');
  const [translationTargetLang, setTranslationTargetLang] = useState<TargetLang>('zh-CN');
  const [translationsByAnchor, setTranslationsByAnchor] = useState<Record<string, TranslationItem>>({});
  const [translationStatus, setTranslationStatus] = useState<ReaderTranslationStatus>('idle');
  const [translationError, setTranslationError] = useState<string | null>(null);
  const [translationRetryNonce, setTranslationRetryNonce] = useState(0);
  const translationAbortRef = useRef<AbortController | null>(null);
  const translationRunSeqRef = useRef(0);
  const [purposeSaving, setPurposeSaving] = useState(false);
  const [dismissedSkyKeys, setDismissedSkyKeys] = useState<Set<string>>(() => new Set());
  const skyRagCacheRef = useRef<Map<string, ReaderRagDisplayState>>(new Map());
  const [effectiveOpenMode, setEffectiveOpenMode] = useState<OpenMode>(() => getActiveTempReadingOpenMode());
  const effectiveReadingMode = resolveEffectiveReadingMode(readingModePref, effectiveOpenMode);
  const effectiveOpenModeRef = useRef<OpenMode>(effectiveOpenMode);
  const effectiveReadingModeRef = useRef<ReadingMode>(effectiveReadingMode);
  useEffect(() => {
    effectiveOpenModeRef.current = effectiveOpenMode;
    effectiveReadingModeRef.current = effectiveReadingMode;
  }, [effectiveOpenMode, effectiveReadingMode]);
  useEffect(() => subscribeActiveTempReadingOpenMode(setEffectiveOpenMode), []);
  useEffect(() => {
    setOutboundPolicyState({ readingMode: effectiveReadingMode });
  }, [effectiveReadingMode]);
  const readerFiling = useMemo<Filing>(() => {
    try {
      return loadFiling(`pagesail.folders.v1:${getOrCreateDeviceUUID()}`, { folders: [], locations: {} });
    } catch {
      return { folders: [], locations: {} };
    }
  }, [documents.length]);
  const readerTitleByDocId = useMemo(
    () => new Map(documents.map((doc) => [doc.id, formatReadableDocumentTitle(doc.title)])),
    [documents],
  );
  const [ragFeedbackByParagraphId, setRagFeedbackByParagraphId] = useState<Record<string, RagUserFeedbackValue>>({});
  const [qaFeedbackById, setQaFeedbackById] = useState<Record<string, RagUserFeedbackValue>>({});
  const [webImportFeedback, setWebImportFeedback] = useState<RagUserFeedbackValue | undefined>();
  const [feedbackNotice, setFeedbackNotice] = useState<string | null>(null);
  const currentReaderQaHistory = currentReadingDocument?.id
    ? (readerQaHistoryByDocId[currentReadingDocument.id] ?? [])
    : [];
  const [isVoiceSummaryExpanded, setIsVoiceSummaryExpanded] = useState(false);
  const ragTriggerStateRef = useRef(createReaderRagTriggerState());
  const ragCloudAbortControllerRef = useRef<AbortController | null>(null);
  const wormholeTimerRef = useRef<number | null>(null);
  const wormholeAnimationFrameRef = useRef<number | null>(null);
  const feedbackNoticeTimerRef = useRef<number | null>(null);
  const currentReadingDocumentId = currentReadingDocument?.id;
  const qaAbortRef = useRef<AbortController | null>(null);
  const qaRequestSeqRef = useRef(0);
  const activeReadingDocIdRef = useRef(currentReadingDocumentId);
  activeReadingDocIdRef.current = currentReadingDocumentId;
  useEffect(() => {
    setTranslationViewMode('original');
  }, [currentReadingDocumentId]);
  useEffect(() => {
    qaAbortRef.current?.abort();
    qaAbortRef.current = null;
    qaRequestSeqRef.current += 1;
    setQaLoading(false);
    setQaStreamingItem(null);
    setQaError('');
    return () => {
      qaAbortRef.current?.abort();
      qaAbortRef.current = null;
      qaRequestSeqRef.current += 1;
    };
  }, [currentReadingDocumentId]);

  useEffect(() => () => {
    qaAbortRef.current?.abort();
    qaAbortRef.current = null;
    qaRequestSeqRef.current += 1;
  }, []);
  const podcastLookup = useRef<AbortController | null>(null);
  const [checkingPodcast, setCheckingPodcast] = useState(false);

  useEffect(() => {
    setCheckingPodcast(false);
    setPodcastModalOpen(false);
    setLayoutMode('markdown');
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

  const activeParagraphIdRef = useRef<string | null>(null);
  const focusScanFrameRef = useRef<number | null>(null);
  const paragraphNodesRef = useRef<Map<string, HTMLElement>>(new Map());
  const visibleParagraphIdsRef = useRef<Set<string>>(new Set());
  const progressiveLoadSentinelRef = useRef<HTMLDivElement | null>(null);
  const readingTitle = currentReadingDocument
    ? formatReadableDocumentTitle(currentReadingDocument.title, currentReadingDocument.source_url)
    : FALLBACK_TITLE;
  const webSourceUrl =
    currentReadingDocument?.document_type === 'link' && isHttpSourceUrl(currentReadingDocument.source_url)
      ? currentReadingDocument.source_url.trim()
      : null;
  const degradedNotice = useMemo(
    () => resolveDegradedNotice(currentReadingDocument),
    [currentReadingDocument],
  );
  const parsedVoiceNote = useMemo(
    () =>
      currentReadingDocument?.document_type === 'voice_note'
        ? parseVoiceNoteContent(currentReadingDocument.raw_content || '')
        : null,
    [currentReadingDocument?.document_type, currentReadingDocument?.raw_content],
  );
  const readerReadBlockReason = getDocumentReadBlockReason(currentReadingDocument);

  useEffect(() => {
    setWebImportFeedback(undefined);
  }, [currentReadingDocumentId]);

  useEffect(() => {
    activeParagraphIdRef.current = activeParagraphId;
  }, [activeParagraphId]);

  useEffect(() => {
    return () => {
      if (feedbackNoticeTimerRef.current !== null) {
        window.clearTimeout(feedbackNoticeTimerRef.current);
      }
    };
  }, []);

  const showFeedbackNotice = (feedback: RagUserFeedbackValue) => {
    setFeedbackNotice(
      feedback === 'helpful'
        ? '已记录“有帮助”，感谢你的反馈。'
        : '已记录“不准确”，后续可用于回归改进。',
    );
    if (feedbackNoticeTimerRef.current !== null) {
      window.clearTimeout(feedbackNoticeTimerRef.current);
    }
    feedbackNoticeTimerRef.current = window.setTimeout(() => setFeedbackNotice(null), 2400);
  };
  const readingSourceContent = readerReadBlockReason
    ? ''
    : currentReadingDocument?.document_type === 'voice_note'
      ? parsedVoiceNote?.transcript || ''
      : currentReadingDocument?.raw_content || '';
  const readingFallbackParagraphs = !currentReadingDocument
    ? FALLBACK_PARAGRAPHS
    : currentReadingDocument.document_type === 'voice_note'
      ? VOICE_NOTE_EMPTY_PARAGRAPHS
      : NO_PARAGRAPHS;
  const bookmarkUrl = useMemo(() =>
    !webSourceUrl && readingSourceContent.length <= 2000 ? sharedUrl(readingSourceContent) : null,
    [webSourceUrl, readingSourceContent]);
  const readingBlocks = useMemo(
    () => buildReaderBlocks(readingSourceContent, readingTitle, readingFallbackParagraphs),
    [readingFallbackParagraphs, readingSourceContent, readingTitle],
  );
  const readingParagraphIds = useMemo(
    () => readingBlocks.map((block) => block.id),
    [readingBlocks],
  );
  const readingParagraphs = useMemo(
    () => readingBlocks.map((block) => block.plainText || block.markdown),
    [readingBlocks],
  );
  const readingTextByParagraphId = useMemo(
    () => new Map(readingBlocks.map((block) => [block.id, block.plainText || block.markdown] as const)),
    [readingBlocks],
  );
  const outlineItems = useMemo(() => buildReaderOutline(readingBlocks), [readingBlocks]);
  const renderDocumentKey = currentReadingDocumentId || '__reader-empty__';
  const [renderState, setRenderState] = useState(() => ({
    documentKey: renderDocumentKey,
    limit: getInitialReaderRenderLimit(readingBlocks.length),
  }));
  const renderedBlockLimit =
    renderState.documentKey === renderDocumentKey
      ? renderState.limit
      : getInitialReaderRenderLimit(readingBlocks.length);
  const updateRenderedBlockLimit = useCallback(
    (updater: (current: number) => number) => {
      setRenderState((current) => {
        const baseLimit =
          current.documentKey === renderDocumentKey
            ? current.limit
            : getInitialReaderRenderLimit(readingBlocks.length);
        const limit = updater(baseLimit);
        if (current.documentKey === renderDocumentKey && current.limit === limit) return current;
        return { documentKey: renderDocumentKey, limit };
      });
    },
    [readingBlocks.length, renderDocumentKey],
  );
  const isProgressiveReaderRenderEnabled = shouldUseProgressiveReaderRender(readingBlocks.length);
  const isProgressiveReaderRenderComplete = isReaderRenderComplete(renderedBlockLimit, readingBlocks.length);
  const renderedReadingBlocks = useMemo(
    () => readingBlocks.slice(0, Math.min(readingBlocks.length, renderedBlockLimit)),
    [readingBlocks, renderedBlockLimit],
  );

  useEffect(() => {
    setRenderState({
      documentKey: renderDocumentKey,
      limit: getInitialReaderRenderLimit(readingBlocks.length),
    });
  }, [readingBlocks.length, renderDocumentKey]);

  const findReaderParagraphNode = (paragraphId: string): HTMLElement | null => {
    const escaped = paragraphId.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    return (
      document.querySelector<HTMLElement>(`[data-rag-paragraph="${escaped}"]`) ||
      document.querySelector<HTMLElement>(`[data-rag-legacy-paragraph="${escaped}"]`)
    );
  };

  const resolveParagraphRenderIndex = (paragraphId: string): number => {
    const stableIndex = readingBlocks.findIndex((block) => block.id === paragraphId);
    if (stableIndex >= 0) {
      return stableIndex;
    }
    const legacyIndex = paragraphIndexFromId(paragraphId);
    if (legacyIndex === null || legacyIndex < 0 || legacyIndex >= readingBlocks.length) {
      return -1;
    }
    return legacyIndex;
  };

  const ensureReaderBlockIndexRendered = (targetIndex: number): boolean => {
    if (targetIndex < 0 || targetIndex >= readingBlocks.length) {
      return false;
    }
    updateRenderedBlockLimit((current) =>
      expandReaderRenderLimitForIndex(current, readingBlocks.length, targetIndex),
    );
    return true;
  };

  const scrollReaderParagraphNodeIntoView = (paragraphId: string, block: ScrollLogicalPosition = 'start'): boolean => {
    const targetNode = findReaderParagraphNode(paragraphId);
    if (!targetNode) {
      return false;
    }
    if (block === 'start') {
      const headerBottom = document.querySelector('.reader-bar')?.getBoundingClientRect().bottom ?? 64;
      window.scrollTo({ top: window.scrollY + targetNode.getBoundingClientRect().top - headerBottom - 12, behavior: 'smooth' });
    } else {
      targetNode.scrollIntoView({ behavior: 'smooth', block });
    }
    setWormholeParagraphId(paragraphId);
    if (wormholeTimerRef.current) {
      window.clearTimeout(wormholeTimerRef.current);
    }
    wormholeTimerRef.current = window.setTimeout(() => {
      setWormholeParagraphId((current) => (current === paragraphId ? null : current));
    }, 2200);
    return true;
  };

  const scrollToReaderParagraph = (paragraphId: string): boolean => {
    if (scrollReaderParagraphNodeIntoView(paragraphId)) {
      return true;
    }
    const targetIndex = resolveParagraphRenderIndex(paragraphId);
    if (!ensureReaderBlockIndexRendered(targetIndex)) {
      return false;
    }
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => {
        scrollReaderParagraphNodeIntoView(paragraphId);
      });
    });
    return true;
  };

  const [outlineIndex, setOutlineIndex] = useState(0);
  const readerColumn = useRef<HTMLDivElement>(null);
  const pendingOutlineParagraphRef = useRef<string | null>(null);
  const columnPanel = isReaderQaOpen ? 'qa' : isOutlineOpen ? 'outline' : 'none';

  // Track the line below the toolbar separately from the paragraph used for AI suggestions.
  useLayoutEffect(() => {
    const column = readerColumn.current;
    if (!column) return;
    const nodes = Array.from(column.querySelectorAll<HTMLElement>('[data-rag-paragraph]'));
    if (!nodes.length) return;
    const reader = column.closest<HTMLElement>('.reader-page');
    let width = window.innerWidth;
    let height = window.innerHeight;
    let tailSpace = 0;
    let frame = 0;
    let adjusting = false;
    let index = 0;
    let offset = 0;
    let atEnd = false;
    const capture = () => {
      if (adjusting || reader?.dataset.leaving || width !== window.innerWidth || height !== window.innerHeight) return;
      const guide = (document.querySelector('.reader-bar')?.getBoundingClientRect().bottom ?? 64) + 16;
      let low = 0;
      let high = nodes.length;
      while (low < high) {
        const middle = (low + high) >>> 1;
        if (nodes[middle].getBoundingClientRect().top <= guide) low = middle + 1;
        else high = middle;
      }
      index = Math.max(0, low - 1);
      offset = nodes[index].getBoundingClientRect().top;
      const remaining = document.documentElement.scrollHeight - window.innerHeight - window.scrollY;
      if (tailSpace && remaining > tailSpace + 3) {
        tailSpace = 0;
        column.style.removeProperty('padding-bottom');
      }
      atEnd = window.scrollY > 0 && remaining <= (tailSpace ? 1 : 3);
      setOutlineIndex(atEnd ? nodes.length - 1 : index);
    };
    const main = column.querySelector('main');
    if (!main) return;
    let mainLeft = main.getBoundingClientRect().left;
    let translation: Animation | undefined;
    const settle = (duringResize: boolean) => {
      cancelAnimationFrame(frame);
      adjusting = true;
      width = window.innerWidth;
      height = window.innerHeight;
      const until = performance.now() + (duringResize ? 250 : 0);
      const restore = () => {
        const naturalEnd = document.documentElement.scrollHeight - tailSpace - window.innerHeight;
        const target = window.scrollY + nodes[index].getBoundingClientRect().top - offset;
        // A taller viewport can clamp the scroll position before the anchored paragraph reaches
        // the toolbar. Reserve just the missing space until the user scrolls back into the text.
        const required = !atEnd && target > naturalEnd ? Math.ceil(target - naturalEnd) + 4 : 0;
        if (required !== tailSpace) {
          tailSpace = required;
          column.style.paddingBottom = required ? required + 'px' : '';
        }
        window.scrollTo(0, atEnd ? document.documentElement.scrollHeight : target);
        if (performance.now() < until) frame = requestAnimationFrame(restore);
        else { adjusting = false; capture(); }
      };
      restore();
    };
    const resize = () => { if (width !== window.innerWidth || height !== window.innerHeight) {
      translation?.cancel();
      mainLeft = main.getBoundingClientRect().left;
      settle(true);
    } };
    const interrupt = () => { cancelAnimationFrame(frame); adjusting = false; capture(); };
    const panelObserver = new MutationObserver(() => {
      const shift = new DOMMatrixReadOnly(getComputedStyle(main).transform === 'none' ? undefined : getComputedStyle(main).transform).m41;
      translation?.cancel();
      const nextLeft = main.getBoundingClientRect().left;
      const distance = mainLeft + shift - nextLeft;
      mainLeft = nextLeft;
      if (!window.matchMedia('(min-width: 1000px) and (orientation: landscape)').matches) return;
      settle(false);
      if (distance && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
        translation = main.animate(
          [{ transform: `translateX(${distance}px)` }, { transform: 'translateX(0)' }],
          { duration: 210, easing: 'cubic-bezier(.2,.7,.25,1)' },
        );
      }
    });
    panelObserver.observe(column, { attributes: true, attributeFilter: ['data-panel'] });
    capture();
    window.addEventListener('scroll', capture, { passive: true });
    window.addEventListener('resize', resize);
    window.addEventListener('pointerdown', interrupt);
    window.addEventListener('wheel', interrupt, { passive: true });
    return () => {
      cancelAnimationFrame(frame);
      translation?.cancel();
      panelObserver.disconnect();
      column.style.removeProperty('padding-bottom');
      window.removeEventListener('scroll', capture);
      window.removeEventListener('resize', resize);
      window.removeEventListener('pointerdown', interrupt);
      window.removeEventListener('wheel', interrupt);
    };
  }, [layoutMode, textFoldLevel, readingBlocks, renderedBlockLimit]);

  const jumpToOutlineParagraph = (paragraphId: string) => {
    if (textFoldLevel !== 'l3_full') {
      pendingOutlineParagraphRef.current = paragraphId;
      setTextFoldLevel('l3_full');
      return;
    }
    scrollToReaderParagraph(paragraphId);
  };

  useEffect(() => {
    const paragraphId = pendingOutlineParagraphRef.current;
    if (!paragraphId || textFoldLevel !== 'l3_full' || readingBlocks.length === 0) return;
    pendingOutlineParagraphRef.current = null;
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => {
        scrollToReaderParagraph(paragraphId);
      });
    });
  }, [readingBlocks, scrollToReaderParagraph, textFoldLevel]);

  const showSourceJumpNotice = (message: string) => {
    setSourceJumpNotice(message);
    if (sourceJumpNoticeTimerRef.current) {
      window.clearTimeout(sourceJumpNoticeTimerRef.current);
    }
    sourceJumpNoticeTimerRef.current = window.setTimeout(() => {
      setSourceJumpNotice(null);
    }, 2600);
  };

  // F-Q2 来源回跳：当前文按段落锚点回滚；跨文档按本机缓存打开并尽力定位，无正文给说明。
  const handleJumpToCurrentDocParagraph = (paragraphId: string | null | undefined) => {
    if (!paragraphId) {
      showSourceJumpNotice('该来源未携带段落锚点，无法回跳');
      return;
    }
    setReaderQaOpen(false);
    if (!scrollToReaderParagraph(paragraphId)) {
      showSourceJumpNotice('未找到来源段落，文章内容可能已更新');
    }
  };

  const handleOpenRagSourceDoc = async (docId: string, snippet: string | null | undefined) => {
    if (currentReadingDocument?.id === docId) {
      const index = resolveParagraphIndexByContent(readingParagraphs, snippet);
      setReaderQaOpen(false);
      closeInsight();
      const targetParagraphId =
        index !== null ? readingBlocks[index]?.id || paragraphIdFromIndex(index) : null;
      if (!targetParagraphId || !scrollToReaderParagraph(targetParagraphId)) {
        showSourceJumpNotice('该片段来自本文，但未能精确定位到段落');
      }
      return;
    }
    const targetDoc = findDocumentById(docId);
    if (!targetDoc) {
      showSourceJumpNotice('该来源文章不在本机，联网同步文档列表后才能打开');
      return;
    }
    const detailedDoc = await ensureDocumentDetail(targetDoc);
    if (!detailedDoc || !detailedDoc.raw_content?.trim()) {
      showSourceJumpNotice('该来源文章正文暂未同步，请联网后再试');
      return;
    }
    const targetSourceContent =
      detailedDoc.document_type === 'voice_note'
        ? parseVoiceNoteContent(detailedDoc.raw_content || '')?.transcript || ''
        : detailedDoc.raw_content;
    const targetBlocks = buildReaderBlocks(
      targetSourceContent,
      detailedDoc.title?.trim() || FALLBACK_TITLE,
    );
    const index = resolveParagraphIndexByContent(
      targetBlocks.map((block) => block.plainText || block.markdown),
      snippet,
    );
    setReaderQaOpen(false);
    closeInsight();
    setCurrentReadingDocument(detailedDoc);
    if (index !== null) {
      setPendingWormholeTarget({
        docId,
        paragraphIndex: index,
        paragraphId: targetBlocks[index]?.id || paragraphIdFromIndex(index),
        paragraphPreview: targetBlocks[index]?.plainText || targetBlocks[index]?.markdown || snippet || '',
        triggeredAt: Date.now(),
      });
    }
  };

  useEffect(() => {
    if (currentReadingDocumentId) {
      void ensureLocalVectorStoreHydrated().then(() => {
        markVectorDocAccessed(currentReadingDocumentId);
      }).catch(() => {
        // Access marking is best-effort; hydration failure should not block reading.
      });
    }
  }, [currentReadingDocumentId]);

  // C-Q4 继续阅读：进入文档先落一条记录，之后每 10 秒累计一次本机阅读时长（页面不可见时不计）。
  useEffect(() => {
    if (!currentReadingDocumentId) {
      return;
    }
    upsertReadingProgress({
      docId: currentReadingDocumentId,
      title: readingTitle,
      totalParagraphs: readingBlocks.length,
    });
    const TICK_SECONDS = 10;
    const timer = window.setInterval(() => {
      if (typeof document === 'undefined' || document.visibilityState === 'visible') {
        upsertReadingProgress({
          docId: currentReadingDocumentId,
          addReadSeconds: TICK_SECONDS,
        });
      }
    }, TICK_SECONDS * 1000);
    return () => window.clearInterval(timer);
    // readingTitle/readingBlocks 变化无需重置计时器，记录会随段落位置更新刷新。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentReadingDocumentId]);

  const readingPositionTimerRef = useRef<number | null>(null);
  const pendingReadingPositionRef = useRef<{
    docId: string;
    title: string;
    paragraphId: string | null;
    paragraphIndex: number;
    paragraphPreview: string;
    totalParagraphs: number;
  } | null>(null);
  const lastWrittenParagraphIndexRef = useRef<number>(-1);
  const lastWrittenProgressDocIdRef = useRef<string | null>(null);

  // 立即落盘待写的阅读位置（计时器到点 / 换文档 / 卸载时调用），保证防抖不丢最后一次位置。
  const flushReadingPosition = useCallback(() => {
    if (readingPositionTimerRef.current !== null) {
      window.clearTimeout(readingPositionTimerRef.current);
      readingPositionTimerRef.current = null;
    }
    const pending = pendingReadingPositionRef.current;
    if (!pending) {
      return;
    }
    pendingReadingPositionRef.current = null;
    lastWrittenParagraphIndexRef.current = pending.paragraphIndex;
    upsertReadingProgress(pending);
  }, []);

  useEffect(() => {
    const index = outlineIndex;
    if (!currentReadingDocumentId || !readingBlocks[index]) {
      return;
    }
    // 切换文档时重置“已写 index”基线，避免与上一篇段号撞号被误去重。
    if (lastWrittenProgressDocIdRef.current !== currentReadingDocumentId) {
      lastWrittenProgressDocIdRef.current = currentReadingDocumentId;
      lastWrittenParagraphIndexRef.current = -1;
    }
    // 仅在段落 index 实际变化时安排写入（过滤同段 re-render），并对写盘做防抖：
    // 快速滚动时合并为停顿后单次写，避免每段同步写 localStorage 掉帧。
    if (
      index === lastWrittenParagraphIndexRef.current &&
      pendingReadingPositionRef.current === null
    ) {
      return;
    }
    pendingReadingPositionRef.current = {
      docId: currentReadingDocumentId,
      title: readingTitle,
      paragraphId: readingBlocks[index]?.id || null,
      paragraphIndex: index,
      paragraphPreview: readingBlocks[index]?.plainText || readingBlocks[index]?.markdown || '',
      totalParagraphs: readingBlocks.length,
    };
    if (readingPositionTimerRef.current !== null) {
      window.clearTimeout(readingPositionTimerRef.current);
    }
    readingPositionTimerRef.current = window.setTimeout(
      flushReadingPosition,
      READING_POSITION_WRITE_DEBOUNCE_MS,
    );
  }, [outlineIndex, currentReadingDocumentId, readingBlocks, readingTitle, flushReadingPosition]);

  // 换文档 / 卸载前立即落盘待写位置，确保防抖窗口内的最后一次位置不丢失。
  useEffect(() => {
    return () => {
      flushReadingPosition();
    };
  }, [currentReadingDocumentId, flushReadingPosition]);

  // WD-Q5：正文内容晚于 docId 异步就绪时，首条记录可能落空标题 / totalParagraphs=0；
  // 内容就绪（或变化）后再校准标题与总段数。独立于上面的计时器 effect，故不重置累计时长；
  // upsertReadingProgress 省略 paragraphIndex/addReadSeconds 时会保留既有值。
  useEffect(() => {
    if (!currentReadingDocumentId || readingBlocks.length === 0) {
      return;
    }
    upsertReadingProgress({
      docId: currentReadingDocumentId,
      title: readingTitle,
      totalParagraphs: readingBlocks.length,
    });
  }, [currentReadingDocumentId, readingTitle, readingBlocks.length]);

  // F-Q3 轻量批注：按文档加载本机批注，切换文档时清空选区与笔记草稿。
  useEffect(() => {
    setAnnotations(
      currentReadingDocumentId ? listReaderAnnotationsByDoc(currentReadingDocumentId) : [],
    );
    setRecallOpen(false);
    setPendingSelection(null);
    setIsNoteInputOpen(false);
    setNoteDraft('');
  }, [currentReadingDocumentId]);

  const jumpRef = useRef(handleOpenRagSourceDoc);
  useLayoutEffect(() => { jumpRef.current = handleOpenRagSourceDoc; });
  const jumpToRecall = useCallback((id: string, excerpt: string) => {
    void jumpRef.current(id, excerpt);
  }, []);

  const refreshAnnotations = useCallback(() => {
    if (currentReadingDocumentId) {
      setAnnotations(listReaderAnnotationsByDoc(currentReadingDocumentId));
    }
  }, [currentReadingDocumentId]);

  const resolveStoredParagraphId = (anchor: {
    paragraphId?: string | null;
    paragraphIndex: number;
    paragraphPreview?: string;
    selectedText?: string;
    note?: string;
  }): string | null => {
    if (anchor.paragraphId && readingBlocks.some((block) => block.id === anchor.paragraphId)) {
      return anchor.paragraphId;
    }
    const probe = anchor.paragraphPreview || anchor.selectedText || '';
    const contentIndex = resolveParagraphIndexByContent(readingParagraphs, probe);
    if (contentIndex !== null) {
      return readingBlocks[contentIndex]?.id || paragraphIdFromIndex(contentIndex);
    }
    if (anchor.paragraphIndex >= 0 && anchor.paragraphIndex < readingBlocks.length) {
      return readingBlocks[anchor.paragraphIndex]?.id || paragraphIdFromIndex(anchor.paragraphIndex);
    }
    return null;
  };

  const annotationsByParagraphId = useMemo(() => {
    const map: Record<string, ReaderAnnotation[]> = {};
    for (const annotation of annotations) {
      const paragraphId = resolveStoredParagraphId(annotation);
      if (!paragraphId) {
        continue;
      }
      (map[paragraphId] ||= []).push(annotation);
    }
    return map;
  }, [annotations, readingBlocks, readingParagraphs]);

  const incoming = useMemo(() => {
    const byBlock = new Map<string, ReaderAnnotation[]>();
    if (!currentReadingDocumentId) return byBlock;
    for (const item of incomingRecalls(currentReadingDocumentId)) {
      if (!documents.some(doc => doc.id === item.docId && doc.device_uuid === getOrCreateDeviceUUID())) continue;
      const index = resolveParagraphIndexByContent(readingParagraphs, item.note);
      if (index === null) continue;
      const id = readingBlocks[index].id;
      byBlock.set(id, [...(byBlock.get(id) || []), item]);
    }
    return byBlock;
  }, [currentReadingDocumentId, documents, readingParagraphs, readingBlocks]);

  const nearby = useMemo(() => {
    if (!currentReadingDocumentId || degradedNotice || readerReadBlockReason) return null;
    return buildConnections(documents, getOrCreateDeviceUUID(), currentReadingDocumentId);
  }, [currentReadingDocumentId, documents, degradedNotice, readerReadBlockReason]);

  const discovery = useMemo(() => {
    if (!nearby) return null;
    let best: { id: string; hit: Connection } | null = null;
    for (const block of readingBlocks.slice(0, 32)) {
      if (block.plainText.length < 10) continue;
      const hit = nearby(block.plainText)[0];
      if (hit && (!best || hit.score > best.hit.score)) best = { id: block.id, hit };
    }
    return best;
  }, [nearby, readingBlocks]);

  const saveConnection = (id: string, question: string, hit: Connection, selection?: string) => {
    if (!currentReadingDocumentId) return false;
    const preview = readingTextByParagraphId.get(id) || '';
    const saved = addReaderAnnotation({
      kind: 'recall', docId: currentReadingDocumentId, paragraphId: id,
      paragraphIndex: resolveParagraphIndex(id), paragraphPreview: preview,
      selectedText: selection || preview.slice(0, 65), question, note: hit.excerpt,
      sourceDocId: hit.docId, sourceTitle: hit.title,
      via: hit.via ? hit.reason + ' · ' + hit.via.title : undefined,
    });
    if (saved) {
      refreshAnnotations();
      showSourceJumpNotice('已连接两篇资料。展开问题，去原文看看另一端。');
    }
    return Boolean(saved);
  };

  // WD-Q4：正文变短/重导入后，paragraphIndex 越界的批注会挂不上当前段落而静默消失——
  // 检测越界批注数并对每篇提示一次「可能错位」，而非让用户以为批注丢了（不做完整再定位，
  // 见 F-Q1 锚点稳定性边界）。
  const misalignedAnnotationCount = useMemo(() => {
    if (readingBlocks.length === 0) {
      return 0;
    }
    return annotations.filter((item) => !resolveStoredParagraphId(item)).length;
  }, [annotations, readingBlocks, readingParagraphs]);

  const misalignNoticeDocRef = useRef<string | null>(null);
  useEffect(() => {
    if (!currentReadingDocumentId || readingBlocks.length === 0) {
      return;
    }
    if (
      misalignedAnnotationCount > 0 &&
      misalignNoticeDocRef.current !== currentReadingDocumentId
    ) {
      misalignNoticeDocRef.current = currentReadingDocumentId;
      showSourceJumpNotice(`原文可能已变化，${misalignedAnnotationCount} 条批注位置可能错位`);
    }
  }, [currentReadingDocumentId, misalignedAnnotationCount, readingBlocks.length]);

  const handleReaderTextSelection = () => {
    window.setTimeout(() => {
      const selection = window.getSelection();
      if (!selection || selection.isCollapsed) {
        return;
      }
      const text = selection.toString().replace(/\s+/g, ' ').trim();
      if (text.length < 2) {
        return;
      }
      const anchorNode = selection.anchorNode;
      const element =
        anchorNode instanceof Element ? anchorNode : anchorNode?.parentElement || null;
      const paragraphId = element
        ?.closest('[data-rag-paragraph]')
        ?.getAttribute('data-rag-paragraph');
      if (!paragraphId) {
        return;
      }
      setRecallOpen(false);
      setPendingSelection({ paragraphId, text: text.slice(0, 300) });
      setIsNoteInputOpen(false);
      setNoteDraft('');
    }, 0);
  };

  const clearPendingSelection = () => {
    setRecallOpen(false);
    setPendingSelection(null);
    setIsNoteInputOpen(false);
    setNoteDraft('');
    window.getSelection()?.removeAllRanges();
  };

  const handleSaveHighlight = () => {
    if (!pendingSelection || !currentReadingDocumentId) {
      return;
    }
    const created = addReaderAnnotation({
      docId: currentReadingDocumentId,
      paragraphId: pendingSelection.paragraphId,
      paragraphIndex: resolveParagraphIndex(pendingSelection.paragraphId),
      paragraphPreview: readingTextByParagraphId.get(pendingSelection.paragraphId) || pendingSelection.text,
      kind: 'highlight',
      selectedText: pendingSelection.text,
    });
    clearPendingSelection();
    if (created) {
      refreshAnnotations();
      showSourceJumpNotice('已保存高亮（仅本机）');
    } else if (isReaderAnnotationLimitReached(currentReadingDocumentId)) {
      showSourceJumpNotice('已达本文批注上限（200 条），高亮未能保存');
    } else {
      showSourceJumpNotice('本机存储已满，高亮未能保存');
    }
  };

  const handleSaveNote = () => {
    if (!pendingSelection || !currentReadingDocumentId || !noteDraft.trim()) {
      return;
    }
    const created = addReaderAnnotation({
      docId: currentReadingDocumentId,
      paragraphId: pendingSelection.paragraphId,
      paragraphIndex: resolveParagraphIndex(pendingSelection.paragraphId),
      paragraphPreview: readingTextByParagraphId.get(pendingSelection.paragraphId) || pendingSelection.text,
      kind: 'note',
      selectedText: pendingSelection.text,
      note: noteDraft,
    });
    clearPendingSelection();
    if (created) {
      refreshAnnotations();
      showSourceJumpNotice('已保存笔记（仅本机）');
    } else if (isReaderAnnotationLimitReached(currentReadingDocumentId)) {
      showSourceJumpNotice('已达本文批注上限（200 条），笔记未能保存');
    } else {
      showSourceJumpNotice('本机存储已满，笔记未能保存');
    }
  };

  const saveIdea = (paragraphId: string, question: string, idea: string, selectedText?: string) => {
    if (!currentReadingDocumentId) return false;
    const saved = addReaderAnnotation({
      docId: currentReadingDocumentId, paragraphId, paragraphIndex: resolveParagraphIndex(paragraphId),
      paragraphPreview: readingTextByParagraphId.get(paragraphId),
      kind: 'qa_excerpt', selectedText, question: (import.meta.env.VITE_READER_LAB === 'true'
        ? '本地对照 · ' : 'AI 探索 · 待查证 · ') + question, note: idea,
    });
    if (saved) refreshAnnotations();
    return Boolean(saved);
  };

  const handleSaveQaExcerpt = (item: ReaderQaHistoryItem) => {
    if (!currentReadingDocument?.id || !item.answer.trim()) {
      return;
    }
    const anchoredParagraphId =
      item.ragContext && item.ragContext.documentId === currentReadingDocument.id
        ? item.ragContext.paragraphId
        : activeParagraphId;
    const created = addReaderAnnotation({
      docId: currentReadingDocument.id,
      paragraphId: anchoredParagraphId,
      paragraphIndex: resolveParagraphIndex(anchoredParagraphId),
      paragraphPreview:
        (anchoredParagraphId && readingTextByParagraphId.get(anchoredParagraphId)) ||
        item.ragContext?.paragraphPreview ||
        activeParagraphText,
      kind: 'qa_excerpt',
      question: item.question,
      note: item.answer,
    });
    if (created) {
      refreshAnnotations();
      showSourceJumpNotice('已把问答摘录保存到对应段落（仅本机）');
    } else if (isReaderAnnotationLimitReached(currentReadingDocument.id)) {
      showSourceJumpNotice('已达本文批注上限（200 条），摘录未能保存');
    } else {
      showSourceJumpNotice('本机存储已满，摘录未能保存');
    }
  };

  const handleRemoveAnnotation = useCallback((annotationId: string) => {
    removeReaderAnnotation(annotationId);
    refreshAnnotations();
  }, [refreshAnnotations]);

  useEffect(() => {
    if (!SHOW_RAG_DEBUG || typeof window === 'undefined') {
      return;
    }
    (window as unknown as { __readverseRagDebug?: ReaderRagDebugInfo }).__readverseRagDebug =
      ragDebugInfo;
  }, [ragDebugInfo]);

  useEffect(() => {
    if (!SHOW_RAG_DEBUG) {
      return;
    }
    installRagUserFeedbackDebugHooks();
  }, []);

  useEffect(() => {
    setIsVoiceSummaryExpanded(false);
  }, [currentReadingDocumentId]);

  const resolveParagraphIndex = (paragraphId: string | null): number => {
    if (!paragraphId) {
      return 0;
    }
    const index = readingBlocks.findIndex((block) => block.id === paragraphId);
    if (index >= 0) {
      return index;
    }
    const legacyIndex = paragraphIndexFromId(paragraphId);
    if (legacyIndex === null) {
      return 0;
    }
    return Math.min(Math.max(0, legacyIndex), Math.max(0, readingBlocks.length - 1));
  };

  const activeParagraphIndex = resolveParagraphIndex(activeParagraphId);
  const activeParagraphText =
    readingBlocks[activeParagraphIndex]?.plainText ||
    readingBlocks[activeParagraphIndex]?.markdown ||
    '';
  const ragVisibilityStatus = useMemo(
    () => (SHOW_RAG_DEBUG ? buildReaderRagVisibilityStatus(ragDebugInfo) : null),
    [ragDebugInfo],
  );
  const activeRagRenderKey = useMemo(
    () =>
      [
        activeParagraphId || '',
        ragLoading ? 'loading' : 'idle',
        ragError || '',
        ragHits.map((hit) => hit.chunk_id).join(','),
      ].join('|'),
    [activeParagraphId, ragError, ragHits, ragLoading],
  );
  const documentImageAssetsVersion = useMemo(
    () =>
      (currentReadingDocument?.image_assets || [])
        .map((asset) => `${asset.relative_path || ''}:${asset.image_url || ''}`)
        .join('|'),
    [currentReadingDocument?.image_assets],
  );
  const neighborParagraphs = [
    readingBlocks[activeParagraphIndex - 1]?.plainText || '',
    readingBlocks[activeParagraphIndex + 1]?.plainText || '',
  ].filter((item): item is string => !!item && item.trim().length > 0);

  const translationProgress = useMemo(
    () => computeTranslationProgress(readingBlocks, translationsByAnchor),
    [readingBlocks, translationsByAnchor],
  );

  const cancelActiveTranslation = useCallback(() => {
    translationRunSeqRef.current += 1;
    translationAbortRef.current?.abort();
    translationAbortRef.current = null;
  }, []);

  useEffect(() => {
    cancelActiveTranslation();
    setTranslationsByAnchor({});
    setTranslationStatus('idle');
    setTranslationError(null);
  }, [currentReadingDocumentId, translationTargetLang, cancelActiveTranslation]);

  useEffect(() => () => cancelActiveTranslation(), [cancelActiveTranslation]);

  useEffect(() => {
    if (
      translationViewMode === 'original' ||
      textFoldLevel !== 'l3_full' ||
      effectiveOpenMode !== 'library' ||
      !currentReadingDocumentId ||
      (currentReadingDocument?.parse_status && currentReadingDocument.parse_status !== 'ready') ||
      readingBlocks.length === 0
    ) {
      cancelActiveTranslation();
      return;
    }
    if (translationStatus === 'paused') {
      cancelActiveTranslation();
      return;
    }

    const docId = currentReadingDocumentId;
    const lang = translationTargetLang;
    const seq = translationRunSeqRef.current + 1;
    translationRunSeqRef.current = seq;
    translationAbortRef.current?.abort();
    const controller = new AbortController();
    translationAbortRef.current = controller;

    const originalByAnchor = new Map<string, string>();
    for (const block of readingBlocks) {
      originalByAnchor.set(block.id, block.markdown);
      for (const seg of splitTranslationBlockSegments(block)) {
        originalByAnchor.set(seg.anchor_id, seg.text);
      }
    }

    const run = async () => {
      setTranslationError(null);
      setTranslationStatus('loading_cache');

      const deviceUuid = getOrCreateDeviceUUID();
      const pendingMarkedAt = listPendingDocumentTranslationDeletes(deviceUuid).find(
        (entry) => entry.docId === docId && entry.targetLang === lang,
      )?.markedAt;
      if (isDocumentTranslationPendingDelete(docId, lang, deviceUuid)) {
        try {
          await deleteDocumentTranslations(docId, lang);
          if (controller.signal.aborted || translationRunSeqRef.current !== seq) return;
          clearDocumentTranslationPendingDelete(docId, lang, deviceUuid, undefined, pendingMarkedAt);
        } catch {
          if (controller.signal.aborted || translationRunSeqRef.current !== seq) return;
          setTranslationError('云端旧译文尚未同步清除，请联网后重试。');
          setTranslationStatus('error');
          return;
        }
      }

      const merged: Record<string, TranslationItem> = {
        ...readDocumentTranslationCache(docId, lang, deviceUuid),
      };
      if (Object.keys(merged).length > 0 && translationRunSeqRef.current === seq) {
        setTranslationsByAnchor({ ...merged });
      }

      try {
        const remote = await fetchDocumentTranslations(docId, lang, { signal: controller.signal });
        if (controller.signal.aborted || translationRunSeqRef.current !== seq) return;
        if (remote.items.length > 0) {
          for (const item of remote.items) {
            merged[item.anchor_id] = item;
          }
          mergeDocumentTranslations(docId, lang, remote.items, { originalByAnchor, deviceUuid });
          setTranslationsByAnchor({ ...merged });
        }
      } catch {
        // Keep local cache and proceed to attempt batch translation if network allows.
      }

      if (controller.signal.aborted || translationRunSeqRef.current !== seq) return;
      const batches = buildTranslationBatches({
        blocks: readingBlocks,
        activeIndex: activeParagraphIndex,
        cachedAnchorIds: new Set(Object.keys(merged)),
        batchSize: 4,
      });

      if (batches.length === 0) {
        setTranslationStatus('completed');
        return;
      }

      setTranslationStatus('translating');
      for (const anchors of batches) {
        if (controller.signal.aborted || translationRunSeqRef.current !== seq) return;
        try {
          const res = await translateDocumentBatch(
            docId,
            { target_lang: lang, anchors },
            { signal: controller.signal },
          );
          if (controller.signal.aborted || translationRunSeqRef.current !== seq) return;
          for (const item of res.items) {
            merged[item.anchor_id] = item;
          }
          mergeDocumentTranslations(docId, lang, res.items, { originalByAnchor, deviceUuid });
          setTranslationsByAnchor({ ...merged });
        } catch (err) {
          if (controller.signal.aborted || translationRunSeqRef.current !== seq) return;
          const message = err instanceof Error ? err.message : '渐进翻译失败，已保留已译内容';
          setTranslationError(message);
          setTranslationStatus('error');
          return;
        }
      }

      if (!controller.signal.aborted && translationRunSeqRef.current === seq) {
        setTranslationStatus('completed');
      }
    };

    void run();
    return () => {
      controller.abort();
    };
  }, [
    translationViewMode,
    translationTargetLang,
    textFoldLevel,
    effectiveOpenMode,
    currentReadingDocumentId,
    currentReadingDocument?.parse_status,
    readingBlocks,
    translationStatus === 'paused',
    translationRetryNonce,
  ]);

  const handleToggleTranslationPause = useCallback(() => {
    setTranslationStatus((prev) => (prev === 'paused' ? 'idle' : 'paused'));
    setTranslationRetryNonce((n) => n + 1);
  }, []);

  const handleClearCurrentTranslations = useCallback(() => {
    if (!currentReadingDocumentId || effectiveOpenMode !== 'library') return;
    const docId = currentReadingDocumentId;
    const lang = translationTargetLang;
    const deviceUuid = getOrCreateDeviceUUID();
    cancelActiveTranslation();
    clearDocumentTranslationCache(docId, lang, deviceUuid);
    const markedAt = markDocumentTranslationPendingDelete(docId, lang, deviceUuid);
    setTranslationsByAnchor({});
    setTranslationError(null);
    setTranslationStatus('paused');
    void deleteDocumentTranslations(docId, lang)
      .then(() => {
        clearDocumentTranslationPendingDelete(docId, lang, deviceUuid, undefined, markedAt);
      })
      .catch(() => {
        if (currentReadingDocumentId === docId && translationTargetLang === lang) {
          setTranslationError('已清除本机译文，但云端删除失败；联网后将自动重试同步删除。');
        }
      });
  }, [currentReadingDocumentId, translationTargetLang, cancelActiveTranslation, effectiveOpenMode]);

  useEffect(() => {
    if (!currentReadingDocumentId) return;
    let active = true;
    const flush = () => {
      if (isPassiveCloudBlocked() || effectiveOpenMode !== 'library') return;
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
      const deviceUuid = getOrCreateDeviceUUID();
      void flushPendingDocumentTranslationDeletes(
        (docId, targetLang) => deleteDocumentTranslations(docId, targetLang),
        { deviceUuid, isOnline: true },
      ).then((stats) => {
        if (!active) return;
        if (stats.flushed > 0 && stats.failed === 0) {
          setTranslationError((prev) =>
            prev && prev.includes('云端删除失败') ? null : prev,
          );
        }
      });
    };
    flush();
    window.addEventListener('online', flush);
    return () => {
      active = false;
      window.removeEventListener('online', flush);
    };
  }, [currentReadingDocumentId, effectiveOpenMode]);

  const buildReaderQaRagContext = (
    paragraphId: string | null,
    paragraphText: string,
    hits: RagInlineHit[],
    hitSource: ReaderRagHitSource,
  ): ReaderQaRagContext => ({
    documentId: currentReadingDocumentId || null,
    documentTitle: currentReadingDocument?.title || readingTitle,
    paragraphId,
    paragraphPreview: paragraphText,
    hitSource,
    hits: hits.slice(0, 5).map((hit) => ({ ...hit })),
  });

  const buildRagUserEventContextFromQaContext = (context: ReaderQaRagContext) => ({
    documentId: context.documentId,
    documentTitle: context.documentTitle || readingTitle,
    paragraphId: context.paragraphId,
    paragraphPreview: context.paragraphPreview,
    hitSource: context.hitSource,
    hitCount: context.hits.length,
    hits: summarizeRagHitsForUserEvent(context.hits),
  });

  const buildRagUserEventContext = (
    paragraphId: string | null,
    paragraphText: string,
    hits: RagInlineHit[],
    hitSource: ReaderRagHitSource,
  ) => buildRagUserEventContextFromQaContext(buildReaderQaRagContext(paragraphId, paragraphText, hits, hitSource));

  const recordRagExposure = (
    stage: string,
    paragraphId: string,
    paragraphText: string,
    displayState: ReaderRagDisplayState,
  ) => {
    if (displayState.hits.length === 0) {
      return;
    }
    appendRagUserEvent({
      kind: 'rag_exposure',
      ...buildRagUserEventContext(paragraphId, paragraphText, displayState.hits, displayState.source),
      stage,
    });
  };

  const handleRecordActiveRagFeedback = (feedback: RagUserFeedbackValue) => {
    if (!activeParagraphId || ragHits.length === 0) {
      return;
    }
    appendRagUserEvent({
      kind: 'rag_feedback',
      ...buildRagUserEventContext(activeParagraphId, activeParagraphText, ragHits, ragDebugInfo.hitSource),
      feedback,
      stage: ragDebugInfo.stage,
    });
    setRagFeedbackByParagraphId((current) => ({
      ...current,
      [activeParagraphId]: feedback,
    }));
    showFeedbackNotice(feedback);
  };

  const handleRecordReaderQaFeedback = (item: ReaderQaHistoryItem, feedback: RagUserFeedbackValue) => {
    const eventContext = item.ragContext
      ? buildRagUserEventContextFromQaContext(item.ragContext)
      : buildRagUserEventContext(activeParagraphId, activeParagraphText, ragHits, ragDebugInfo.hitSource);
    appendRagUserEvent({
      kind: 'reader_qa_feedback',
      ...eventContext,
      feedback,
      qaItemId: item.id,
      question: item.question,
      answerPreview: item.answer,
      usedRag: item.usedRag,
      sources: summarizeReaderQaSourcesForUserEvent(item.sources),
      stage: 'reader-qa',
    });
    setQaFeedbackById((current) => ({
      ...current,
      [item.id]: feedback,
    }));
    showFeedbackNotice(feedback);
  };

  const handleRecordWebImportFeedback = (feedback: RagUserFeedbackValue) => {
    if (!currentReadingDocument || !webSourceUrl) {
      return;
    }
    appendRagUserEvent({
      kind: 'web_import_feedback',
      documentId: currentReadingDocument.id,
      documentTitle: readingTitle,
      paragraphId: null,
      paragraphPreview: '',
      hitSource: null,
      hitCount: 0,
      hits: [],
      feedback,
      sourceUrl: webSourceUrl,
      qualityStatus:
        currentReadingDocument.quality_status ||
        currentReadingDocument.parse_status ||
        null,
      stage: 'web-import',
    });
    setWebImportFeedback(feedback);
    showFeedbackNotice(feedback);
  };

  useEffect(() => {
    const reset = resetReaderRagTrigger(ragTriggerStateRef.current);
    ragTriggerStateRef.current = reset.state;
    if (reset.timerToClear !== null) {
      window.clearTimeout(reset.timerToClear);
    }
    ragCloudAbortControllerRef.current?.abort();
    ragCloudAbortControllerRef.current = null;
    setActiveParagraphId(null);
    setRagHits([]);
    setRagError(null);
    setRagTrace(null);
    setWormholeParagraphId(null);
    setRagDebugInfo({
      stage: 'idle',
      activeParagraphId: null,
      paragraphPreview: '',
      localVectorChunks: getLocalVectorChunkCount(),
      localHits: 0,
      cloudHits: null,
      displayedHits: 0,
      hitSource: null,
      loading: false,
      error: null,
      cloudStatus: 'idle',
      highlightPhrase: null,
      noHighlightReason: '已切换文档，等待新的段落 RAG 触发',
      preserveReason: null,
      updatedAt: new Date().toLocaleTimeString(),
    });
    if (wormholeTimerRef.current) {
      window.clearTimeout(wormholeTimerRef.current);
      wormholeTimerRef.current = null;
    }
  }, [currentReadingDocumentId]);

  useEffect(() => {
    if (!isProgressiveReaderRenderEnabled || isProgressiveReaderRenderComplete) {
      return;
    }
    const loadNextBatch = () => {
      updateRenderedBlockLimit((current) =>
        expandReaderRenderLimitByBatch(current, readingBlocks.length),
      );
    };
    const sentinel = progressiveLoadSentinelRef.current;
    if (sentinel && typeof IntersectionObserver !== 'undefined') {
      const observer = new IntersectionObserver(
        (entries) => {
          if (entries.some((entry) => entry.isIntersecting)) {
            loadNextBatch();
          }
        },
        { root: null, rootMargin: '1000px 0px 1000px 0px', threshold: 0 },
      );
      observer.observe(sentinel);
      return () => observer.disconnect();
    }

    const handleScrollNearTail = () => {
      if (
        window.scrollY + window.innerHeight >=
        Math.max(document.documentElement.scrollHeight, document.body?.scrollHeight || 0) - 1200
      ) {
        loadNextBatch();
      }
    };
    window.addEventListener('scroll', handleScrollNearTail, { passive: true });
    handleScrollNearTail();
    return () => window.removeEventListener('scroll', handleScrollNearTail);
  }, [
    isProgressiveReaderRenderComplete,
    isProgressiveReaderRenderEnabled,
    layoutMode,
    textFoldLevel,
    readingBlocks.length,
    renderedBlockLimit,
    updateRenderedBlockLimit,
  ]);

  useEffect(() => {
    const pickCurrentParagraph = () => {
      const paragraphNodes = paragraphNodesRef.current;
      if (paragraphNodes.size === 0) {
        return;
      }

      const candidateIds = selectReaderFocusCandidateIds({
        visibleIds: visibleParagraphIdsRef.current,
        orderedParagraphIds: readingParagraphIds,
        activeParagraphId: activeParagraphIdRef.current,
        totalParagraphs: readingBlocks.length,
      });
      const candidates = candidateIds
        .map((paragraphId) => {
          const node = paragraphNodes.get(paragraphId);
          if (!node) {
            return null;
          }
          const rect = node.getBoundingClientRect();
          return {
            id: paragraphId,
            text: readingTextByParagraphId.get(paragraphId) || '',
            top: rect.top,
            bottom: rect.bottom,
          };
        })
        .filter((item): item is { id: string; text: string; top: number; bottom: number } => item !== null);
      if (candidates.length === 0) {
        return;
      }

      const focusedParagraph = pickFocusedReaderParagraph(
        candidates,
        window.innerHeight,
        {
          isAtDocumentStart: window.scrollY <= 40,
          isAtDocumentEnd:
            window.scrollY + window.innerHeight >=
            Math.max(
              document.documentElement.scrollHeight,
              document.body?.scrollHeight || 0,
            ) -
              40,
        },
      );
      if (!focusedParagraph) {
        return;
      }

      const paragraphId = focusedParagraph.id;
      const paragraphText = focusedParagraph.text;
      const scheduled = scheduleReaderRagTrigger(ragTriggerStateRef.current, paragraphId);
      ragTriggerStateRef.current = scheduled.state;
      if (!scheduled.shouldSchedule) {
        return;
      }
      setActiveParagraphId(paragraphId);
      setRagDebugInfo({
        stage: 'scheduled',
        activeParagraphId: paragraphId,
        paragraphPreview: paragraphText.slice(0, 80),
        localVectorChunks: getLocalVectorChunkCount(),
        localHits: 0,
        cloudHits: null,
        displayedHits: 0,
        hitSource: null,
        loading: false,
        error: null,
        cloudStatus: 'idle',
        highlightPhrase: null,
        noHighlightReason: '段落已选中，等待 400ms 防抖后检索',
        preserveReason: null,
        updatedAt: new Date().toLocaleTimeString(),
      });
      if (scheduled.timerToClear !== null) {
        window.clearTimeout(scheduled.timerToClear);
      }
      const timerId = window.setTimeout(async () => {
        const started = startReaderRagRequest(ragTriggerStateRef.current);
        ragTriggerStateRef.current = started.state;
        const requestSeq = started.requestSeq;
        ragCloudAbortControllerRef.current?.abort();
        ragCloudAbortControllerRef.current = null;
        let displayState: ReaderRagDisplayState | null = null;
        try {
          const isOnline = !(typeof navigator !== 'undefined' && navigator.onLine === false);
          const openMode: OpenMode = effectiveOpenModeRef.current;
          const readingMode: ReadingMode = effectiveReadingModeRef.current;
          const skyCacheKey =
            readingMode === 'sky'
              ? buildSkyModeCacheKey({
                  deviceUuid: getOrCreateDeviceUUID(),
                  docId: currentReadingDocumentId || '',
                  paragraphId,
                  paragraphText,
                  libraryRevision: `${documents.length}:${getLocalVectorChunkCount()}`,
                })
              : null;
          if (skyCacheKey && skyRagCacheRef.current.has(skyCacheKey)) {
            const cachedSkyState = skyRagCacheRef.current.get(skyCacheKey)!;
            applyReaderRagDisplayState(cachedSkyState, {
              setRagHits,
              setRagTrace,
              setRagError,
              setRagLoading,
            });
            return;
          }
          const localVectorChunks = getLocalVectorChunkCount();
          // V1.2 P0-4（E17/E15 + 契约 3）：词面检索同步秒出，不等待端侧 MiniLM 编码；
          // 默认沉浸模式被动滚动不自动发云端请求。
          let localHits = retrieveLocalRagHits(paragraphText, {
            topK: 3,
            excludeDocId: currentReadingDocumentId || undefined,
          });
          if (localHits.length === 0 && currentReadingDocumentId) {
            localHits = retrieveCurrentDocumentRagHits(paragraphText, {
              docId: currentReadingDocumentId,
              activeParagraphId: paragraphId,
              topK: 3,
              paragraphs: readingParagraphIds.map((id) => ({
                id,
                text: readingTextByParagraphId.get(id) || '',
              })),
            });
          }
          if (!isCurrentReaderRagRequest(ragTriggerStateRef.current, requestSeq)) {
            return;
          }

          displayState = startLocalFirstRag(localHits, isOnline, {
            openMode,
            readingMode,
            explicitRequest: false,
            localConfidenceSufficient: isLocalRagConfidenceSufficient(localHits),
          });
          if (skyCacheKey && displayState.hits.length > 0 && !displayState.shouldRequestCloud) {
            if (skyRagCacheRef.current.size >= 40) {
              const oldest = skyRagCacheRef.current.keys().next().value;
              if (oldest !== undefined) skyRagCacheRef.current.delete(oldest);
            }
            skyRagCacheRef.current.set(skyCacheKey, displayState);
          }
          applyReaderRagDisplayState(displayState, {
            setRagHits,
            setRagTrace,
            setRagError,
            setRagLoading,
          });
          setRagDebugInfo({
            stage: 'local-ready',
            activeParagraphId: paragraphId,
            paragraphPreview: paragraphText.slice(0, 80),
            localVectorChunks,
            localHits: localHits.length,
            cloudHits: null,
            displayedHits: displayState.hits.length,
            hitSource: displayState.source,
            loading: displayState.loading,
            error: displayState.error,
            cloudStatus: displayState.shouldRequestCloud ? 'pending' : 'skipped',
            ...resolveRagDebugHighlight(paragraphText, displayState.hits, {
              loading: displayState.loading,
              error: displayState.error,
            }),
            preserveReason: null,
            updatedAt: new Date().toLocaleTimeString(),
          });

          // 阶段二：词面结果已渲染后，模型 ready 时异步静默补全端侧语义结果（E17）；
          // 编码后复检请求时序，防止过期滚动结果覆盖当前段落。
          const embeddingModelState = readLocalEmbeddingModelState();
          if (embeddingModelState.runtimeMode === 'hybrid_available') {
            try {
              const encoded = await embedTexts([paragraphText.slice(0, 500)], { allowRemoteDownload: false });
              if (!isCurrentReaderRagRequest(ragTriggerStateRef.current, requestSeq)) {
                return;
              }
              const queryEmbedding = encoded[0];
              const embeddingProfile: LocalEmbeddingProfile = embeddingModelState.profile;
              const hybridHits = retrieveLocalRagHits(paragraphText, {
                topK: 3,
                excludeDocId: currentReadingDocumentId || undefined,
                queryEmbedding,
                embeddingProfile,
              });
              if (hybridHits.length > 0 && displayState) {
                const upgraded = applyLocalSemanticUpgrade(displayState, hybridHits, {
                  preserveCloudDecision: true,
                });
                const upgradedConfidenceSufficient = isLocalRagConfidenceSufficient(upgraded.hits);
                displayState = upgradedConfidenceSufficient
                  ? { ...upgraded, shouldRequestCloud: false }
                  : upgraded;
                localHits = upgraded.hits;
                applyReaderRagDisplayState(displayState, {
                  setRagHits,
                  setRagTrace,
                  setRagError,
                  setRagLoading,
                });
                setRagDebugInfo({
                  stage: 'local-ready',
                  activeParagraphId: paragraphId,
                  paragraphPreview: paragraphText.slice(0, 80),
                  localVectorChunks,
                  localHits: localHits.length,
                  cloudHits: null,
                  displayedHits: displayState.hits.length,
                  hitSource: displayState.source,
                  loading: displayState.loading,
                  error: displayState.error,
                  cloudStatus: displayState.shouldRequestCloud ? 'pending' : 'skipped',
                  ...resolveRagDebugHighlight(paragraphText, displayState.hits, {
                    loading: displayState.loading,
                    error: displayState.error,
                  }),
                  preserveReason: null,
                  updatedAt: new Date().toLocaleTimeString(),
                });
              }
            } catch {
              // query 编码失败时保留已渲染的词面结果
            }
            if (!isCurrentReaderRagRequest(ragTriggerStateRef.current, requestSeq)) {
              return;
            }
          }

          if (!displayState.shouldRequestCloud) {
            recordRagExposure('local-ready', paragraphId, paragraphText, displayState);
            return;
          }

          let softTimeoutTimerId: number | null = null;
          if (displayState.hits.length > 0) {
            softTimeoutTimerId = window.setTimeout(() => {
              if (!isCurrentReaderRagRequest(ragTriggerStateRef.current, requestSeq)) {
                return;
              }
              displayState = applyCloudRagTimeout(displayState, 'soft');
              applyReaderRagDisplayState(displayState, {
                setRagHits,
                setRagTrace,
                setRagError,
                setRagLoading,
              });
              setRagDebugInfo((current) => ({
                ...current,
                stage: 'cloud-waiting',
                loading: displayState?.loading ?? current.loading,
                cloudStatus: 'soft-timeout',
                updatedAt: new Date().toLocaleTimeString(),
              }));
            }, READER_RAG_CLOUD_SOFT_TIMEOUT_MS);
          }

          let hardTimeoutTimerId: number | null = null;
          const cloudAbortController = new AbortController();
          ragCloudAbortControllerRef.current = cloudAbortController;
          hardTimeoutTimerId = window.setTimeout(() => {
            if (!isCurrentReaderRagRequest(ragTriggerStateRef.current, requestSeq)) {
              return;
            }
            displayState = applyCloudRagTimeout(displayState as ReaderRagDisplayState, 'hard');
            applyReaderRagDisplayState(displayState, {
              setRagHits,
              setRagTrace,
              setRagError,
              setRagLoading,
            });
            setRagDebugInfo((current) => ({
              ...current,
              stage: 'cloud-waiting',
              loading: displayState?.loading ?? current.loading,
              error: displayState?.error ?? null,
              cloudStatus: 'hard-timeout',
              updatedAt: new Date().toLocaleTimeString(),
            }));
          }, READER_RAG_CLOUD_HARD_TIMEOUT_MS);
          const cloudResult = await fetchInlineRag(
            {
              current_text: paragraphText.slice(0, 500),
              top_k: 3,
              exclude_doc_id: currentReadingDocumentId || undefined,
            },
            { signal: cloudAbortController.signal },
          )
            .then((response): ReaderRagCloudResult => ({ kind: 'response', response }))
            .catch((error): ReaderRagCloudResult => ({ kind: 'error', error }));

          if (softTimeoutTimerId !== null) {
            window.clearTimeout(softTimeoutTimerId);
          }
          if (hardTimeoutTimerId !== null) {
            window.clearTimeout(hardTimeoutTimerId);
          }
          if (!isCurrentReaderRagRequest(ragTriggerStateRef.current, requestSeq)) {
            return;
          }
          if (ragCloudAbortControllerRef.current === cloudAbortController) {
            ragCloudAbortControllerRef.current = null;
          }
          let preserveCurrentHitsAfterCloud = false;
          if (cloudResult.kind === 'error') {
            displayState = applyCloudRagError(
              displayState,
              cloudResult.error instanceof Error ? cloudResult.error.message : 'RAG请求失败',
            );
          } else {
            const currentHighlight = resolveRagDebugHighlight(paragraphText, displayState.hits, {
              loading: displayState.loading,
              error: displayState.error,
            });
            const cloudHighlight = resolveRagDebugHighlight(paragraphText, cloudResult.response.hits, {
              loading: false,
              error: null,
            });
            preserveCurrentHitsAfterCloud =
              displayState.hits.length > 0 &&
              !!currentHighlight.highlightPhrase &&
              !cloudHighlight.highlightPhrase;
            displayState = applyCloudRagResponse(displayState, cloudResult.response, {
              preserveCurrentHits: preserveCurrentHitsAfterCloud,
            });
          }
          applyReaderRagDisplayState(displayState, {
            setRagHits,
            setRagTrace,
            setRagError,
            setRagLoading,
          });
          setRagDebugInfo({
            stage: 'cloud-done',
            activeParagraphId: paragraphId,
            paragraphPreview: paragraphText.slice(0, 80),
            localVectorChunks,
            localHits: localHits.length,
            cloudHits: cloudResult.kind === 'response' ? cloudResult.response.hits.length : null,
            displayedHits: displayState.hits.length,
            hitSource: displayState.source,
            loading: displayState.loading,
            error: displayState.error,
            cloudStatus: cloudResult.kind === 'error' ? 'error' : 'responded',
            ...resolveRagDebugHighlight(paragraphText, displayState.hits, {
              loading: displayState.loading,
              error: displayState.error,
            }),
            preserveReason: preserveCurrentHitsAfterCloud
              ? '云端命中无法形成可高亮短语，已保留本地可见结果'
              : null,
            updatedAt: new Date().toLocaleTimeString(),
          });
          recordRagExposure('cloud-done', paragraphId, paragraphText, displayState);
        } catch (error) {
          if (!isCurrentReaderRagRequest(ragTriggerStateRef.current, requestSeq)) {
            return;
          }
          displayState = applyCloudRagError(
            displayState ?? startLocalFirstRag([], true),
            error instanceof Error ? error.message : 'RAG请求失败',
          );
          applyReaderRagDisplayState(displayState, {
            setRagHits,
            setRagTrace,
            setRagError,
            setRagLoading,
          });
          setRagDebugInfo({
            stage: 'cloud-done',
            activeParagraphId: paragraphId,
            paragraphPreview: paragraphText.slice(0, 80),
            localVectorChunks: getLocalVectorChunkCount(),
            localHits: 0,
            cloudHits: null,
            displayedHits: displayState.hits.length,
            hitSource: displayState.source,
            loading: displayState.loading,
            error: displayState.error,
            cloudStatus: 'error',
            ...resolveRagDebugHighlight(paragraphText, displayState.hits, {
              loading: displayState.loading,
              error: displayState.error,
            }),
            preserveReason: null,
            updatedAt: new Date().toLocaleTimeString(),
          });
          recordRagExposure('cloud-error', paragraphId, paragraphText, displayState);
        } finally {
          if (isCurrentReaderRagRequest(ragTriggerStateRef.current, requestSeq)) {
            setRagLoading(false);
          }
        }
      }, 400);
      ragTriggerStateRef.current = setPendingReaderRagTimer(
        ragTriggerStateRef.current,
        timerId,
      );
    };

    const scheduleParagraphPick = () => {
      if (focusScanFrameRef.current !== null) {
        return;
      }
      focusScanFrameRef.current = window.requestAnimationFrame(() => {
        focusScanFrameRef.current = null;
        pickCurrentParagraph();
      });
    };

    const paragraphNodes = new Map<string, HTMLElement>();
    document.querySelectorAll<HTMLElement>('[data-rag-paragraph]').forEach((node) => {
      const paragraphId = node.dataset.ragParagraph;
      if (paragraphId) {
        paragraphNodes.set(paragraphId, node);
      }
    });
    paragraphNodesRef.current = paragraphNodes;
    visibleParagraphIdsRef.current = new Set();

    const observer =
      typeof IntersectionObserver === 'undefined'
        ? null
        : new IntersectionObserver(
            (entries) => {
              const visibleIds = visibleParagraphIdsRef.current;
              entries.forEach((entry) => {
                const paragraphId = (entry.target as HTMLElement).dataset.ragParagraph;
                if (!paragraphId) {
                  return;
                }
                if (entry.isIntersecting) {
                  visibleIds.add(paragraphId);
                } else {
                  visibleIds.delete(paragraphId);
                }
              });
              scheduleParagraphPick();
            },
            {
              root: null,
              rootMargin: '240px 0px 240px 0px',
              threshold: [0, 0.01],
            },
          );
    observer && paragraphNodes.forEach((node) => observer.observe(node));

    const onScroll = () => scheduleParagraphPick();
    window.addEventListener('scroll', onScroll, { passive: true });
    scheduleParagraphPick();

    return () => {
      window.removeEventListener('scroll', onScroll);
      observer?.disconnect();
      paragraphNodesRef.current = new Map();
      visibleParagraphIdsRef.current = new Set();
      if (focusScanFrameRef.current !== null) {
        window.cancelAnimationFrame(focusScanFrameRef.current);
        focusScanFrameRef.current = null;
      }
    };
  }, [currentReadingDocumentId, layoutMode, textFoldLevel, readingBlocks.length, readingParagraphIds, readingTextByParagraphId, renderedBlockLimit]);

  useEffect(() => {
    // Switching between immersive and sky mode must cancel in-flight triggers and re-evaluate immediately.
    ragCloudAbortControllerRef.current?.abort();
    ragCloudAbortControllerRef.current = null;
    const reset = resetReaderRagTrigger(ragTriggerStateRef.current);
    ragTriggerStateRef.current = reset.state;
    if (reset.timerToClear !== null) {
      window.clearTimeout(reset.timerToClear);
    }
    if (effectiveReadingMode === 'immersive') {
      setRagLoading(false);
    }
  }, [effectiveReadingMode, effectiveOpenMode]);

  useEffect(() => {
    setQaQuestion('');
    setQaError(null);
    setQaStreamingItem(null);
    setReaderQaOpen(false);
  }, [currentReadingDocument?.id, setReaderQaOpen]);

  useEffect(() => {
    return () => {
      ragCloudAbortControllerRef.current?.abort();
      ragCloudAbortControllerRef.current = null;
      if (wormholeTimerRef.current) {
        window.clearTimeout(wormholeTimerRef.current);
      }
      if (wormholeAnimationFrameRef.current) {
        window.cancelAnimationFrame(wormholeAnimationFrameRef.current);
      }
      const reset = resetReaderRagTrigger(ragTriggerStateRef.current);
      ragTriggerStateRef.current = reset.state;
      if (reset.timerToClear !== null) {
        window.clearTimeout(reset.timerToClear);
      }
    };
  }, []);

  useLayoutEffect(() => {
    if (!pendingWormholeTarget || !currentReadingDocument?.id) {
      return;
    }
    if (pendingWormholeTarget.docId !== currentReadingDocument.id) {
      return;
    }

    const fallbackTargetIndex = Math.min(
      Math.max(0, pendingWormholeTarget.paragraphIndex),
      Math.max(0, readingBlocks.length - 1),
    );
    const stableTargetExists =
      !!pendingWormholeTarget.paragraphId &&
      readingBlocks.some((block) => block.id === pendingWormholeTarget.paragraphId);
    const previewTargetIndex =
      !stableTargetExists && pendingWormholeTarget.paragraphPreview
        ? resolveParagraphIndexByContent(readingParagraphs, pendingWormholeTarget.paragraphPreview)
        : null;
    const targetParagraphId = stableTargetExists
      ? (pendingWormholeTarget.paragraphId as string)
      : previewTargetIndex !== null
        ? readingBlocks[previewTargetIndex]?.id || paragraphIdFromIndex(previewTargetIndex)
        : readingBlocks[fallbackTargetIndex]?.id || paragraphIdFromIndex(fallbackTargetIndex);
    const targetRenderIndex =
      stableTargetExists && pendingWormholeTarget.paragraphId
        ? resolveParagraphRenderIndex(pendingWormholeTarget.paragraphId)
        : previewTargetIndex !== null
          ? previewTargetIndex
          : fallbackTargetIndex;
    ensureReaderBlockIndexRendered(targetRenderIndex);
    let attempts = 0;
    const MAX_ATTEMPTS = 24;
    const tryScrollToTarget = () => {
      const targetNode = findReaderParagraphNode(targetParagraphId);
      if (targetNode) {
        if (pendingWormholeTarget.resumeReading) {
          const bar = document.querySelector('.reader-bar')?.getBoundingClientRect().bottom ?? 64;
          const top = targetRenderIndex === readingBlocks.length - 1
            ? document.documentElement.scrollHeight
            : window.scrollY + targetNode.getBoundingClientRect().top - bar - 12;
          window.scrollTo(0, top);
          clearPendingWormholeTarget();
          return;
        }
        targetNode.scrollIntoView({ behavior: 'smooth', block: 'center' });
        targetNode.focus?.({ preventScroll: true });
        setWormholeParagraphId(targetParagraphId);
        clearPendingWormholeTarget();

        if (wormholeTimerRef.current) {
          window.clearTimeout(wormholeTimerRef.current);
        }
        wormholeTimerRef.current = window.setTimeout(() => {
          setWormholeParagraphId((current) =>
            current === targetParagraphId ? null : current,
          );
        }, 3000);
        wormholeAnimationFrameRef.current = null;
        return;
      }
      attempts += 1;
      if (attempts >= MAX_ATTEMPTS) {
        console.warn('[Wormhole] Target paragraph not found after retries', targetParagraphId);
        clearPendingWormholeTarget();
        wormholeAnimationFrameRef.current = null;
        return;
      }
      wormholeAnimationFrameRef.current = window.requestAnimationFrame(tryScrollToTarget);
    };

    if (pendingWormholeTarget.resumeReading) tryScrollToTarget();
    else wormholeAnimationFrameRef.current = window.requestAnimationFrame(tryScrollToTarget);

    return () => {
      if (wormholeAnimationFrameRef.current) {
        window.cancelAnimationFrame(wormholeAnimationFrameRef.current);
        wormholeAnimationFrameRef.current = null;
      }
    };
  }, [
    pendingWormholeTarget,
    currentReadingDocument?.id,
    readingBlocks.length,
    readingBlocks,
    readingParagraphs,
    clearPendingWormholeTarget,
  ]);

  const renderParagraphWithRagWave = (markdownText: string, plainText: string, paragraphId: string) => {
    const isActive = activeParagraphId === paragraphId;
    if (!isActive || ragLoading || !!ragError || ragHits.length === 0) {
      return renderInlineMarkdown(markdownText, `${paragraphId}-plain`);
    }

    let selectedHit: RagInlineHit | null = null;
    let phrase: string | null = null;
    // Keep current-document matches as a fallback when no related document can be highlighted.
    const relatedFirst = [...ragHits].sort((a, b) => Number(a.doc_id === currentReadingDocumentId) - Number(b.doc_id === currentReadingDocumentId));
    for (const hit of relatedFirst) {
      const candidate = pickHighlightPhrase(plainText, hit.content);
      if (candidate) {
        selectedHit = hit;
        phrase = candidate;
        break;
      }
    }

    if (!selectedHit || !phrase) {
      return renderInlineMarkdown(markdownText, `${paragraphId}-no-hit`);
    }

    if (hasComplexInlineMarkdown(markdownText)) {
      return renderInlineMarkdown(markdownText, `${paragraphId}-md`);
    }

    const start = markdownText.indexOf(phrase);
    if (start < 0) {
      return renderInlineMarkdown(markdownText, `${paragraphId}-fallback`);
    }

    const before = markdownText.slice(0, start);
    const after = markdownText.slice(start + phrase.length);
    const citationTitle = selectedHit.doc_id
      ? findDocumentById(selectedHit.doc_id)?.title || `关联文档片段 · ${selectedHit.doc_id.slice(0, 8)}`
      : '关联文档片段';

    return (
      <>
        {renderInlineMarkdown(before, `${paragraphId}-before`)}
        <motion.span
          whileTap={{ scale: 0.98 }}
          onClick={(event) => {
            insightTriggerRef.current = event.currentTarget;
            setInsightAnchor(event.currentTarget.getBoundingClientRect());
            openInsight({
              text: selectedHit.content,
              citations: [
                {
                  id: selectedHit.chunk_id,
                  title: citationTitle,
                  docId: selectedHit.doc_id,
                  content: selectedHit.content,
                },
              ],
            });
            appendRagUserEvent({
              kind: 'rag_hit_open',
              ...buildRagUserEventContext(paragraphId, plainText, [selectedHit], selectedHit.rag_hit_source ?? ragDebugInfo.hitSource),
              stage: ragDebugInfo.stage,
            });
          }}
          className={cn(
            "wavy-underline cursor-pointer",
            isDarkMode ? "wavy-underline-dark" : "wavy-underline-light",
            isDarkMode ? "text-gray-100" : "text-gray-900"
          )}
          animate={{ opacity: [0.8, 1, 0.8] }}
          transition={{ duration: 2, repeat: Infinity, ease: 'easeInOut' }}
        >
          {renderInlineMarkdown(phrase, `${paragraphId}-highlight`)}
        </motion.span>
        {renderInlineMarkdown(after, `${paragraphId}-after`)}
      </>
    );
  };

  const renderBlockBody = (block: ReaderBlock) => {
    const normalizedMarkdown = normalizeMathText(block.markdown);
    const content = renderParagraphWithRagWave(block.markdown, block.plainText, block.id);
    if (
      block.kind === 'paragraph' &&
      !shouldUseRichMarkdown(block.markdown, normalizedMarkdown)
    ) {
      return <p className="[text-wrap:pretty]">{content}</p>;
    }

    return (
      <ReactMarkdown
        remarkPlugins={[remarkGfm, remarkMath]}
        rehypePlugins={[
          rehypeRaw,
          [rehypeSanitize, readerSanitizeSchema],
          [rehypeKatex, { strict: false, throwOnError: false }],
        ]}
        components={{
          h1: ({ children }) => (
            <h2 className={cn("mt-7 mb-2 [text-wrap:balance] font-sans font-semibold tracking-tight text-[1.2em] leading-[1.4]", isDarkMode ? "text-gray-100" : "text-gray-900")}>
              {children}
            </h2>
          ),
          h2: ({ children }) => (
            <h3 className={cn("mt-5 mb-1.5 [text-wrap:balance] font-sans font-semibold tracking-tight text-[1.08em] leading-[1.45]", isDarkMode ? "text-gray-100" : "text-gray-900")}>
              {children}
            </h3>
          ),
          h3: ({ children }) => (
            <h4 className={cn("mt-4 mb-1 [text-wrap:balance] font-sans font-semibold tracking-tight text-[1em] leading-[1.55]", isDarkMode ? "text-gray-100" : "text-gray-900")}>
              {children}
            </h4>
          ),
          p: ({ children, node }) => (
            <ReaderMarkdownParagraph node={node} isDarkMode={isDarkMode}>
              {children}
            </ReaderMarkdownParagraph>
          ),
          ul: ({ children }) => <ul className="space-y-3 pl-5 list-disc">{children}</ul>,
          ol: ({ children }) => <ol className="space-y-3 pl-5 list-decimal">{children}</ol>,
          li: ({ children }) => <li className="ml-2">{children}</li>,
          blockquote: ({ children }) => (
            <blockquote className={cn(
              "border-l-2 pl-4 italic",
              isDarkMode ? "border-[#A78BFA]/35 text-gray-300" : "border-[#6B46C1]/22 text-gray-600",
            )}>
              {children}
            </blockquote>
          ),
          a: ({ href, children }) => {
            const safeHref = sanitizeExternalHref(href);
            if (!safeHref) {
              return <span>{children}</span>;
            }
            return (
              <a
                href={safeHref}
                target="_blank"
                rel="noreferrer"
                className="text-[#6B46C1] underline decoration-[#8A8BE8]/70 underline-offset-4"
              >
                {children}
              </a>
            );
          },
          strong: ({ children }) => <strong className="font-semibold text-inherit">{children}</strong>,
          em: ({ children }) => <em className="italic text-inherit">{children}</em>,
          code: ({ children, className }) => {
            const isBlockCode = !!className;
            if (!isBlockCode) {
              return (
                <code className="rounded-md bg-black/8 px-1.5 py-0.5 font-mono text-[0.92em] dark:bg-white/8">
                  {children}
                </code>
              );
            }
            return <code className="font-mono text-[0.92em]">{children}</code>;
          },
          pre: ({ children }) => (
            <pre
              className={cn(
                "overflow-x-hidden whitespace-pre-wrap break-words rounded-2xl px-4 py-3 text-[0.92em] leading-7 font-mono",
                isDarkMode ? "bg-white/6 text-gray-200" : "bg-black/[0.04] text-gray-700",
              )}
            >
              {children}
            </pre>
          ),
          table: ({ children }) => (
            <div
              className={cn(
                "reader-table-scroll overflow-x-auto rounded-2xl border",
                isDarkMode ? "border-white/8 bg-white/4" : "border-black/6 bg-black/[0.02]",
              )}
            >
              <table className="min-w-full border-collapse text-[0.92em]">{children}</table>
            </div>
          ),
          img: ({ src, alt, title, width, height }) => (
            <ReaderMarkdownImage
              src={src}
              alt={alt}
              title={title}
              width={width}
              height={height}
              imageAssets={currentReadingDocument?.image_assets}
              documentSourceUrl={currentReadingDocument?.source_url}
              isDarkMode={isDarkMode}
            />
          ),
          thead: ({ children }) => <thead className={isDarkMode ? "bg-white/6" : "bg-black/[0.04]"}>{children}</thead>,
          tbody: ({ children }) => <tbody>{children}</tbody>,
          tr: ({ children }) => <tr className={isDarkMode ? "border-b border-white/6" : "border-b border-black/6"}>{children}</tr>,
          th: ({ children }) => (
            <th className={cn("min-w-[4.5rem] whitespace-nowrap px-3 py-2 text-left font-medium", isDarkMode ? "text-gray-100" : "text-gray-900")}>
              {children}
            </th>
          ),
          td: ({ children }) => (
            <td className={cn("min-w-[5.5rem] max-w-[16rem] break-words px-3 py-2 align-top", isDarkMode ? "text-gray-300" : "text-gray-700")}>
              {children}
            </td>
          ),
        }}
      >
        {normalizedMarkdown}
      </ReactMarkdown>
    );
  };

  const renderFeedbackButtons = ({
    selected,
    onFeedback,
    compact = false,
  }: {
    selected?: RagUserFeedbackValue;
    onFeedback: (feedback: RagUserFeedbackValue) => void;
    compact?: boolean;
  }) => {
    const buttonBase = compact ? 'h-6 w-6' : 'h-7 px-2.5';
    const iconBase = compact ? 'h-3.5 w-3.5' : 'h-4 w-4';
    const selectedClass = isDarkMode
      ? 'border-emerald-300/35 bg-emerald-300/14 text-emerald-100'
      : 'border-emerald-300 bg-emerald-50 text-emerald-700';
    const idleClass = isDarkMode
      ? 'border-white/10 bg-white/6 text-white/72 hover:bg-white/10'
      : 'border-[#D5DCE8] bg-white/70 text-[#5D6F8B] hover:bg-white';

    return (
      <span className="inline-flex shrink-0 items-center gap-1">
        <button
          type="button"
          aria-label="标记为有帮助"
          title="有帮助"
          onClick={(event) => {
            event.stopPropagation();
            onFeedback('helpful');
          }}
          className={cn(
            'inline-flex items-center justify-center gap-1 rounded-full border text-[11px] font-semibold transition-colors',
            buttonBase,
            selected === 'helpful' ? selectedClass : idleClass,
          )}
        >
          <ThumbsUp className={iconBase} />
          {!compact ? <span>有帮助</span> : null}
        </button>
        <button
          type="button"
          aria-label="标记为不准确"
          title="不准确"
          onClick={(event) => {
            event.stopPropagation();
            onFeedback('not_helpful');
          }}
          className={cn(
            'inline-flex items-center justify-center gap-1 rounded-full border text-[11px] font-semibold transition-colors',
            buttonBase,
            selected === 'not_helpful'
              ? isDarkMode
                ? 'border-amber-300/35 bg-amber-300/12 text-amber-100'
                : 'border-amber-300 bg-amber-50 text-amber-700'
              : idleClass,
          )}
        >
          <ThumbsDown className={iconBase} />
          {!compact ? <span>不准确</span> : null}
        </button>
      </span>
    );
  };

  const renderRagVisibilityStatus = (status: ReaderRagVisibilityStatus | null) => {
    if (!SHOW_RAG_DEBUG || !status) {
      return null;
    }

    const toneClass =
      status.tone === 'hit'
        ? isDarkMode
          ? 'border-emerald-300/20 bg-emerald-300/10 text-emerald-100'
          : 'border-emerald-200 bg-emerald-50 text-emerald-800'
        : status.tone === 'warning'
          ? isDarkMode
            ? 'border-[#D8D0FF]/22 bg-[#6B46C1]/16 text-[#E0D9FF]'
            : 'border-[#D9CEF8] bg-[#F4F0FF] text-[#5D43A4]'
          : status.tone === 'error'
            ? isDarkMode
              ? 'border-rose-300/20 bg-rose-300/10 text-rose-100'
              : 'border-rose-200 bg-rose-50 text-rose-800'
            : status.tone === 'loading'
              ? isDarkMode
                ? 'border-sky-300/18 bg-sky-300/10 text-sky-100'
                : 'border-sky-200 bg-sky-50 text-sky-800'
              : isDarkMode
                ? 'border-white/10 bg-white/6 text-[#BFCBE4]'
                : 'border-[#D9E0EA] bg-[#F7F9FC] text-[#52627A]';

    const badgeClass =
      status.tone === 'error'
        ? isDarkMode
          ? 'bg-rose-300/14 text-rose-100'
          : 'bg-rose-100 text-rose-700'
        : status.tone === 'hit'
          ? isDarkMode
            ? 'bg-emerald-300/14 text-emerald-100'
            : 'bg-emerald-100 text-emerald-700'
          : isDarkMode
            ? 'bg-white/10 text-white/82'
            : 'bg-white/75 text-[#52627A]';

    return (
      <motion.div
        initial={{ opacity: 0, y: -4 }}
        animate={{ opacity: 1, y: 0 }}
        exit={{ opacity: 0, y: -4 }}
        className={cn(
          'mt-3 inline-flex max-w-full items-start gap-2 rounded-2xl border px-3 py-2 font-sans text-[11px] leading-5 shadow-sm backdrop-blur-xl',
          toneClass,
        )}
      >
        <Sparkles className="mt-0.5 h-3.5 w-3.5 shrink-0" />
        <span className="min-w-0">
          <span className="font-semibold">{status.title}</span>
          <span className="ml-2 break-words opacity-85">· {status.detail}</span>
        </span>
        <span className={cn('shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase tracking-[0.12em]', badgeClass)}>
          {status.badge}
        </span>
        {ragHits.length > 0 && activeParagraphId ? (
          renderFeedbackButtons({
            selected: ragFeedbackByParagraphId[activeParagraphId],
            onFeedback: handleRecordActiveRagFeedback,
            compact: true,
          })
        ) : null}
      </motion.div>
    );
  };

  const openDocumentPodcastPlayer = async (archive: DocumentPodcastItem, signal: AbortSignal) => {
    const anchoredArchive = archive as AnchoredDocumentPodcastItem;
    const savedProgress = Math.max(0, archive.progress_sec || 0);
    const savedDuration = Math.max(0, archive.duration_sec || 0);
    const nearEnd =
      savedDuration > 0 &&
      savedProgress >= Math.max(0, savedDuration - PODCAST_RESUME_RESTART_THRESHOLD_SEC);
    const resumeSec = nearEnd ? 0 : savedProgress;
    const source = await resolveArchiveAudio({kind: 'document', ownerId: archive.doc_id, remoteUrl: archive.audio_url,
      podcastId: archive.podcast_id, title: readingTitle, theme: archive.theme, scriptText: archive.script_text,
      transcript: anchoredArchive.transcript, durationSec: archive.duration_sec});
    if (signal.aborted) return;
    const sourceRecord = source.record;
    const effectiveTheme = source.source === 'local' ? sourceRecord?.theme || archive.theme : archive.theme;
    const effectiveScript =
      source.source === 'local'
        ? sourceRecord?.scriptText || archive.script_text
        : archive.script_text;
    const effectiveTranscript =
      source.source === 'local'
        ? ((sourceRecord?.transcript as AnchoredTranscriptChunk[] | undefined) || anchoredArchive.transcript)
        : anchoredArchive.transcript;
    const effectivePodcastId =
      source.source === 'local'
        ? sourceRecord?.podcastId || archive.podcast_id
        : archive.podcast_id;

    setAudioData(
      source.playbackUrl,
      buildTranscriptFromAnchors(
        effectiveTranscript,
        effectiveScript,
        effectiveTheme || archive.theme,
        archive.doc_id,
      ),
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
    if (!currentReadingDocument?.id) {
      throw new Error('当前文档不可用');
    }

    const docId = currentReadingDocument.id;
    const records = await listCachedAudioRecords('document');
    const cachedId = records.find(r => r.ownerId === docId)?.ownerId ?? records.find(r =>
      r.ownerId.startsWith('tts-cloud:') && r.ownerId.endsWith(':' + docId))?.ownerId ?? records.find(r =>
      r.ownerId.startsWith('tts-mock:') && r.ownerId.endsWith(':' + docId))?.ownerId ?? podcastOwner(docId);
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
    if (isPodcastLoading || podcastLookup.current) {
      return;
    }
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

    if (
      currentAudioKind === 'document' &&
      currentAudioDocumentId === currentReadingDocument.id &&
      !!audioUrl
    ) {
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
        setPodcastModalMessage(message.startsWith('API request failed: 429 ')
          ? '请求过于频繁，请稍后再试。'
          : '暂时无法读取单篇伴读播客状态，请检查网络后重试。');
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
    if (isPodcastLoading) {
      return;
    }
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
        if (!readingSourceContent.trim() || currentReadingDocument.content_is_preview)
          throw new Error('请先打开并缓存完整正文，再生成伴读播客。');
        setPodcastModalTitle('正在生成本篇伴读播客');
        setPodcastModalMessage(podcastDescription);
        await generateLocalPodcast(currentReadingDocument.id, readingTitle, readingSourceContent, readingBlocks, ttsPreferences.speechRate, controller.signal, ttsPreferences.hostA, ttsPreferences.hostB);
        if (!controller.signal.aborted) await openCachedDocumentPodcastPlayer(controller.signal);
        return;
      }
      let task = await generateDocumentPodcast(currentReadingDocument.id, {
        host_a: ttsPreferences.hostA, host_b: ttsPreferences.hostB,
        force_regenerate: true,
        speech_rate: ttsPreferences.speechRate,
      });
      setPodcastModalTitle('正在生成本篇伴读播客');
      setPodcastModalMessage(podcastDescription);
      while (task.status === 'pending' || task.status === 'processing') {
        await new Promise(resolve => setTimeout(resolve, 2000));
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

  const handleSubmitReaderQa = async (options?: { actionMode?: ReaderQaActionMode; questionOverride?: string }) => {
    if (qaLoading) {
      return;
    }
    const actionMode = options?.actionMode ?? 'freeform';
    const question = (options?.questionOverride ?? qaQuestion).trim();
    if (!question) {
      setQaError('请输入问题后再提问');
      return;
    }
    if (!currentReadingDocument?.id) {
      setQaError('当前文档不可用，暂时无法发起问答');
      return;
    }

    qaAbortRef.current?.abort();
    const controller = new AbortController();
    qaAbortRef.current = controller;
    const seq = ++qaRequestSeqRef.current;
    const docIdAtSubmit = currentReadingDocument.id;
    const isCurrentQa = () => qaRequestSeqRef.current === seq && activeReadingDocIdRef.current === docIdAtSubmit;
    setQaLoading(true);
    setQaError(null);
    setReaderQaOpen(true);
    const streamingId = `${Date.now()}`;
    const startedAt = Date.now();
    const qaParagraphId = activeParagraphId || `p${activeParagraphIndex + 1}`;
    const qaRagContext = buildReaderQaRagContext(
      qaParagraphId,
      activeParagraphText,
      ragHits,
      ragDebugInfo.hitSource,
    );
    const initialStreamingItem: ReaderQaHistoryItem = {
      id: streamingId,
      question,
      answer: '',
      sources: [],
      usedRag: false,
      degradedNote: null,
      createdAt: startedAt,
      ragContext: qaRagContext,
    };
    setQaStreamingItem(initialStreamingItem);
    const activeFolderScope = resolveReaderFolderScope(
      currentReadingDocument.id,
      documents.filter((doc) => doc.device_uuid === getOrCreateDeviceUUID()),
      readerFiling,
    );
    const maxHitsToSend = qaTier === 'tier3_rcs' || (qaTier === 'auto' && qaScope !== 'selection' && qaScope !== 'document') ? 6 : 3;
    const scopedHitsForQuestion = (() => {
      if (qaScope === 'selection' || qaTier === 'tier1_selection') {
        return [];
      }
      if (qaScope === 'document') {
        return retrieveCurrentDocumentRagHits(question, {
          docId: currentReadingDocument.id,
          activeParagraphId: qaParagraphId,
          topK: maxHitsToSend,
          paragraphs: readingParagraphIds.map((id) => ({
            id,
            text: readingTextByParagraphId.get(id) || '',
          })),
        });
      }
      if (qaScope === 'folder') {
        return retrieveLocalRagHits(question, {
          topK: maxHitsToSend,
          scopeDocIds: activeFolderScope.docIds,
        });
      }
      const libraryHits = retrieveLocalRagHits(question, { topK: maxHitsToSend });
      return libraryHits.length > 0 ? libraryHits : qaRagContext.hits;
    })();
    try {
      const payload = {
        question,
        current_doc_id: currentReadingDocument.id,
        current_paragraph_id: qaParagraphId,
        current_paragraph_text: qaRagContext.paragraphPreview.slice(0, 900),
        neighbor_paragraphs: neighborParagraphs.map((item) => item.slice(0, 260)),
        rag_hits: scopedHitsForQuestion
          // P1-05: exclude synthetic non-UUID memory: doc_ids from UUID-validated Reader QA payload.
          .filter((hit) => !hit.doc_id.startsWith('memory:'))
          .slice(0, maxHitsToSend)
          .map((hit) => ({
            doc_id: hit.doc_id,
            content: hit.content,
            score: hit.score,
            rag_hit_source: hit.rag_hit_source ?? ragDebugInfo.hitSource,
            chunk_id: hit.chunk_id,
            section_title: hit.section_title,
            content_type: hit.content_type,
          })),
        qa_scope: qaScope,
        scope_doc_ids: qaScope === 'folder' ? activeFolderScope.docIds : undefined,
        qa_tier: qaTier,
        answer_length: readerQaPreferences.answerLength,
        evidence_density: readerQaPreferences.evidenceDensity,
        action_mode: actionMode,
      };
      appendRagUserEvent({
        kind: 'reader_qa_submit',
        ...buildRagUserEventContextFromQaContext(qaRagContext),
        qaItemId: streamingId,
        question,
        usedRag: qaRagContext.hits.length > 0,
        stage: 'reader-qa',
      });

      const response = await askReaderQaLocalFirst(payload, {
        onMeta: (meta) => {
          if (!isCurrentQa()) return;
          setQaStreamingItem((item) =>
            item
              ? {
                  ...item,
                  sources: meta.sources,
                  usedRag: meta.used_rag,
                  degradedNote: meta.degraded_note,
                  resolvedTier: meta.resolved_tier,
                  resolvedScope: meta.resolved_scope,
                  rcsScreenedCount: meta.rcs_screened_count,
                }
              : item,
          );
        },
        onDelta: (content) => {
          if (!isCurrentQa()) return;
          setQaStreamingItem((item) =>
            item
              ? {
                  ...item,
                  answer: `${item.answer}${content}`,
                }
              : item,
          );
        },
      }, { signal: controller.signal });
      if (!isCurrentQa()) return;

      const historyItem: ReaderQaHistoryItem = {
        id: streamingId,
        question,
        answer: response.answer,
        sources: response.sources,
        usedRag: response.used_rag,
        degradedNote: response.degraded_note,
        createdAt: startedAt,
        ragContext: qaRagContext,
        resolvedTier: response.resolved_tier,
        resolvedScope: response.resolved_scope,
        rcsScreenedCount: response.rcs_screened_count,
      };
      if (!isCurrentQa()) return;
      appendRagUserEvent({
        kind: 'reader_qa_answer',
        ...buildRagUserEventContextFromQaContext(qaRagContext),
        qaItemId: streamingId,
        question,
        answerPreview: response.answer,
        usedRag: response.used_rag,
        sources: summarizeReaderQaSourcesForUserEvent(response.sources),
        stage: 'reader-qa',
      });
      appendReaderQaHistory(docIdAtSubmit, historyItem);
      setQaQuestion('');
      setQaStreamingItem(null);
    } catch (error) {
      if (!isCurrentQa()) return;
      if (error instanceof Error && error.name === 'AbortError') return;
      setQaError(error instanceof Error ? error.message : '问答请求失败，请稍后重试');
      setQaStreamingItem(null);
    } finally {
      if (qaAbortRef.current === controller && isCurrentQa()) {
        qaAbortRef.current = null;
        setQaLoading(false);
      }
    }
  };

  const renderReaderQaSources = (
    itemId: string,
    sources: ReaderQaSource[],
    ragContext?: ReaderQaRagContext,
  ) => {
    if (sources.length === 0) {
      return null;
    }

    return (
      <div className={cn(
        "space-y-1 rounded-xl border px-2.5 py-2",
        isDarkMode ? "border-white/10 bg-white/[0.03]" : "border-[#D3DBE8]/70 bg-[#F7F9FC]/80",
      )}>
        <p className={cn("text-[10px] font-semibold", isDarkMode ? "text-[#AAB8D9]" : "text-[#5F7397]")}>
          来源（点击可回跳）
        </p>
        <div className="space-y-1">
          {sources.map((source, sourceIndex) => {
            const normalizedRagSource = normalizeRagHitSource(source.rag_hit_source);
            const sourceLabel =
              source.source_type === 'current_doc'
                ? '当前文'
                : formatRagHitSourceLabel(source.rag_hit_source);
            const handleSourceClick = () => {
              if (source.source_type === 'current_doc') {
                handleJumpToCurrentDocParagraph(
                  ragContext && ragContext.documentId === source.doc_id
                    ? ragContext.paragraphId
                    : null,
                );
                return;
              }
              void handleOpenRagSourceDoc(source.doc_id, source.snippet);
            };
            return (
              <button
                type="button"
                onClick={handleSourceClick}
                key={`${itemId}-${sourceIndex}-${source.doc_id}-${source.source_type}-${source.rag_hit_source || 'none'}`}
                className={cn(
                  "flex w-full items-start gap-1.5 rounded-lg px-1 py-0.5 text-left text-[11px] leading-4 transition-colors",
                  isDarkMode ? "text-gray-300 hover:bg-white/5" : "text-gray-700 hover:bg-black/5",
                )}
              >
                <span className={cn(
                  "mt-[1px] shrink-0 rounded-full border px-1.5 py-0.5 text-[10px] leading-3",
                  source.source_type === 'current_doc'
                    ? (isDarkMode ? "border-[#96A9D3]/45 text-[#C8D5F1]" : "border-[#7D97C6]/45 text-[#4E638D]")
                    : normalizedRagSource === 'on_device_vector'
                      ? (isDarkMode ? "border-emerald-300/35 text-emerald-100" : "border-emerald-300 text-emerald-700")
                      : normalizedRagSource === 'bm25_local'
                        ? (isDarkMode ? "border-[#9E93CE]/45 text-[#DDD3FF]" : "border-[#8A7EBF]/40 text-[#5C528D]")
                        : normalizedRagSource === 'cloud'
                        ? (isDarkMode ? "border-sky-300/35 text-sky-100" : "border-sky-300 text-sky-700")
                        : (isDarkMode ? "border-[#9E93CE]/45 text-[#DDD3FF]" : "border-[#8A7EBF]/40 text-[#5C528D]"),
                )}>
                  {sourceLabel}
                </span>
                <span className="min-w-0 break-words">
                  {source.title}
                </span>
              </button>
            );
          })}
        </div>
      </div>
    );
  };

  const renderRagTraceSummary = () => {
    if (!SHOW_RAG_TRACE || !ragTrace) {
      return null;
    }

    const rerankText = ragTrace.rerank_applied
      ? `重排 ${ragTrace.rerank_model || 'rerank'}`
      : ragTrace.rerank_enabled
        ? '重排回退'
        : '未重排';

    return (
      <div className={cn(
        "rounded-xl border px-2.5 py-2 text-[10px] leading-4",
        isDarkMode ? "border-white/10 bg-black/15 text-[#AAB8D9]" : "border-[#D3DBE8]/70 bg-[#F7F9FC]/80 text-[#5F7397]",
      )}>
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span>RAG Trace</span>
          <span>{ragTrace.embedding_model}</span>
          <span>{rerankText}</span>
          <span>候选 {ragTrace.candidate_count}</span>
          <span>返回 {ragTrace.returned_count}</span>
          <span>{ragTrace.latency_ms}ms</span>
        </div>
        {ragTrace.rerank_error && (
          <p className={cn("mt-1 break-words", isDarkMode ? "text-[#D8A9AF]" : "text-[#A24F5A]")}>
            {ragTrace.rerank_error}
          </p>
        )}
      </div>
    );
  };

  const renderRagDebugPanel = () => {
    if (!SHOW_RAG_DEBUG) {
      return null;
    }

    const statusText =
      ragDebugInfo.cloudStatus === 'hard-timeout'
        ? '云端较慢'
        : ragDebugInfo.cloudStatus === 'soft-timeout'
          ? '云端较慢'
          : ragDebugInfo.cloudStatus === 'responded'
            ? '云端已返回'
            : ragDebugInfo.cloudStatus === 'pending'
              ? '云端等待中'
              : ragDebugInfo.cloudStatus === 'error'
                ? '云端异常'
                : ragDebugInfo.cloudStatus === 'skipped'
                  ? '未请求云端'
                  : '待触发';

    return (
      <motion.div
        initial={{ opacity: 0, y: 12, scale: 0.96 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        className="fixed right-5 top-36 z-[58] w-[min(320px,calc(100vw-40px))] font-sans"
      >
        {ragDebugOpen ? (
          <div
            className={cn(
              'overflow-hidden rounded-2xl border shadow-[0_16px_44px_rgba(0,0,0,0.18)] backdrop-blur-2xl',
              isDarkMode ? 'border-white/12 bg-[#171A20]/92 text-gray-100' : 'border-[#A9B5C8]/45 bg-white/94 text-gray-900',
            )}
          >
            <button
              onClick={() => setRagDebugOpen(false)}
              className={cn(
                'flex w-full items-center justify-between px-3 py-2 text-left text-xs font-semibold',
                isDarkMode ? 'bg-white/6 hover:bg-white/10' : 'bg-[#F1F4F8] hover:bg-[#E8EDF4]',
              )}
            >
              <span>RAG 调试</span>
              <span className={cn(isDarkMode ? 'text-gray-400' : 'text-gray-500')}>
                {statusText}
              </span>
            </button>
            <div className="space-y-2 px-3 py-3 text-[11px] leading-5">
              <div className="grid grid-cols-2 gap-2">
                <div className={cn('rounded-xl px-2 py-1.5', isDarkMode ? 'bg-white/6' : 'bg-[#F5F7FA]')}>
                  <p className={cn(isDarkMode ? 'text-gray-400' : 'text-gray-500')}>当前段落</p>
                  <p className="font-semibold">{ragDebugInfo.activeParagraphId || '未选择'}</p>
                </div>
                <div className={cn('rounded-xl px-2 py-1.5', isDarkMode ? 'bg-white/6' : 'bg-[#F5F7FA]')}>
                  <p className={cn(isDarkMode ? 'text-gray-400' : 'text-gray-500')}>本地向量</p>
                  <p className="font-semibold">{ragDebugInfo.localVectorChunks}</p>
                </div>
                <div className={cn('rounded-xl px-2 py-1.5', isDarkMode ? 'bg-white/6' : 'bg-[#F5F7FA]')}>
                  <p className={cn(isDarkMode ? 'text-gray-400' : 'text-gray-500')}>Local hits</p>
                  <p className="font-semibold">{ragDebugInfo.localHits}</p>
                </div>
                <div className={cn('rounded-xl px-2 py-1.5', isDarkMode ? 'bg-white/6' : 'bg-[#F5F7FA]')}>
                  <p className={cn(isDarkMode ? 'text-gray-400' : 'text-gray-500')}>Cloud hits</p>
                  <p className="font-semibold">{ragDebugInfo.cloudHits ?? 'n/a'}</p>
                </div>
              </div>
              <div className={cn('rounded-xl px-2 py-2', isDarkMode ? 'bg-white/6' : 'bg-[#F5F7FA]')}>
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <span>展示 hits：{ragDebugInfo.displayedHits}</span>
                  <span>来源：{ragDebugInfo.hitSource || '无'}</span>
                  <span>{ragDebugInfo.loading ? 'loading' : 'idle'}</span>
                </div>
                <p className={cn('mt-1 break-words', isDarkMode ? 'text-gray-300' : 'text-gray-700')}>
                  {ragDebugInfo.highlightPhrase
                    ? `高亮短语：${ragDebugInfo.highlightPhrase}`
                    : `未高亮原因：${ragDebugInfo.noHighlightReason || '暂无'}`}
                </p>
                {ragDebugInfo.preserveReason ? (
                  <p className={cn('mt-1 break-words font-medium', isDarkMode ? 'text-[#D8D0FF]' : 'text-[#5F4EA3]')}>
                    保留策略：{ragDebugInfo.preserveReason}
                  </p>
                ) : null}
              </div>
              {ragDebugInfo.paragraphPreview ? (
                <p className={cn('line-clamp-2 break-words', isDarkMode ? 'text-gray-400' : 'text-gray-500')}>
                  {ragDebugInfo.paragraphPreview}
                </p>
              ) : null}
              <p className={cn('text-[10px]', isDarkMode ? 'text-gray-500' : 'text-gray-400')}>
                更新时间：{ragDebugInfo.updatedAt || '暂无'} · DevTools 可读 `window.__readverseRagDebug`
              </p>
            </div>
          </div>
        ) : (
          <button
            onClick={() => setRagDebugOpen(true)}
            className={cn(
              'ml-auto flex items-center gap-2 rounded-full border px-3 py-2 text-xs font-semibold shadow-[0_10px_28px_rgba(0,0,0,0.16)] backdrop-blur-2xl',
              isDarkMode
                ? 'border-white/12 bg-[#171A20]/88 text-[#D9E2F6]'
                : 'border-[#A9B5C8]/45 bg-white/92 text-[#2F3B4F]',
            )}
          >
            <span>RAG</span>
            <span className={cn('rounded-full px-2 py-0.5', isDarkMode ? 'bg-white/8' : 'bg-[#EEF2F7]')}>
              L{ragDebugInfo.localHits}/C{ragDebugInfo.cloudHits ?? '-'}
            </span>
          </button>
        )}
      </motion.div>
    );
  };

  return (
    <div className={`reader-page min-h-screen transition-colors duration-700 ease-in-out font-serif relative ${isDarkMode ? 'bg-[#151518] text-[#E0E0E0]' : 'bg-[#F9F8F6] text-[#2C2C2C]'}`}>
      <AnimatePresence>
        {feedbackNotice ? (
          <motion.div
            initial={{ opacity: 0, y: -10 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -10 }}
            className={cn(
              'fixed left-1/2 top-20 z-[90] w-[calc(100%-48px)] max-w-[360px] -translate-x-1/2 rounded-2xl border px-4 py-3 text-center font-sans text-xs font-medium shadow-lg backdrop-blur-xl',
              isDarkMode
                ? 'border-emerald-300/20 bg-[#1C2B25]/92 text-emerald-100'
                : 'border-emerald-200 bg-emerald-50/95 text-emerald-800',
            )}
          >
            {feedbackNotice}
          </motion.div>
        ) : null}
      </AnimatePresence>
      {/* Top Nav */}
      <motion.header 
        initial={{ y: 0 }}
        animate={{ y: 0 }}
        transition={{ duration: 0 }}
        className={`reader-bar fixed top-0 left-0 right-0 max-w-[480px] mx-auto h-16 backdrop-blur-lg flex min-w-0 items-center justify-between gap-1 px-4 z-40 font-sans border-b transition-colors duration-200 ${isDarkMode ? 'bg-[#151518]/80 border-gray-800/50' : 'bg-[#F9F8F6]/80 border-gray-200/30'}`}
      >
        <button onClick={onBack} className={`p-2 -ml-2 rounded-full transition-colors ${isDarkMode ? 'hover:bg-gray-800/50' : 'hover:bg-gray-200/50'}`}>
          <ChevronLeft className={`w-6 h-6 ${isDarkMode ? 'text-gray-300' : 'text-gray-800'}`} />
        </button>
        <span className={`min-w-0 flex-1 truncate text-sm font-medium ${isDarkMode ? 'text-gray-400' : 'text-gray-500'}`} title={readingTitle}>
          <MathRichText text={readingTitle} inline compact />
        </span>
        
        <div className="hidden shrink-0 items-center gap-1 sm:flex">
          {hasOriginalPdfSource(currentReadingDocument) && (
            <DualPaneModeToggle
              layoutMode={layoutMode}
              onLayoutModeChange={setLayoutMode}
              isDarkMode={isDarkMode}
            />
          )}
          {!readerReadBlockReason && currentReadingDocument && (
            <TextFoldToggle
              level={textFoldLevel}
              onChange={setTextFoldLevel}
              isDarkMode={isDarkMode}
            />
          )}
          <ReaderModeToolbar
            mode={effectiveReadingMode}
            lockedImmersive={effectiveOpenMode !== 'library'}
            isDarkMode={isDarkMode}
            onChange={(nextMode) => {
              setReadingModePref(nextMode);
              saveReadingModePreference(nextMode, getOrCreateDeviceUUID());
              if (nextMode === 'sky') {
                setDismissedSkyKeys(new Set());
              }
            }}
          />
        </div>
        <div className="relative flex shrink-0 items-center gap-1">
          {classic && <button type="button" aria-label="AI 问答" aria-expanded={isReaderQaOpen} data-reader-tool
            className={cn('flex items-center gap-1 rounded-full px-2 py-2.5 text-xs font-semibold', isDarkMode ? 'text-violet-200' : 'text-[#6B46C1]')}
            onClick={() => {
              setIsTypographyOpen(false);
              setIsOutlineOpen(false);
              setReaderQaOpen(!isReaderQaOpen);
            }}>
            <MessageCircle size={17}/>AI<span className="hidden sm:inline">问答</span>
          </button>}
          {readingBlocks.length > 0 && (
            <button
              onClick={() => {
                if (isReaderQaOpen) setReaderQaOpen(false);
                setIsOutlineOpen(isReaderQaOpen || !isOutlineOpen);
                setIsTypographyOpen(false);
              }}
              aria-expanded={isOutlineOpen && !isReaderQaOpen}
              data-reader-tool
              aria-label="文章目录"
              className={`p-2 rounded-full transition-colors ${isDarkMode ? 'hover:bg-gray-800/50' : 'hover:bg-gray-200/50'}`}
            >
              <List className={`w-5 h-5 ${isDarkMode ? 'text-gray-300' : 'text-gray-800'}`} />
            </button>
          )}
          <button
            aria-label="阅读排版"
            aria-expanded={isTypographyOpen}
            data-reader-tool
            onClick={() => {
              setIsTypographyOpen(!isTypographyOpen);
              setIsOutlineOpen(false);
            }}
            className={`p-2 rounded-full transition-colors ${isDarkMode ? 'hover:bg-gray-800/50' : 'hover:bg-gray-200/50'}`}
          >
            <Type className={`w-5 h-5 ${isDarkMode ? 'text-gray-300' : 'text-gray-800'}`} />
          </button>
          {classic ? <button
            aria-label="听文章"
            onClick={() => void handleOpenPodcast()}
            className={`p-2 -mr-2 rounded-full transition-colors ${isDarkMode ? 'hover:bg-gray-800/50' : 'hover:bg-gray-200/50'}`}
          >
            <Headphones className={`w-5 h-5 ${isDarkMode ? 'text-gray-300' : 'text-gray-800'}`} />
          </button> : <>
            <button aria-label="更多阅读工具" className="p-2" onClick={() => moreTools.current?.showModal()}><ReaderMore size={21}/></button>
            <dialog ref={moreTools} aria-label="阅读工具" onClick={e=>{if (e.target===e.currentTarget) moreTools.current?.close();}}
              className={cn('m-auto w-[min(90vw,350px)] rounded-3xl p-0 shadow-xl backdrop:bg-black/30',isDarkMode?'bg-[#24242c] text-white':'bg-white text-slate-800')}>
              <div className="space-y-2 p-5 text-sm">
                <div className="flex items-center justify-between"><b>阅读工具</b><button aria-label="关闭阅读工具" onClick={()=>moreTools.current?.close()}><X size={18}/></button></div>
                <button className="flex w-full items-center gap-3 rounded-xl p-3 hover:bg-violet-400/10" onClick={()=>{
                  moreTools.current?.close(); setIsOutlineOpen(false); setIsTypographyOpen(false); setReaderQaOpen(true);
                }}><MessageCircle size={18}/>AI 问答</button>
                <button className="flex w-full items-center gap-3 rounded-xl p-3 hover:bg-violet-400/10" onClick={()=>{
                  moreTools.current?.close();void handleOpenPodcast();
                }}><Headphones size={18}/>听文章</button>
              </div>
            </dialog>
          </>}

          {/* Outline Popover */}
          <AnimatePresence>
            {isOutlineOpen && !isReaderQaOpen && readingBlocks.length > 0 && (
              <motion.div
                initial={{ opacity: 0, x: -12 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: -12 }}
                transition={{ duration: 0.22, ease: [0.2, 0.75, 0.25, 1] }}
                className={`reader-outline absolute top-14 right-0 w-72 max-h-[60vh] overflow-y-auto rounded-2xl shadow-[0_20px_40px_rgba(0,0,0,0.15)] p-3 border backdrop-blur-2xl ${isDarkMode ? 'bg-[#1C1C1E]/90 border-gray-800' : 'bg-white/90 border-gray-100'}`}
              >
                <ReaderOutlineContents key={renderDocumentKey} items={outlineItems} onJump={jumpToOutlineParagraph}
                  activeId={readingBlocks[outlineIndex]?.id ?? null} blocks={readingBlocks} currentIndex={outlineIndex} />
              </motion.div>
            )}
          </AnimatePresence>

          {/* Typography Popover */}
          <AnimatePresence>
            {isTypographyOpen && (
              <motion.div 
                initial={{ opacity: 0, y: 10, scale: 0.95 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: 10, scale: 0.95 }}
                className={`absolute top-14 right-0 w-64 rounded-2xl shadow-[0_20px_40px_rgba(0,0,0,0.15)] p-4 border backdrop-blur-2xl ${isDarkMode ? 'bg-[#1C1C1E]/90 border-gray-800' : 'bg-white/90 border-gray-100'}`}
              >
                {/* Theme Toggle */}
                <div className="flex items-center justify-between mb-6">
                  <span className={`text-sm font-medium ${isDarkMode ? 'text-gray-300' : 'text-gray-600'}`}>外观</span>
                  <div 
                    className={`relative w-16 h-8 rounded-full cursor-pointer flex items-center px-1 transition-colors duration-500 ${isDarkMode ? 'bg-gray-800' : 'bg-gray-200'}`}
                    onClick={toggleTheme}
                  >
                    <motion.div 
                      className={`absolute w-6 h-6 rounded-full flex items-center justify-center shadow-sm ${isDarkMode ? 'bg-[#2C2C2E]' : 'bg-white'}`}
                      animate={{ x: isDarkMode ? 32 : 0 }}
                      transition={{ type: "spring", stiffness: 400, damping: 25 }}
                    >
                      {isDarkMode ? (
                        <Moon className="w-3.5 h-3.5 text-gray-300" />
                      ) : (
                        <Sun className="w-3.5 h-3.5 text-gray-600" />
                      )}
                    </motion.div>
                  </div>
                </div>

                {/* Font Size Slider */}
                <div className="space-y-3">
                  <div className="flex justify-between items-center">
                    <span className={`text-sm font-medium ${isDarkMode ? 'text-gray-300' : 'text-gray-600'}`}>字号</span>
                    <span className={`text-xs tabular-nums ${isDarkMode ? 'text-gray-500' : 'text-gray-400'}`}>{fontSize}px</span>
                  </div>
                  <div className="flex items-center gap-3">
                    <span className={`text-sm ${isDarkMode ? 'text-gray-500' : 'text-gray-400'}`}>A</span>
                    <input
                      type="range"
                      min={FONT_SIZE_MIN}
                      max={FONT_SIZE_MAX}
                      value={fontSize}
                      onChange={(e) => setFontSize(Number(e.target.value))}
                      className="flex-1 h-1.5 bg-gray-200 dark:bg-gray-700 rounded-lg appearance-none cursor-pointer accent-[#6B46C1]"
                    />
                    <span className={`text-lg ${isDarkMode ? 'text-gray-500' : 'text-gray-400'}`}>A</span>
                  </div>
                </div>

                {/* Line Height */}
                <div className="mt-6 space-y-2">
                  <span className={`text-sm font-medium ${isDarkMode ? 'text-gray-300' : 'text-gray-600'}`}>行距</span>
                  <div className={`flex rounded-xl p-1 ${isDarkMode ? 'bg-gray-800' : 'bg-gray-100'}`}>
                    {LINE_HEIGHT_OPTIONS.map((option, index) => (
                      <button
                        key={option}
                        onClick={() => updateReadingPreferences({ lineHeight: option })}
                        className={`flex-1 rounded-lg py-1.5 text-xs font-medium transition-colors ${
                          readingPreferences.lineHeight === option
                            ? isDarkMode
                              ? 'bg-[#2C2C2E] text-gray-100 shadow-sm'
                              : 'bg-white text-gray-900 shadow-sm'
                            : isDarkMode
                              ? 'text-gray-500'
                              : 'text-gray-500'
                        }`}
                      >
                        {['紧凑', '标准', '宽松'][index]}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Paragraph Spacing */}
                <div className="mt-5 space-y-2">
                  <span className={`text-sm font-medium ${isDarkMode ? 'text-gray-300' : 'text-gray-600'}`}>段落密度</span>
                  <div className={`flex rounded-xl p-1 ${isDarkMode ? 'bg-gray-800' : 'bg-gray-100'}`}>
                    {(['compact', 'standard', 'relaxed'] as ParagraphSpacing[]).map((option, index) => (
                      <button
                        key={option}
                        onClick={() => updateReadingPreferences({ paragraphSpacing: option })}
                        className={`flex-1 rounded-lg py-1.5 text-xs font-medium transition-colors ${
                          readingPreferences.paragraphSpacing === option
                            ? isDarkMode
                              ? 'bg-[#2C2C2E] text-gray-100 shadow-sm'
                              : 'bg-white text-gray-900 shadow-sm'
                            : 'text-gray-500'
                        }`}
                      >
                        {['紧凑', '标准', '宽松'][index]}
                      </button>
                    ))}
                  </div>
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      </motion.header>

      {/* Content */}
      <div ref={readerColumn} className="reader-column" data-panel={columnPanel}>
      <DualPaneReaderShell
        docId={currentReadingDocument?.id || ''}
        fileName={currentReadingDocument?.source_file_name || undefined}
        layoutMode={hasOriginalPdfSource(currentReadingDocument) && currentReadingDocument?.id ? layoutMode : 'markdown'}
        onLayoutModeChange={setLayoutMode}
        targetPage={resolvePageNumberForParagraph(
          activeParagraphText || '',
          currentReadingDocument?.structured_blocks_meta,
        )}
        isDarkMode={isDarkMode}
      >
      <main
        className={`min-w-0 pt-24 pb-32 px-6 ${resolveReadingWidthClass(readingPreferences.readingWidth)} mx-auto`}
        style={{ fontSize: `${fontSize}px` }}
        onPointerUp={handleReaderTextSelection}
      >
        {!readerReadBlockReason && (
          <div className={cn(
            'flex flex-wrap items-center gap-1.5 pb-4 font-sans sm:hidden',
            isDarkMode ? 'text-gray-200' : 'text-gray-700',
          )}>
            {hasOriginalPdfSource(currentReadingDocument) && (
              <DualPaneModeToggle
                layoutMode={layoutMode}
                onLayoutModeChange={setLayoutMode}
                isDarkMode={isDarkMode}
              />
            )}
            {currentReadingDocument && (
              <TextFoldToggle
                level={textFoldLevel}
                onChange={setTextFoldLevel}
                isDarkMode={isDarkMode}
              />
            )}
            <ReaderModeToolbar
              mode={effectiveReadingMode}
              lockedImmersive={effectiveOpenMode !== 'library'}
              isDarkMode={isDarkMode}
              onChange={(nextMode) => {
                setReadingModePref(nextMode);
                saveReadingModePreference(nextMode, getOrCreateDeviceUUID());
                if (nextMode === 'sky') setDismissedSkyKeys(new Set());
              }}
            />
          </div>
        )}
        <h1 className={`text-[1.65em] font-bold ${webSourceUrl ? 'mb-5' : 'mb-10'} leading-[1.3] font-sans tracking-tight transition-colors duration-200 ${isDarkMode ? 'text-gray-100' : 'text-gray-900'}`}>
          <MathRichText text={readingTitle} inline compact />
        </h1>

        {bookmarkUrl && (
          <a href={bookmarkUrl} target="_blank" rel="noopener noreferrer"
            className="inline-block text-sm font-medium underline underline-offset-4">
            打开文中链接 · {new URL(bookmarkUrl).hostname} ↗
          </a>
        )}
        {currentReadingDocumentId && !degradedNotice && readingSourceContent && readingBlocks.length > 0 && (
          <ReaderIdeas key={currentReadingDocumentId} id={currentReadingDocumentId}>
          <Exploration nearby={nearby} onConnect={(question, hit) => saveConnection(readingBlocks[0].id, question, hit)}
            key={currentReadingDocumentId} docId={currentReadingDocumentId}
            context={readingSourceContent}
            onSave={(idea,intent) => saveIdea(readingBlocks[0].id, intent, idea)} />
          </ReaderIdeas>
        )}
        {degradedNotice ? (
          <DegradedNoticeCard notice={degradedNotice} sourceUrl={webSourceUrl} isDarkMode={isDarkMode} />
        ) : null}

        {webSourceUrl ? (
          <>
            <WebSourceCard
              sourceUrl={webSourceUrl}
              parseStatus={degradedNotice ? 'degraded' : currentReadingDocument?.parse_status}
              isDarkMode={isDarkMode}
            />
            <WebImportFeedback
              selected={webImportFeedback}
              onFeedback={handleRecordWebImportFeedback}
              isDarkMode={isDarkMode}
            />
          </>
        ) : null}

        {currentReadingDocument?.document_type === 'voice_note' && parsedVoiceNote?.audioUrl ? (
          <VoiceNoteCard
            title={readingTitle}
            audioUrl={parsedVoiceNote.audioUrl}
            durationSec={parsedVoiceNote.durationSec}
            note={parsedVoiceNote.note}
            isDarkMode={isDarkMode}
            preload={effectiveReadingMode === 'immersive' || effectiveOpenMode !== 'library' ? 'none' : 'metadata'}
          />
        ) : null}

        {currentReadingDocument && !degradedNotice ? (
          <div className="mb-3 flex flex-wrap items-center gap-2 font-sans text-xs">
            <span className="opacity-60">资料用途：</span>
            {(['study', 'record'] as const).map((purpose) => {
              const active = (currentReadingDocument.document_purpose || 'study') === purpose;
              return (
                <button
                  key={purpose}
                  type="button"
                  disabled={purposeSaving}
                  aria-pressed={active}
                  onClick={async () => {
                    if (active) return;
                    setPurposeSaving(true);
                    try {
                      await updateDocumentPurpose(currentReadingDocument.id, purpose);
                      setCurrentReadingDocument({
                        ...currentReadingDocument,
                        document_purpose: purpose,
                      });
                    } finally {
                      setPurposeSaving(false);
                    }
                  }}
                  className={cn(
                    'min-h-9 rounded-full border px-2.5 py-1.5 text-[11px] font-medium transition-colors disabled:opacity-60',
                    active
                      ? isDarkMode
                        ? 'border-[#A78BFA]/50 bg-[#6B46C1]/25 text-[#DDD6FE]'
                        : 'border-[#6B46C1]/40 bg-[#F5F3FF] text-[#5B21B6]'
                      : isDarkMode
                        ? 'border-white/10 text-gray-400 hover:text-gray-200'
                        : 'border-black/10 text-gray-500 hover:text-gray-800',
                  )}
                >
                  {purpose === 'study' ? '学习主材料' : '参考记录'}
                </button>
              );
            })}
          </div>
        ) : null}

        {currentReadingDocument && !degradedNotice ? (
          <IndexabilityGateBanner
            document={currentReadingDocument}
            openMode="library"
            isDarkMode={isDarkMode}
            onOverrideSuccess={(next) => {
              setCurrentReadingDocument({
                ...currentReadingDocument,
                indexability_level: next.indexability_level as 'recommended' | 'caution' | 'blocked',
                indexability_override: next.indexability_override,
                rag_status: next.rag_status,
              });
            }}
          />
        ) : null}

        {currentReadingDocument && isImageOrHandwrittenDocument(currentReadingDocument) ? (
          <HandwrittenCardViewer
            document={currentReadingDocument}
            isDarkMode={isDarkMode}
            allowRemoteFetch={!isPassiveCloudBlocked() && effectiveOpenMode === 'library'}
          />
        ) : null}

        {readerReadBlockReason ? (
          <section
            className={cn(
              'mb-8 rounded-[28px] border px-5 py-5 font-sans shadow-[0_18px_48px_rgba(0,0,0,0.10)] backdrop-blur-2xl',
              isDarkMode ? 'border-amber-300/20 bg-amber-500/10 text-amber-100' : 'border-amber-200 bg-amber-50 text-amber-900',
            )}
          >
            <div className="flex items-start gap-3">
              <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0" />
              <div>
                <h2 className="text-base font-semibold">暂不可阅读</h2>
                <p className="mt-2 text-sm leading-6 opacity-85">{readerReadBlockReason}</p>
              </div>
            </div>
          </section>
        ) : null}

        {currentReadingDocument?.document_type === 'voice_note' && parsedVoiceNote?.aiSummary ? (
          <section
            className={cn(
              'mb-8 overflow-hidden rounded-[28px] border px-5 py-5 shadow-[0_18px_48px_rgba(0,0,0,0.10)] backdrop-blur-2xl',
              isDarkMode ? 'border-white/10 bg-[#1B1D22]/82' : 'border-[#D6DCE8] bg-white/84',
            )}
          >
            <div className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.24em] text-[#6B46C1]">
              <Sparkles className="h-3.5 w-3.5" />
              AI 总结
            </div>
            <button
              onClick={() => setIsVoiceSummaryExpanded((prev) => !prev)}
              className="mt-3 w-full text-left"
            >
              <p
                className={cn(
                  'text-[15px] leading-7 transition-all',
                  !isVoiceSummaryExpanded && 'line-clamp-3',
                  isDarkMode ? 'text-gray-300' : 'text-[#41526A]',
                )}
              >
                {parsedVoiceNote.aiSummary}
              </p>
              <span className={cn('mt-3 inline-flex text-xs font-medium', isDarkMode ? 'text-[#B9C7E6]' : 'text-[#5B74A3]')}>
                {isVoiceSummaryExpanded ? '收起总结' : '展开查看全文'}
              </span>
            </button>
          </section>
        ) : null}

        {currentReadingDocument?.document_type === 'voice_note' && !readerReadBlockReason ? (
          <div className="mb-6 flex items-center gap-2 text-[#6B46C1]">
            <FileText className="h-4 w-4" />
            <span className="text-[11px] font-semibold uppercase tracking-[0.24em]">ASR 转写</span>
          </div>
        ) : null}

        {!readerReadBlockReason && textFoldLevel === 'l3_full' && currentReadingDocument && effectiveOpenMode === 'library' && readingBlocks.length > 0 ? (
          <ReaderTranslationBar
            viewMode={translationViewMode}
            targetLang={translationTargetLang}
            status={translationStatus}
            translatedCount={translationProgress.translatedCount}
            totalTranslatable={translationProgress.totalTranslatable}
            error={translationError}
            isDarkMode={isDarkMode}
            onViewModeChange={(nextMode) => {
              setTranslationError(null);
              if (nextMode !== 'original' && translationStatus === 'paused') {
                setTranslationStatus('idle');
              }
              setTranslationViewMode(nextMode);
            }}
            onTargetLangChange={(nextLang) => {
              setTranslationError(null);
              setTranslationStatus('idle');
              setTranslationTargetLang(nextLang);
            }}
            onTogglePause={handleToggleTranslationPause}
            onRetry={() => {
              setTranslationError(null);
              setTranslationStatus('idle');
              setTranslationRetryNonce((n) => n + 1);
            }}
            onClearTranslations={handleClearCurrentTranslations}
          />
        ) : null}

        {!readerReadBlockReason && textFoldLevel !== 'l3_full' && currentReadingDocument ? (
          <TextFoldView
            docId={currentReadingDocument.id}
            title={readingTitle}
            level={textFoldLevel}
            blocks={readingBlocks}
            documentPurpose={currentReadingDocument.document_purpose}
            isDarkMode={isDarkMode}
            allowRemoteFetch={!isPassiveCloudBlocked() && effectiveOpenMode === 'library'}
            onJumpToAnchor={(anchorId) => {
              setTextFoldLevel('l3_full');
              if (!anchorId) return;
              // P2-07: ensure progressively rendered long documents expand to the target block first.
              const targetIndex = resolveParagraphRenderIndex(anchorId);
              if (targetIndex >= 0) {
                ensureReaderBlockIndexRendered(targetIndex);
              }
              window.requestAnimationFrame(() => {
                if (!scrollReaderParagraphNodeIntoView(anchorId, 'center')) {
                  window.requestAnimationFrame(() => {
                    scrollReaderParagraphNodeIntoView(anchorId, 'center');
                  });
                }
              });
            }}
          />
        ) : !readerReadBlockReason ? <div
          className={`${resolveParagraphSpacingClass(readingPreferences.paragraphSpacing)} tracking-[0.02em] transition-colors duration-700 ${isDarkMode ? 'text-[#D0D0D0]' : 'text-[#2C2C2C]'}`}
          style={{ lineHeight: readingPreferences.lineHeight }}
        >
          {renderedReadingBlocks.map((block, blockIndex) => {
            const isWormholeHit = wormholeParagraphId === block.id;
            const shouldShowRagVisibility = activeParagraphId === block.id;
            return (
              <Fragment key={block.id}>
              <ReaderBlockView
                block={block}
                isDarkMode={isDarkMode}
                isDeferred={shouldDeferReaderBlock(blockIndex, isWormholeHit || shouldShowRagVisibility)}
                isWormholeHit={isWormholeHit}
                shouldShowRagVisibility={shouldShowRagVisibility}
                ragRenderKey={shouldShowRagVisibility ? activeRagRenderKey : ''}
                ragVisibilityStatus={ragVisibilityStatus}
                annotationItems={annotationsByParagraphId[block.id]}
                documentImageAssetsVersion={documentImageAssetsVersion}
                renderBlockBody={renderBlockBody}
                renderRagVisibilityStatus={renderRagVisibilityStatus}
                onRecallJump={jumpToRecall}
                onRemoveAnnotation={handleRemoveAnnotation}
                translationViewMode={translationViewMode}
                translatedText={resolveBlockTranslationText(block, translationsByAnchor)}
                isTranslationPending={translationStatus === 'translating' || translationStatus === 'loading_cache'}
                isTranslationSkipped={isSkippableTranslationBlock(block.markdown || '')}
              />
              {incoming.get(block.id)?.map(item => (
                <button key={item.id} onClick={() => jumpToRecall(item.docId, item.paragraphPreview)}
                  className="mt-2 block w-full rounded-xl border border-teal-500/30 bg-teal-500/5 p-3 text-left font-sans text-sm leading-6 tracking-normal">
                  <span className="block text-xs opacity-75">从这里回到《{findDocumentById(item.docId)?.title}》 ↗</span>
                  {item.question}
                </button>
              ))}
              {discovery?.id === block.id && !incoming.has(block.id) &&
                !annotationsByParagraphId[block.id]?.some(a => a.sourceDocId === discovery.hit.docId) && (
                  <Rediscovery key={currentReadingDocumentId + discovery.hit.docId} hit={discovery.hit}
                    save={question => saveConnection(block.id, question, discovery.hit)} jump={jumpToRecall} />
                )}
              </Fragment>
            );
          })}
          {isProgressiveReaderRenderEnabled && !isProgressiveReaderRenderComplete ? (
            <div
              ref={progressiveLoadSentinelRef}
              className={cn(
                'py-8 text-center text-[12px] font-sans',
                isDarkMode ? 'text-gray-500' : 'text-gray-400',
              )}
            >
              正在继续载入正文 {Math.min(renderedBlockLimit, readingBlocks.length)} / {readingBlocks.length}
            </div>
          ) : null}
        </div> : null}
      </main>
      </DualPaneReaderShell>
      </div>
      <div aria-hidden="true" className="reader-bottom-fade" />

      {renderRagDebugPanel()}

      {/* Selection annotation bar */}
      <AnimatePresence>
        {pendingSelection && (
          <motion.div
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 20 }}
            className={cn(
              'fixed bottom-24 left-5 right-5 z-[58] mx-auto max-h-[65dvh] overflow-y-auto max-w-[456px] rounded-[20px] border p-3 font-sans shadow-[0_16px_48px_rgba(0,0,0,0.18)] backdrop-blur-2xl',
              isDarkMode ? 'bg-[#1B1D22]/92 text-gray-100 border-[#5C6683]/28' : 'bg-white/95 text-gray-800 border-[#A9B5C8]/40',
            )}
          >
            <div className="flex items-start gap-2">
              <p className={cn('min-w-0 flex-1 truncate text-xs leading-5', isDarkMode ? 'text-gray-300' : 'text-gray-600')}>
                「{pendingSelection.text}」
              </p>
              <button
                type="button"
                aria-label="取消选区"
                onClick={clearPendingSelection}
                className={cn('shrink-0 rounded-full p-1 transition-colors', isDarkMode ? 'hover:bg-white/10 text-gray-400' : 'hover:bg-black/5 text-gray-500')}
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
            {isRecallOpen && currentReadingDocumentId ? (
              <RecallPicker nearby={nearby} onConnect={(question, hit) => {
                  const ok = saveConnection(pendingSelection.paragraphId, question, hit, pendingSelection.text);
                  if (ok) clearPendingSelection();
                  return ok;
                }} key={pendingSelection.paragraphId + pendingSelection.text}
                onQuestion={question => {
                  const saved = addReaderAnnotation({
                    kind: 'qa_excerpt', docId: currentReadingDocumentId,
                    paragraphId: pendingSelection.paragraphId,
                    paragraphIndex: resolveParagraphIndex(pendingSelection.paragraphId),
                    paragraphPreview: readingTextByParagraphId.get(pendingSelection.paragraphId),
                    selectedText: pendingSelection.text, question, note: '待补原文',
                  });
                  if (!saved) return showSourceJumpNotice('问题保存失败，请检查批注数量和本机空间');
                  refreshAnnotations();
                  clearPendingSelection();
                  showSourceJumpNotice('已记下问题，可在书架的联想记录中补充原文');
                }}
                onIdea={(question, idea) => saveIdea(pendingSelection.paragraphId, question || pendingSelection.text, idea, pendingSelection.text)}
                documents={documents} docId={currentReadingDocumentId} text={pendingSelection.text}
                onSave={(question, source) => {
                  const saved = addReaderAnnotation({
                    kind: 'recall', docId: currentReadingDocumentId,
                    paragraphId: pendingSelection.paragraphId,
                    paragraphIndex: resolveParagraphIndex(pendingSelection.paragraphId),
                    paragraphPreview: readingTextByParagraphId.get(pendingSelection.paragraphId),
                    selectedText: pendingSelection.text, question,
                    sourceDocId: source.docId, sourceTitle: source.title, note: source.excerpt,
                  });
                  if (!saved) {
                    showSourceJumpNotice(isReaderAnnotationLimitReached(currentReadingDocumentId)
                      ? '本文批注已满' : '联想保存失败，请检查本机存储空间');
                    return;
                  }
                  refreshAnnotations();
                  clearPendingSelection();
                  showSourceJumpNotice('联想已保存在原段落下方');
                }} />
            ) : isNoteInputOpen ? (
              <div className="mt-2 flex items-center gap-2">
                <input
                  autoFocus
                  value={noteDraft}
                  onChange={(event) => setNoteDraft(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') {
                      handleSaveNote();
                    }
                  }}
                  placeholder="一句话笔记（仅保存在本机）"
                  className={cn(
                    'h-9 min-w-0 flex-1 rounded-xl border px-3 text-base sm:text-sm outline-none',
                    isDarkMode
                      ? 'border-white/10 bg-black/20 text-gray-200 placeholder:text-gray-600'
                      : 'border-[#C7D2E2] bg-white text-gray-800 placeholder:text-gray-400',
                  )}
                />
                <button
                  type="button"
                  onClick={handleSaveNote}
                  disabled={!noteDraft.trim()}
                  className={cn(
                    'h-9 shrink-0 rounded-xl px-3 text-xs font-medium transition-colors disabled:opacity-40',
                    isDarkMode ? 'bg-[#6B46C1]/70 text-white' : 'bg-[#6B46C1] text-white',
                  )}
                >
                  保存
                </button>
              </div>
            ) : (
              <div className="mt-2 flex items-center gap-2">
                <button type="button" onClick={() => setRecallOpen(true)}
                  className="h-9 flex-1 rounded-xl bg-[#6B46C1] text-xs font-medium text-white">
                  {classic ? '超级联想' : '联想'}
                </button>
                <button
                  type="button"
                  onClick={handleSaveHighlight}
                  className={cn(
                    'flex h-9 flex-1 items-center justify-center gap-1.5 rounded-xl text-xs font-medium transition-colors',
                    isDarkMode ? 'bg-amber-500/15 text-amber-200 hover:bg-amber-500/25' : 'bg-amber-50 text-amber-700 hover:bg-amber-100',
                  )}
                >
                  <Highlighter className="h-3.5 w-3.5" />
                  高亮
                </button>
                <button
                  type="button"
                  onClick={() => setIsNoteInputOpen(true)}
                  className={cn(
                    'flex h-9 flex-1 items-center justify-center gap-1.5 rounded-xl text-xs font-medium transition-colors',
                    isDarkMode ? 'bg-[#6B46C1]/20 text-[#D6BCFA] hover:bg-[#6B46C1]/30' : 'bg-[#F4F0FF] text-[#6B46C1] hover:bg-[#EDE4FF]',
                  )}
                >
                  <PenLine className="h-3.5 w-3.5" />
                  一句话笔记
                </button>
              </div>
            )}
          </motion.div>
        )}
      </AnimatePresence>

      {/* Source jump notice */}
      <AnimatePresence>
        {sourceJumpNotice && (
          <motion.div
            initial={{ opacity: 0, y: 16 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 16 }}
            className={cn(
              'fixed bottom-24 left-1/2 z-[90] -translate-x-1/2 rounded-full border px-4 py-2 text-xs font-medium shadow-[0_12px_32px_rgba(0,0,0,0.18)] backdrop-blur-xl',
              isDarkMode
                ? 'border-white/12 bg-[#1C1C1E]/92 text-gray-200'
                : 'border-black/8 bg-white/95 text-gray-700',
            )}
          >
            {sourceJumpNotice}
          </motion.div>
        )}
      </AnimatePresence>

      {/* Insight Bottom Sheet */}
      <AnimatePresence>
        {isInsightOpen && currentInsight && (
          <>
            <motion.div 
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.15 }}
              onClick={closeInsight}
              className="fixed inset-0 bg-black/20 z-[60]"
            />
            <motion.div 
              {...sheetMotion(matchMedia('(min-width: 1000px) and (orientation: landscape)').matches)}
              style={insightAnchor ? { '--insight-left': `${insightAnchor.right + 12}px`, '--insight-top': `${insightAnchor.top}px` } as CSSProperties : undefined}
              className={`reader-insight fixed bottom-0 left-0 right-0 max-w-[480px] mx-auto h-[55vh] backdrop-blur-2xl rounded-t-[32px] z-[61] shadow-[0_-10px_40px_rgba(0,0,0,0.08)] flex flex-col font-sans border transition-colors duration-700 ${isDarkMode ? 'bg-[#1C1C1E]/90 border-gray-800' : 'bg-white/90 border-white/50'}`}
            >
              <div className="flex justify-center pt-4 pb-2">
                <div className={`w-12 h-1.5 rounded-full ${isDarkMode ? 'bg-gray-600' : 'bg-gray-300/80'}`} />
              </div>
              
              <div className="px-6 py-4 flex-1 overflow-y-auto hide-scrollbar">
                <div className="flex items-center gap-2 mb-5">
                  <Sparkles className="w-4 h-4 text-[#6B46C1]" />
                  <h3 className="text-xs font-bold text-gradient-ai uppercase tracking-widest">AI Insight</h3>
                </div>
                
                <div className={`leading-[1.7] text-[15px] mb-8 transition-colors duration-700 ${isDarkMode ? 'text-gray-300' : 'text-gray-700'}`}>
                  <MathRichText text={currentInsight.text} />
                </div>

                <div className={`mt-auto pt-5 border-t transition-colors duration-700 ${isDarkMode ? 'border-gray-800' : 'border-gray-200/60'}`}>
                  <h4 className={`text-[11px] font-bold mb-3 uppercase tracking-widest ${isDarkMode ? 'text-gray-500' : 'text-gray-400'}`}>溯源参考</h4>
                  <div className="flex flex-wrap gap-2">
                    {currentInsight.citations.map(citation => (
                      <button
                        key={citation.id}
                        onClick={() => {
                          if (citation.docId) {
                            void handleOpenRagSourceDoc(citation.docId, citation.content);
                          } else {
                            showSourceJumpNotice('该来源未携带文档信息，无法打开');
                          }
                        }}
                        className={`flex items-center gap-1.5 px-3.5 py-2 rounded-full text-[13px] font-medium shadow-sm border transition-all ${isDarkMode ? 'bg-gray-800/60 hover:bg-gray-800 text-gray-300 border-gray-700' : 'bg-white/60 hover:bg-white text-gray-700 border-gray-100'}`}
                      >
                        <FileText className={`w-3.5 h-3.5 ${isDarkMode ? 'text-gray-500' : 'text-gray-400'}`} />
                        {citation.title}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            </motion.div>
          </>
        )}
      </AnimatePresence>

      <AnimatePresence initial={false}>
        {isReaderQaOpen ? (
          <motion.div
            key="reader-qa-expanded"
            initial={{ opacity: 0, x: window.innerWidth >= 1000 ? 18 : 0, y: window.innerWidth >= 1000 ? 0 : 16 }}
            animate={{ opacity: 1, x: 0, y: 0, scale: 1 }}
            exit={{ opacity: 0, x: window.innerWidth >= 1000 ? 18 : 0, y: window.innerWidth >= 1000 ? 0 : 16 }}
            transition={{ duration: 0.16, ease: 'easeOut' }}
            style={{ transformOrigin: 'left bottom' }}
            className={cn(
              "reader-qa fixed left-5 right-5 bottom-5 z-[56] w-auto max-w-[456px] rounded-[24px] border backdrop-blur-2xl shadow-[0_16px_48px_rgba(0,0,0,0.18)]",
              isDarkMode ? "bg-[#1B1D22]/88 border-[#5C6683]/28" : "bg-[#F9FAFC]/90 border-[#A9B5C8]/40",
            )}
          >
            <button
              onClick={() => setReaderQaOpen(false)}
              className={cn(
                "w-full flex items-center justify-between px-4 py-3 rounded-t-[24px] text-left transition-colors",
                isDarkMode ? "hover:bg-white/5" : "hover:bg-[#EBEFF5]/70",
              )}
            >
              <span className="flex items-center gap-2 text-sm font-semibold">
                <MessageCircle className={cn("h-4 w-4", isDarkMode ? "text-[#B8C5E8]" : "text-[#60789A]")} />
                Reader AI 问答
              </span>
              <span className={cn("text-xs", isDarkMode ? "text-gray-400" : "text-gray-500")}>
                收起
              </span>
            </button>

            <div className="px-4 pb-4 space-y-3">
              <div className={cn(
                "max-h-44 overflow-y-auto hide-scrollbar rounded-2xl border px-3 py-2",
                isDarkMode ? "border-white/10 bg-black/15" : "border-[#C7D2E2]/55 bg-white/75",
              )}>
                {currentReaderQaHistory.length === 0 && !qaStreamingItem ? (
                  <p className={cn("text-xs leading-6", isDarkMode ? "text-gray-400" : "text-gray-500")}>
                    可基于“当前段 + 邻近段 + 联想片段”提问。回答会附来源标记。
                  </p>
                ) : (
                  <div className="space-y-3">
                    {qaStreamingItem && (
                      <div className="space-y-1.5">
                        <p className={cn("text-xs font-medium", isDarkMode ? "text-[#D9E2F6]" : "text-[#2F3B4F]")}>
                          Q: <MathRichText text={qaStreamingItem.question} inline compact />
                        </p>
                        <div className={cn("text-xs leading-5", isDarkMode ? "text-gray-300" : "text-gray-700")}>
                          {sanitizeReaderQaDisplayAnswer(qaStreamingItem.answer)
                            ? <MathRichText text={sanitizeReaderQaDisplayAnswer(qaStreamingItem.answer)} compact />
                            : '正在组织回答...'}
                        </div>
                        {renderReaderQaSources(qaStreamingItem.id, qaStreamingItem.sources, qaStreamingItem.ragContext)}
                        <ReaderQaMetaBadges
                          resolvedTier={qaStreamingItem.resolvedTier}
                          resolvedScope={qaStreamingItem.resolvedScope}
                          rcsScreenedCount={qaStreamingItem.rcsScreenedCount}
                          isDarkMode={isDarkMode}
                        />
                        {qaStreamingItem.degradedNote && (
                          <p className={cn("text-[11px]", isDarkMode ? "text-[#AAB8D9]" : "text-[#5F7397]")}>
                            {qaStreamingItem.degradedNote}
                          </p>
                        )}
                      </div>
                    )}
                    {currentReaderQaHistory.slice().reverse().map((item) => (
                      <div key={item.id} className="space-y-1.5">
                        <p className={cn("text-xs font-medium", isDarkMode ? "text-[#D9E2F6]" : "text-[#2F3B4F]")}>
                          Q: <MathRichText text={item.question} inline compact />
                        </p>
                        <div className={cn("text-xs leading-5", isDarkMode ? "text-gray-300" : "text-gray-700")}>
                          <MathRichText text={sanitizeReaderQaDisplayAnswer(item.answer)} compact />
                        </div>
                        <div className="flex items-center justify-end gap-2 pt-1">
                          <button
                            type="button"
                            onClick={() => handleSaveQaExcerpt(item)}
                            className={cn(
                              'flex items-center gap-1 rounded-full border px-2 py-1 text-[10px] font-medium transition-colors',
                              isDarkMode
                                ? 'border-sky-300/30 text-sky-200 hover:bg-sky-500/10'
                                : 'border-sky-200 text-sky-700 hover:bg-sky-50',
                            )}
                          >
                            <BookmarkPlus className="h-3 w-3" />
                            存摘录
                          </button>
                          {renderFeedbackButtons({
                            selected: qaFeedbackById[item.id],
                            onFeedback: (feedback) => handleRecordReaderQaFeedback(item, feedback),
                            compact: false,
                          })}
                        </div>
                        {renderReaderQaSources(item.id, item.sources, item.ragContext)}
                        <ReaderQaMetaBadges
                          resolvedTier={item.resolvedTier}
                          resolvedScope={item.resolvedScope}
                          rcsScreenedCount={item.rcsScreenedCount}
                          isDarkMode={isDarkMode}
                        />
                        {item.degradedNote && (
                          <p className={cn("text-[11px]", isDarkMode ? "text-[#AAB8D9]" : "text-[#5F7397]")}>
                            {item.degradedNote}
                          </p>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="space-y-2">
                <ReaderQaControls
                  scope={qaScope}
                  onScopeChange={setQaScope}
                  tier={qaTier}
                  onTierChange={setQaTier}
                  question={qaQuestion}
                  folderName={resolveReaderFolderScope(
                    currentReadingDocument?.id,
                    documents.filter((doc) => doc.device_uuid === getOrCreateDeviceUUID()),
                    readerFiling,
                  ).folderName}
                  folderDocCount={resolveReaderFolderScope(
                    currentReadingDocument?.id,
                    documents.filter((doc) => doc.device_uuid === getOrCreateDeviceUUID()),
                    readerFiling,
                  ).docIds.length}
                  isDarkMode={isDarkMode}
                />
                <div className="grid grid-cols-3 gap-1.5">
                  {READER_QA_ACTIONS.map(({ mode, label, question, icon: Icon }) => (
                    <button
                      key={mode}
                      type="button"
                      onClick={() => void handleSubmitReaderQa({ actionMode: mode, questionOverride: question })}
                      disabled={qaLoading}
                      title={question}
                      className={cn(
                        "inline-flex min-h-9 items-center justify-center gap-1.5 rounded-xl border px-2 py-1.5 text-[11px] font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-50",
                        isDarkMode
                          ? "border-white/10 bg-white/[0.04] text-[#D9E2F6] hover:bg-white/[0.08]"
                          : "border-[#C7D2E2] bg-white/75 text-[#4D6184] hover:bg-[#F2F5FA]",
                      )}
                    >
                      <Icon className="h-3.5 w-3.5 shrink-0" />
                      <span className="truncate">{label}</span>
                    </button>
                  ))}
                </div>
                <textarea
                  value={qaQuestion}
                  onChange={(e) => setQaQuestion(e.target.value)}
                  placeholder="问当前段落：例如‘这段方法在移动端落地时的关键约束是什么？’"
                  rows={2}
                  className={cn(
                    "w-full resize-none rounded-2xl border px-3 py-2 text-base sm:text-sm leading-6 outline-none transition-colors",
                    isDarkMode
                      ? "bg-black/20 border-white/12 text-gray-100 placeholder:text-gray-500 focus:border-[#7F93C1]"
                      : "bg-white/80 border-[#C7D2E2] text-gray-900 placeholder:text-gray-400 focus:border-[#7A90BC]",
                  )}
                />
                <div className="flex items-center justify-between gap-2">
                  <span className={cn("text-[11px]", isDarkMode ? "text-gray-500" : "text-gray-500")}>
                    上下文：当前段 + 邻近段 + Top-K 联想
                  </span>
                  <button
                    onClick={() => void handleSubmitReaderQa()}
                    disabled={qaLoading}
                    className={cn(
                      "inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-semibold transition-opacity",
                      qaLoading ? "opacity-70 cursor-not-allowed" : "opacity-100",
                      isDarkMode ? "bg-[#6E7EA8] text-white" : "bg-[#5D77A6] text-white",
                    )}
                  >
                    <Send className="h-3.5 w-3.5" />
                    {qaLoading ? '思考中...' : '提问'}
                  </button>
                </div>
                {qaError && (
                  <p className={cn("text-[11px]", isDarkMode ? "text-[#D8A9AF]" : "text-[#A24F5A]")} role="alert">
                    {qaError}
                  </p>
                )}
                {renderRagTraceSummary()}
              </div>
            </div>
          </motion.div>
        ) : null}
      </AnimatePresence>

      {/* Sky Mode Whisper Card */}
      {effectiveReadingMode === 'sky' && !isReaderQaOpen && (
        <SkyModeWhisperCard
          hits={selectSkyWhisperHits(ragHits, dismissedSkyKeys, 2)}
          titleByDocId={readerTitleByDocId}
          isDarkMode={isDarkMode}
          onOpenHit={(hit) => void handleOpenRagSourceDoc(hit.doc_id, hit.content)}
          onDismissHit={(key) =>
            setDismissedSkyKeys((prev) => {
              const next = new Set(prev);
              next.add(key);
              return next;
            })
          }
        />
      )}

      {/* Mini Player Pill */}
      <AnimatePresence>
        {currentAudioKind === 'document' && (isPlaying || currentTime > 0) && (
          <motion.div
            initial={{ opacity: 0, y: 20, scale: 0.9 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 20, scale: 0.9 }}
            className="fixed bottom-8 right-6 z-40"
          >
            <div className={cn(
              "flex items-center gap-3 px-4 py-2.5 rounded-full cursor-pointer backdrop-blur-xl shadow-[0_8px_24px_rgba(0,0,0,0.12)] border transition-colors duration-700",
              isDarkMode 
                ? "bg-[#2C2C2E]/80 border-gray-700/50" 
                : "bg-white/80 border-gray-200/50"
            )}
            onClick={() => togglePlay()}
            >
              <button 
                onClick={(e) => { e.stopPropagation(); togglePlay(); }}
                className={cn(
                  "w-7 h-7 rounded-full flex items-center justify-center transition-colors",
                  isDarkMode ? "bg-white text-black" : "bg-black text-white"
                )}
              >
                {isPlaying ? <Pause className="w-3 h-3 fill-current" /> : <Play className="w-3 h-3 fill-current ml-0.5" />}
              </button>
              
              <div className="flex items-center gap-1 h-4">
                {[...Array(4)].map((_, i) => (
                  <motion.div
                    key={i}
                    animate={{ height: isPlaying ? ['20%', '100%', '20%'] : '20%' }}
                    transition={{ duration: 0.8, repeat: Infinity, delay: i * 0.15, ease: "easeInOut" }}
                    className={cn(
                      "w-0.5 rounded-full",
                      isDarkMode ? "bg-gray-300" : "bg-gray-600"
                    )}
                  />
                ))}
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {podcastModalOpen && (
          <>
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={dismissPodcastModal}
              className="fixed inset-0 bg-black/35 z-[70] backdrop-blur-[2px]"
            />
            <motion.div
              initial={{ opacity: 0, y: 24, scale: 0.96 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 16, scale: 0.96 }}
              transition={{ type: 'spring', stiffness: 220, damping: 24 }}
              className={cn(
                "podcast-confirm fixed left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 z-[71] w-[86%] max-w-[420px] rounded-3xl border p-6 shadow-[0_24px_64px_rgba(0,0,0,0.22)] backdrop-blur-2xl",
                isDarkMode
                  ? "bg-[#1C1C1E] border-white/10"
                  : "bg-white border-[#6B46C1]/18",
              )}
            >
              <div className="relative">
                <div className="mb-4 flex items-center gap-2 text-[#6B46C1]">
                  <Sparkles className="h-4 w-4" />
                  <span className="text-[11px] tracking-[0.24em] uppercase font-semibold">Mind Sync</span>
                </div>
                <h3 className={cn("text-lg font-semibold", isDarkMode ? "text-gray-100" : "text-gray-900")}>
                  {podcastModalTitle}
                </h3>
                <p className={cn("mt-3 text-sm leading-7", isDarkMode ? "text-gray-300" : "text-gray-600")}>
                  {isClientPodcast && podcastModalCanGenerate && podcastModalTitle !== '生成请求失败' ? podcastDescription : podcastModalMessage}
                </p>
                <div className="mt-6 flex items-center justify-end gap-2">
                  <button
                    onClick={dismissPodcastModal}
                    className={cn(
                      "rounded-full px-4 py-2 text-sm font-medium transition-colors",
                      isDarkMode ? "bg-white/8 text-gray-200 hover:bg-white/14" : "bg-gray-100 text-gray-700 hover:bg-gray-200",
                    )}
                  >
                    {checkingPodcast || podcastModalCanGenerate ? '取消' : '我知道了'}
                  </button>
                  {podcastModalCanGenerate && (
                    <button
                      onClick={() => void handleConfirmGeneratePodcast()}
                      disabled={isPodcastLoading}
                      className={cn(
                        "rounded-full px-4 py-2 text-sm font-semibold transition-opacity",
                        isPodcastLoading ? "opacity-70 cursor-not-allowed" : "opacity-100",
                        "bg-gradient-ai text-white",
                      )}
                    >
                      {isPodcastLoading ? '生成中…' : '立即生成'}
                    </button>
                  )}
                </div>
              </div>
            </motion.div>
          </>
        )}
      </AnimatePresence>
    </div>
  );
}

function ReaderIdeas({id,children}:{id:string;children:React.ReactNode}) {
  const [expanded,setExpanded] = useState(()=>scheduledFor(id));
  if (classic) return <>{children}</>;
  return <div className="my-3 font-sans text-sm tracking-normal">
    <button aria-expanded={expanded} onClick={()=>setExpanded(!expanded)}
      className="flex w-fit items-center gap-2 rounded-full bg-violet-400/10 px-3 py-2 text-xs font-medium">
      <Sparkles size={14}/>联想<ExpandIdeas size={13} className={expanded?'rotate-180':''}/>
    </button>
    <div hidden={!expanded}>{children}</div>
  </div>;
}
