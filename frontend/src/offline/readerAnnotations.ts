import { getOrCreateDeviceUUID } from '../utils/device';

const READER_ANNOTATIONS_KEY = 'readverse.offline.reader-annotations.v1';
export const MAX_ANNOTATIONS_PER_DOC = 200;

export type ReaderAnnotationKind = 'highlight' | 'note' | 'qa_excerpt' | 'recall';

export type ReaderAnnotation = {
  id: string;
  docId: string;
  paragraphId: string | null;
  paragraphIndex: number;
  paragraphPreview: string;
  kind: ReaderAnnotationKind;
  sourceDocId?: string;
  sourceTitle?: string;
  via?: string;
  originalIdea?: string;
  selectedText: string;
  note: string;
  question: string;
  createdAt: string;
};

type ReaderAnnotationState = {
  deviceUuid: string;
  annotations: ReaderAnnotation[];
};

const ANNOTATION_KINDS: ReaderAnnotationKind[] = ['highlight', 'note', 'qa_excerpt', 'recall'];
const MAX_TEXT_CHARS = 600;

const buildScopedKey = (): string => `${READER_ANNOTATIONS_KEY}:${getOrCreateDeviceUUID()}`;

const clampText = (value: unknown): string =>
  // 按码点截断（Array.from 拆码点），避免在 MAX_TEXT_CHARS 边界切断 emoji 等代理对产生半个乱码字符。
  typeof value === 'string' ? Array.from(value.trim()).slice(0, MAX_TEXT_CHARS).join('') : '';

const normalizeAnnotation = (value: unknown): ReaderAnnotation | null => {
  if (!value || typeof value !== 'object') {
    return null;
  }
  const candidate = value as Partial<ReaderAnnotation>;
  if (typeof candidate.id !== 'string' || !candidate.id) {
    return null;
  }
  if (typeof candidate.docId !== 'string' || !candidate.docId) {
    return null;
  }
  if (!ANNOTATION_KINDS.includes(candidate.kind as ReaderAnnotationKind)) {
    return null;
  }
  const paragraphIndex = Number(candidate.paragraphIndex);
  return {
    id: candidate.id,
    docId: candidate.docId,
    paragraphId: typeof candidate.paragraphId === 'string' && candidate.paragraphId.trim()
      ? candidate.paragraphId.trim()
      : null,
    paragraphIndex: Number.isFinite(paragraphIndex) ? Math.max(0, Math.floor(paragraphIndex)) : 0,
    paragraphPreview: clampText(candidate.paragraphPreview),
    kind: candidate.kind as ReaderAnnotationKind,
    selectedText: clampText(candidate.selectedText),
    note: clampText(candidate.note),
    ...(candidate.kind === 'recall' && typeof candidate.sourceDocId === 'string' ? {
      sourceDocId: candidate.sourceDocId,
      sourceTitle: clampText(candidate.sourceTitle),
      via: clampText(candidate.via),
      originalIdea: clampText(candidate.originalIdea),
    } : {}),
    question: clampText(candidate.question),
    createdAt:
      typeof candidate.createdAt === 'string' ? candidate.createdAt : new Date(0).toISOString(),
  };
};

// 解析缓存：以 localStorage 原始字符串为键。getItem 很廉价，命中即跳过昂贵的
// JSON.parse + 逐条 normalize；raw 一旦变化（含另一标签页改写）键不匹配会自动失效，
// 故无需监听 storage 事件，天然跨标签页安全（与 WF-Q4 不冲突）。
let annotationParseCache: { raw: string; state: ReaderAnnotationState } | null = null;

const readState = (): ReaderAnnotationState => {
  const deviceUuid = getOrCreateDeviceUUID();
  if (typeof window === 'undefined' || !window.localStorage) {
    return { deviceUuid, annotations: [] };
  }
  try {
    const raw = window.localStorage.getItem(buildScopedKey());
    if (!raw) {
      annotationParseCache = null;
      return { deviceUuid, annotations: [] };
    }
    if (annotationParseCache && annotationParseCache.raw === raw) {
      return annotationParseCache.state;
    }
    const parsed = JSON.parse(raw) as Partial<ReaderAnnotationState>;
    const annotations = Array.isArray(parsed.annotations)
      ? parsed.annotations
          .map(normalizeAnnotation)
          .filter((item): item is ReaderAnnotation => Boolean(item))
      : [];
    const state: ReaderAnnotationState = {
      deviceUuid: parsed.deviceUuid || deviceUuid,
      annotations,
    };
    annotationParseCache = { raw, state };
    return state;
  } catch {
    annotationParseCache = null;
    return { deviceUuid, annotations: [] };
  }
};

const writeState = (state: ReaderAnnotationState): boolean => {
  if (typeof window === 'undefined' || !window.localStorage) {
    return false;
  }
  try {
    const raw = JSON.stringify(state);
    window.localStorage.setItem(buildScopedKey(), raw);
    // 写时增量更新缓存：raw 与 state 同步，后续读直接命中、无需重解析。
    annotationParseCache = { raw, state };
    return true;
  } catch {
    // 存储满 / 隐私模式：写入失败时返回 false，由调用方据此提示用户，不再静默吞掉。
    return false;
  }
};

const generateAnnotationId = (): string => {
  const cryptoRef = (globalThis as { crypto?: Crypto }).crypto;
  if (cryptoRef?.randomUUID) {
    return cryptoRef.randomUUID();
  }
  return `ann-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
};

export const addReaderAnnotation = (input: {
  docId: string;
  paragraphId?: string | null;
  paragraphIndex: number;
  paragraphPreview?: string;
  kind: ReaderAnnotationKind;
  sourceDocId?: string;
  sourceTitle?: string;
  via?: string;
  selectedText?: string;
  note?: string;
  question?: string;
}): ReaderAnnotation | null => {
  if (!input.docId) {
    return null;
  }
  const annotation: ReaderAnnotation = {
    id: generateAnnotationId(),
    docId: input.docId,
    paragraphId: input.paragraphId?.trim() || null,
    paragraphIndex: Math.max(0, Math.floor(input.paragraphIndex)),
    paragraphPreview: clampText(input.paragraphPreview),
    kind: input.kind,
    selectedText: clampText(input.selectedText),
    note: clampText(input.note),
    ...(input.kind === 'recall' && typeof input.sourceDocId === 'string' ? {
      sourceDocId: input.sourceDocId,
      sourceTitle: clampText(input.sourceTitle),
      via: clampText(input.via),
    } : {}),
    question: clampText(input.question),
    createdAt: new Date().toISOString(),
  };
  if (annotation.kind === 'recall' &&
      (!annotation.sourceDocId || !annotation.selectedText || !annotation.note || !annotation.question)) return null;
  if (annotation.kind === 'highlight' && !annotation.selectedText) {
    return null;
  }
  if (annotation.kind === 'note' && !annotation.note) {
    return null;
  }
  if (annotation.kind === 'qa_excerpt' && !annotation.note) {
    return null;
  }
  const state = readState();
  const sameDocCount = state.annotations.filter((item) => item.docId === input.docId).length;
  if (sameDocCount >= MAX_ANNOTATIONS_PER_DOC) {
    return null;
  }
  const persisted = writeState({
    deviceUuid: state.deviceUuid,
    annotations: [annotation, ...state.annotations],
  });
  return persisted ? annotation : null;
};

export const incomingRecalls = (docId: string) =>
  readState().annotations.filter(item => item.kind === 'recall' && item.sourceDocId === docId);

export const listReaderAnnotationsByDoc = (docId: string): ReaderAnnotation[] =>
  readState()
    .annotations.filter((item) => item.docId === docId)
    .sort((a, b) => a.paragraphIndex - b.paragraphIndex || a.createdAt.localeCompare(b.createdAt));

export const removeReaderAnnotation = (annotationId: string): void => {
  const state = readState();
  writeState({
    deviceUuid: state.deviceUuid,
    annotations: state.annotations.filter((item) => item.id !== annotationId),
  });
};

export const removeReaderAnnotationsByDoc = (docId: string): void => {
  const state = readState();
  writeState({
    deviceUuid: state.deviceUuid,
    annotations: state.annotations.filter((item) => item.docId !== docId),
  });
};

export const countReaderAnnotations = (docId?: string): number => {
  const annotations = readState().annotations;
  if (!docId) {
    return annotations.length;
  }
  return annotations.filter((item) => item.docId === docId).length;
};

export const isReaderAnnotationLimitReached = (docId: string): boolean =>
  countReaderAnnotations(docId) >= MAX_ANNOTATIONS_PER_DOC;

export const __resetReaderAnnotationsForTests = (): void => {
  annotationParseCache = null;
  if (typeof window === 'undefined') {
    return;
  }
  window.localStorage.removeItem(buildScopedKey());
};

/** Return only records whose originating document is visible on this device. */
export const listReadingMemories = (visible: Set<string>) =>
  readState().annotations.filter(item => visible.has(item.docId) &&
    (item.kind === 'recall' || item.kind === 'qa_excerpt'))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

export function attachMemorySource(id: string, source: {docId:string; title:string; excerpt:string}) {
  const state = readState();
  const item = state.annotations.find(entry => entry.id === id);
  if (!item || item.kind !== 'qa_excerpt' || item.docId === source.docId || !source.excerpt.trim()) return false;
  const updated: ReaderAnnotation = {
    ...item, kind:'recall', originalIdea:item.note === '待补原文' ? undefined : item.note,
    selectedText:item.selectedText || item.paragraphPreview,
    sourceDocId:source.docId, sourceTitle:clampText(source.title), note:clampText(source.excerpt),
    via:'手动关联 · 原记录 ' + item.createdAt.slice(0,10),
  };
  return writeState({...state, annotations:state.annotations.map(entry => entry.id === id ? updated : entry)});
}
