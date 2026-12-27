export type AestheticId = 'editorial' | 'swiss' | 'maritime';
export type ThemeMode = 'light' | 'dark';

export type ArtworkSetId = 'editorial' | 'swiss' | 'maritime';
export type ArtworkSlotId =
  | 'heroBanner'
  | 'audioCover'
  | 'mindsyncCover'
  | 'emptyState'
  | 'exploreHeader';

export type AppRoute =
  | 'home'
  | 'reader'
  | 'temp'
  | 'explore'
  | 'player'
  | 'resources'
  | 'settings';

export type DocumentKind = 'markdown' | 'pdf' | 'link' | 'voice' | 'handwritten';
export type DocumentPurpose = 'study' | 'record';
export type IndexabilityLevel = 'green' | 'yellow' | 'red';
export type ReadingMode = 'immersive' | 'sky';
export type ReaderViewMode = 'reading' | 'dual-pane' | 'handwritten';
export type TextFoldLevel = 'L1' | 'L2' | 'L3';
export type TranslationMode = 'source' | 'translated' | 'bilingual';
export type QaScope = 'document' | 'folder' | 'library' | 'general';
export type QaDepth = 'quick' | 'guided' | 'deep';
export type InspectorTab = 'clues' | 'qa' | 'tools';
export type ExploreTab = 'tree' | 'archive';
export type ResourceTab = 'overview' | 'vectors' | 'audio';

export interface FolderItem {
  id: string;
  name: string;
  description: string;
}

export interface DocumentParagraph {
  id: string;
  heading?: string;
  level?: 1 | 2 | 3;
  text: string;
  translation?: string;
  pageIndex?: number;
  figureCaption?: string;
  isKeySentence?: boolean;
  isDifficult?: boolean;
  difficultyNote?: string;
}

export interface HandwrittenCard {
  id: string;
  title: string;
  topicPrompt: string;
  tags: string[];
  summary: string;
  status: 'draft' | 'confirmed';
  updatedAt: string;
}

export interface VoiceNoteMeta {
  durationSec: number;
  recordedAt: string;
  waveform: number[];
  transcript: string;
  summary: string;
}

export interface DocumentItem {
  id: string;
  title: string;
  subtitle: string;
  kind: DocumentKind;
  purpose: DocumentPurpose;
  folderId: string;
  sourceLabel: string;
  sourceUrl?: string;
  createdAt: string;
  updatedAt: string;
  readProgress: number; // 0..100
  lastParagraphId?: string;
  parseStatus: 'ready' | 'processing' | 'degraded';
  ragStatus: 'ready' | 'pending' | 'skipped';
  vectorChunks: number;
  wordCount: number;
  readingMinutes: number;
  indexability: IndexabilityLevel;
  indexabilityReason?: string;
  hasPdfDualPane?: boolean;
  pdfPageCount?: number;
  hasTranslation?: boolean;
  translationLang?: string;
  paragraphs: DocumentParagraph[];
  studyMapSummary: {
    overview: string;
    keyConcepts: string[];
    hardPoints: { paragraphId: string; title: string; note: string }[];
  };
  handwrittenCard?: HandwrittenCard;
  voiceNote?: VoiceNoteMeta;
  podcastAvailable?: boolean;
}

export interface RagClueItem {
  id: string;
  sourceDocId: string;
  sourceDocTitle: string;
  targetParagraphId: string;
  excerpt: string;
  provenance: string;
  channel: 'local_minilm' | 'cloud_semantic';
  score: number;
  reason: string;
  feedback?: 'helpful' | 'inaccurate';
}

export interface QaCitation {
  docId: string;
  docTitle: string;
  paragraphId: string;
  snippet: string;
  pageIndex?: number;
}

export interface QaMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  scope: QaScope;
  depth: QaDepth;
  providerLabel?: string; // Cloud / BYOK only (no BlueLM)
  citations?: QaCitation[];
  createdAt: string;
}

export interface LocalAnnotation {
  id: string;
  docId?: string;
  docTitle?: string;
  paragraphId?: string;
  quote: string;
  note: string;
  sourceUnarchived?: boolean;
  sourceProvenance?: string;
  createdAt: string;
}

export interface ConfirmedTermEntry {
  id: string;
  left: string;
  right: string;
  domain: string;
  sourceDocTitle: string;
  status: 'active' | 'revoked';
  createdAt: string;
}

export interface ReadLaterFile {
  id: string;
  fileName: string;
  mimeType: 'application/pdf' | 'image/png';
  sizeMB: number;
  pages: number;
  receivedFrom: '微信' | 'QQ' | '系统分享';
  receivedAt: string;
  summaryHint: string;
  samplePages: { page: number; heading: string; body: string }[];
}

export interface ActionChecklistItem {
  id: string;
  text: string;
  done: boolean;
  origin: string;
}

export interface PodcastSegment {
  id: string;
  speaker: '林舟' | '沈知';
  timeSec: number;
  text: string;
  anchorDocId: string;
  anchorParagraphId: string;
}

export interface PodcastTrack {
  id: string;
  kind: 'document' | 'mind_sync';
  title: string;
  subtitle: string;
  docId?: string;
  durationSec: number;
  cachedLocally: boolean;
  sizeMB: number;
  updatedAt: string;
  segments: PodcastSegment[];
}

export interface MindSyncArchiveItem {
  id: string;
  month: string;
  title: string;
  periodLabel: string;
  docCount: number;
  keywords: string[];
  unread: boolean;
  summary: string;
  trackId: string;
}

export interface InsightNode {
  id: string;
  label: string;
  kind: 'topic' | 'document';
  x: number;
  y: number;
  docId?: string;
  summary: string;
  evidence: { docId: string; docTitle: string; paragraphId: string; snippet: string; figure?: string }[];
}

export interface InsightEdge {
  id: string;
  from: string;
  to: string;
  label: string;
}

export interface LocalVectorDocEntry {
  docId: string;
  title: string;
  chunks: number;
  sizeKB: number;
  lastAccessed: string;
  status: 'active' | 'evicted';
}

export interface ByokConfig {
  enabled: boolean;
  protocol: 'openai' | 'anthropic';
  baseUrl: string;
  model: string;
  apiKeyMask: string;
  lastTestStatus: 'idle' | 'testing' | 'ok' | 'error';
  lastTestLatencyMs?: number;
}
