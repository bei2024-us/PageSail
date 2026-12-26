import type { RagHitSourceValue, RagInlineHit } from '../types/rag';
import type { ReaderQaSource } from '../types/readerQa';
import { loadByokConfig } from '../lib/byokPreferences';

const RAG_USER_EVENT_KEY = 'readverse.offline.rag-user-events.v1';
const DEVICE_UUID_KEY = 'readverse_device_uuid';
const MAX_RAG_USER_EVENTS = 500;
const MAX_TEXT_PREVIEW_CHARS = 500;
const MAX_HITS_PER_EVENT = 5;
const CREDENTIAL_PATTERNS = [
  /(?<![A-Za-z0-9_-])sk-[A-Za-z0-9_-]{20,}/g,
  /(?<![A-Za-z0-9_-])AKIA[0-9A-Z]{16}/g,
  /(?<![A-Za-z0-9_-])ghp_[A-Za-z0-9]{36}/g,
  /(?<![A-Za-z0-9_-])eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}/g,
  /(?:\bBearer\s+[A-Za-z0-9._-]{20,})/gi,
];

export type RagUserFeedbackValue = 'helpful' | 'not_helpful';

export type RagUserEventKind =
  | 'rag_exposure'
  | 'rag_hit_open'
  | 'rag_feedback'
  | 'reader_qa_submit'
  | 'reader_qa_answer'
  | 'reader_qa_feedback'
  | 'web_import_feedback';

export type RagUserEventHit = {
  docId: string;
  chunkId: string | null;
  source: RagHitSourceValue | null;
  score: number | null;
  embeddingScore: number | null;
  rerankScore: number | null;
  sectionTitle: string | null;
  contentType: string | null;
  contentPreview: string;
};

export type RagUserEventSource = {
  docId: string;
  title: string;
  sourceType: 'current_doc' | 'rag_doc';
  ragHitSource: RagHitSourceValue | null;
  snippetPreview: string;
};

export type RagUserEvent = {
  id: string;
  kind: RagUserEventKind;
  createdAt: string;
  deviceUuid: string | null;
  documentId: string | null;
  documentTitle: string | null;
  paragraphId: string | null;
  paragraphPreview: string;
  hitSource: RagHitSourceValue | null;
  hitCount: number;
  hits: RagUserEventHit[];
  feedback?: RagUserFeedbackValue;
  qaItemId?: string | null;
  question?: string;
  answerPreview?: string;
  usedRag?: boolean;
  sources?: RagUserEventSource[];
  stage?: string | null;
  sourceUrl?: string | null;
  qualityStatus?: string | null;
};

export type RagUserEventInput = Omit<RagUserEvent, 'id' | 'createdAt' | 'deviceUuid'> & {
  id?: string;
  createdAt?: string;
  deviceUuid?: string | null;
};

export type RagUserEventSummary = {
  total: number;
  byKind: Record<RagUserEventKind, number>;
  feedback: {
    helpful: number;
    notHelpful: number;
  };
  latestAt: string | null;
};

export type RagUserFeedbackDebugHooks = {
  read: () => RagUserEvent[];
  clear: () => void;
  exportJson: () => string;
  summary: () => RagUserEventSummary;
};

declare global {
  interface Window {
    __readverseRagUserEvents?: RagUserFeedbackDebugHooks;
  }
}

const getStorage = (): Storage | null => {
  if (typeof window === 'undefined') {
    return null;
  }
  return window.localStorage;
};

const createEventId = (): string => {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `rag_evt_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
};

const readDeviceUuid = (): string | null => {
  const storage = getStorage();
  return storage?.getItem(DEVICE_UUID_KEY) || null;
};

const activeByokApiKey = (): string | null => {
  const apiKey = loadByokConfig(undefined, readDeviceUuid() ?? undefined).apiKey.trim();
  return apiKey.length >= 6 ? apiKey : null;
};

export const redactRagUserText = (value: string): string => {
  let redacted = value;
  for (const pattern of CREDENTIAL_PATTERNS) {
    redacted = redacted.replace(pattern, '[REDACTED]');
  }
  const apiKey = activeByokApiKey();
  return apiKey ? redacted.split(apiKey).join('[REDACTED]') : redacted;
};

const compactText = (value: string | null | undefined, limit = MAX_TEXT_PREVIEW_CHARS): string => {
  const normalized = redactRagUserText(String(value ?? '').replace(/\s+/g, ' ').trim());
  if (normalized.length <= limit) {
    return normalized;
  }
  return normalized.slice(0, Math.max(0, limit - 1)).trimEnd();
};

const toNullableString = (value: unknown): string | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = redactRagUserText(value.trim());
  return trimmed || null;
};

const toNullableNumber = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null;

const normalizeFeedback = (value: unknown): RagUserFeedbackValue | undefined =>
  value === 'helpful' || value === 'not_helpful' ? value : undefined;

const isEventKind = (value: unknown): value is RagUserEventKind =>
  value === 'rag_exposure' ||
  value === 'rag_hit_open' ||
  value === 'rag_feedback' ||
  value === 'reader_qa_submit' ||
  value === 'reader_qa_answer' ||
  value === 'reader_qa_feedback' ||
  value === 'web_import_feedback';

const normalizeHitSource = (value: unknown): RagHitSourceValue | null => {
  if (value === 'bm25_local' || value === 'on_device_vector' || value === 'cloud' || value === 'local') {
    return value;
  }
  return null;
};

const normalizeHit = (value: unknown): RagUserEventHit | null => {
  if (!value || typeof value !== 'object') {
    return null;
  }
  const hit = value as Partial<RagUserEventHit>;
  const docId = toNullableString(hit.docId);
  if (!docId) {
    return null;
  }
  return {
    docId,
    chunkId: toNullableString(hit.chunkId),
    source: normalizeHitSource(hit.source),
    score: toNullableNumber(hit.score),
    embeddingScore: toNullableNumber(hit.embeddingScore),
    rerankScore: toNullableNumber(hit.rerankScore),
    sectionTitle: toNullableString(hit.sectionTitle),
    contentType: toNullableString(hit.contentType),
    contentPreview: compactText(hit.contentPreview),
  };
};

const normalizeSource = (value: unknown): RagUserEventSource | null => {
  if (!value || typeof value !== 'object') {
    return null;
  }
  const source = value as Partial<RagUserEventSource>;
  const docId = toNullableString(source.docId);
  const title = toNullableString(source.title);
  if (!docId || !title) {
    return null;
  }
  return {
    docId,
    title,
    sourceType: source.sourceType === 'current_doc' ? 'current_doc' : 'rag_doc',
    ragHitSource: normalizeHitSource(source.ragHitSource),
    snippetPreview: compactText(source.snippetPreview),
  };
};

const normalizeEvent = (value: unknown): RagUserEvent | null => {
  if (!value || typeof value !== 'object') {
    return null;
  }
  const event = value as Partial<RagUserEvent>;
  if (!isEventKind(event.kind) || typeof event.createdAt !== 'string') {
    return null;
  }
  const hits = Array.isArray(event.hits)
    ? event.hits.map(normalizeHit).filter((item): item is RagUserEventHit => Boolean(item)).slice(0, MAX_HITS_PER_EVENT)
    : [];
  const sources = Array.isArray(event.sources)
    ? event.sources.map(normalizeSource).filter((item): item is RagUserEventSource => Boolean(item)).slice(0, MAX_HITS_PER_EVENT)
    : undefined;
  return {
    id: toNullableString(event.id) || createEventId(),
    kind: event.kind,
    createdAt: event.createdAt,
    deviceUuid: toNullableString(event.deviceUuid),
    documentId: toNullableString(event.documentId),
    documentTitle: toNullableString(event.documentTitle),
    paragraphId: toNullableString(event.paragraphId),
    paragraphPreview: compactText(event.paragraphPreview),
    hitSource: normalizeHitSource(event.hitSource),
    hitCount: Math.max(0, Math.trunc(toNullableNumber(event.hitCount) ?? hits.length)),
    hits,
    feedback: normalizeFeedback(event.feedback),
    qaItemId: toNullableString(event.qaItemId),
    question: event.question ? compactText(event.question) : undefined,
    answerPreview: event.answerPreview ? compactText(event.answerPreview) : undefined,
    usedRag: typeof event.usedRag === 'boolean' ? event.usedRag : undefined,
    sources,
    stage: toNullableString(event.stage),
    sourceUrl: toNullableString(event.sourceUrl),
    qualityStatus: toNullableString(event.qualityStatus),
  };
};

const writeEvents = (events: RagUserEvent[]): void => {
  const storage = getStorage();
  if (!storage) {
    return;
  }
  storage.setItem(RAG_USER_EVENT_KEY, JSON.stringify(events.slice(-MAX_RAG_USER_EVENTS)));
};

export const summarizeRagHitsForUserEvent = (hits: RagInlineHit[]): RagUserEventHit[] =>
  hits.slice(0, MAX_HITS_PER_EVENT).map((hit) => ({
    docId: hit.doc_id,
    chunkId: hit.chunk_id || null,
    source: hit.rag_hit_source ?? null,
    score: toNullableNumber(hit.score),
    embeddingScore: toNullableNumber(hit.embedding_score),
    rerankScore: toNullableNumber(hit.rerank_score),
    sectionTitle: toNullableString(hit.section_title),
    contentType: toNullableString(hit.content_type),
    contentPreview: compactText(hit.content),
  }));

export const summarizeReaderQaSourcesForUserEvent = (sources: ReaderQaSource[]): RagUserEventSource[] =>
  sources.slice(0, MAX_HITS_PER_EVENT).map((source) => ({
    docId: source.doc_id,
    title: redactRagUserText(source.title),
    sourceType: source.source_type,
    ragHitSource: source.rag_hit_source ?? null,
    snippetPreview: compactText(source.snippet),
  }));

export const readRagUserEvents = (): RagUserEvent[] => {
  const storage = getStorage();
  if (!storage) {
    return [];
  }
  const raw = storage.getItem(RAG_USER_EVENT_KEY);
  if (!raw) {
    return [];
  }
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return [];
    }
    return parsed.map(normalizeEvent).filter((item): item is RagUserEvent => Boolean(item));
  } catch {
    return [];
  }
};

export const appendRagUserEvent = (input: RagUserEventInput): RagUserEvent => {
  const event: RagUserEvent = {
    id: input.id || createEventId(),
    kind: input.kind,
    createdAt: input.createdAt || new Date().toISOString(),
    deviceUuid: input.deviceUuid ?? readDeviceUuid(),
    documentId: toNullableString(input.documentId),
    documentTitle: toNullableString(input.documentTitle),
    paragraphId: toNullableString(input.paragraphId),
    paragraphPreview: compactText(input.paragraphPreview),
    hitSource: normalizeHitSource(input.hitSource),
    hitCount: Math.max(0, Math.trunc(input.hitCount)),
    hits: input.hits.slice(0, MAX_HITS_PER_EVENT).map((hit) => ({
      ...hit,
      sectionTitle: toNullableString(hit.sectionTitle),
      contentType: toNullableString(hit.contentType),
      contentPreview: compactText(hit.contentPreview),
    })),
    feedback: input.feedback,
    qaItemId: toNullableString(input.qaItemId),
    question: input.question ? compactText(input.question) : undefined,
    answerPreview: input.answerPreview ? compactText(input.answerPreview) : undefined,
    usedRag: input.usedRag,
    sources: input.sources?.slice(0, MAX_HITS_PER_EVENT).map((source) => ({
      ...source,
      title: redactRagUserText(source.title),
      snippetPreview: compactText(source.snippetPreview),
    })),
    stage: toNullableString(input.stage),
    sourceUrl: toNullableString(input.sourceUrl),
    qualityStatus: toNullableString(input.qualityStatus),
  };
  writeEvents([...readRagUserEvents(), event]);
  return event;
};

export const getRagUserEventSummary = (): RagUserEventSummary => {
  const events = readRagUserEvents();
  const byKind = events.reduce(
    (acc, event) => ({
      ...acc,
      [event.kind]: (acc[event.kind] ?? 0) + 1,
    }),
    {
      rag_exposure: 0,
      rag_hit_open: 0,
      rag_feedback: 0,
      reader_qa_submit: 0,
      reader_qa_answer: 0,
      reader_qa_feedback: 0,
      web_import_feedback: 0,
    } satisfies Record<RagUserEventKind, number>,
  );
  return {
    total: events.length,
    byKind,
    feedback: {
      helpful: events.filter((event) => event.feedback === 'helpful').length,
      notHelpful: events.filter((event) => event.feedback === 'not_helpful').length,
    },
    latestAt: events.at(-1)?.createdAt ?? null,
  };
};

export const exportRagUserEventsJson = (): string =>
  JSON.stringify(
    {
      exportedAt: new Date().toISOString(),
      summary: getRagUserEventSummary(),
      events: readRagUserEvents(),
    },
    null,
    2,
  );

export const clearRagUserEvents = (): void => {
  const storage = getStorage();
  storage?.removeItem(RAG_USER_EVENT_KEY);
};

export const installRagUserFeedbackDebugHooks = (): void => {
  if (typeof window === 'undefined') {
    return;
  }
  window.__readverseRagUserEvents = {
    read: readRagUserEvents,
    clear: clearRagUserEvents,
    exportJson: exportRagUserEventsJson,
    summary: getRagUserEventSummary,
  };
};

export const __resetRagUserFeedbackForTests = (): void => {
  clearRagUserEvents();
};
