import { getOrCreateDeviceUUID } from '../utils/device';

const READER_ANNOTATIONS_KEY = 'readverse.offline.reader-annotations.v1';
export const MAX_ANNOTATIONS_PER_DOC = 200;

export type ReaderAnnotationKind = 'highlight' | 'note' | 'qa_excerpt' | 'recall';

export const UNARCHIVED_SOURCE_LABEL = '原件未保存';

export type SourceProvenance = {
  fileName?: string;
  pageIndex?: number | null;
  section?: string;
  contentHash?: string;
};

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
  sourceUnarchived?: boolean;
  sourceProvenance?: SourceProvenance;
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
const MAX_HASH_CHARS = 128;

const buildScopedKey = (): string => `${READER_ANNOTATIONS_KEY}:${getOrCreateDeviceUUID()}`;

const clampText = (value: unknown): string =>
  // 按码点截断（Array.from 拆码点），避免在 MAX_TEXT_CHARS 边界切断 emoji 等代理对产生半个乱码字符。
  typeof value === 'string' ? Array.from(value.trim()).slice(0, MAX_TEXT_CHARS).join('') : '';

const normalizeSourceProvenance = (value: unknown): SourceProvenance | undefined => {
  if (!value || typeof value !== 'object') {
    return undefined;
  }
  const candidate = value as Partial<SourceProvenance>;
  const provenance: SourceProvenance = {};
  let hasField = false;

  const fileName = clampText(candidate.fileName);
  if (fileName) {
    provenance.fileName = fileName;
    hasField = true;
  }

  if (candidate.pageIndex === null) {
    provenance.pageIndex = null;
    hasField = true;
  } else if (typeof candidate.pageIndex === 'number' && Number.isFinite(candidate.pageIndex) && candidate.pageIndex >= 0) {
    provenance.pageIndex = Math.floor(candidate.pageIndex);
    hasField = true;
  }

  const section = clampText(candidate.section);
  if (section) {
    provenance.section = section;
    hasField = true;
  }

  if (typeof candidate.contentHash === 'string') {
    const contentHash = candidate.contentHash.trim().slice(0, MAX_HASH_CHARS);
    if (contentHash) {
      provenance.contentHash = contentHash;
      hasField = true;
    }
  }

  return hasField ? provenance : undefined;
};

export const isUnarchivedAnnotation = (
  annotation: Pick<ReaderAnnotation, 'sourceUnarchived'>,
): boolean => annotation.sourceUnarchived === true;

export const formatAnnotationSourceLabel = (
  annotation: ReaderAnnotation,
  titles?: ReadonlyMap<string, string>,
): string => {
  if (isUnarchivedAnnotation(annotation)) {
    return UNARCHIVED_SOURCE_LABEL;
  }
  return titles?.get(annotation.docId) || '';
};

const normalizeAnnotation = (value: unknown): ReaderAnnotation | null => {
  if (!value || typeof value !== 'object') {
    return null;
  }
  const candidate = value as Partial<ReaderAnnotation>;
  if (typeof candidate.id !== 'string' || !candidate.id) {
    return null;
  }
  const sourceUnarchived = candidate.sourceUnarchived === true;
  const docId = typeof candidate.docId === 'string' ? candidate.docId : '';
  if (!sourceUnarchived && !docId) {
    return null;
  }
  if (!ANNOTATION_KINDS.includes(candidate.kind as ReaderAnnotationKind)) {
    return null;
  }
  const sourceProvenance = normalizeSourceProvenance(candidate.sourceProvenance);
  const paragraphIndex = Number(candidate.paragraphIndex);
  return {
    id: candidate.id,
    docId,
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
    ...(sourceUnarchived ? { sourceUnarchived: true } : {}),
    ...(sourceProvenance ? { sourceProvenance } : {}),
    question: clampText(candidate.question),
    createdAt:
      typeof candidate.createdAt === 'string' ? candidate.createdAt : new Date(0).toISOString(),
  };
};

// 解析缓存：以 scoped key + localStorage 原始字符串为键。getItem 很廉价，命中即跳过昂贵的
// JSON.parse + 逐条 normalize；key 或 raw 一旦变化（含切设备/另一标签页改写）键不匹配会自动失效，
// 故无需监听 storage 事件，天然跨标签页安全（与 WF-Q4 不冲突）。
let memoriesVersion = 0;
let annotationParseCache: { key: string; raw: string; state: ReaderAnnotationState } | null = null;

const readState = (): ReaderAnnotationState => {
  const deviceUuid = getOrCreateDeviceUUID();
  const key = buildScopedKey();
  if (typeof window === 'undefined' || !window.localStorage) {
    return { deviceUuid, annotations: [] };
  }
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) {
      if (annotationParseCache?.key === key) {
        annotationParseCache = null;
      }
      return { deviceUuid, annotations: [] };
    }
    if (annotationParseCache && annotationParseCache.key === key && annotationParseCache.raw === raw) {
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
    annotationParseCache = { key, raw, state };
    memoriesVersion += 1;
    return state;
  } catch {
    if (annotationParseCache?.key === key) {
      annotationParseCache = null;
    }
    return { deviceUuid, annotations: [] };
  }
};

const writeState = (state: ReaderAnnotationState): boolean => {
  if (typeof window === 'undefined' || !window.localStorage) {
    return false;
  }
  const key = buildScopedKey();
  try {
    const raw = JSON.stringify(state);
    window.localStorage.setItem(key, raw);
    // 写时增量更新缓存：key/raw 与 state 同步，后续读直接命中、无需重解析。
    annotationParseCache = { key, raw, state };
    memoriesVersion += 1;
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
  docId?: string;
  paragraphId?: string | null;
  paragraphIndex: number;
  paragraphPreview?: string;
  kind: ReaderAnnotationKind;
  sourceDocId?: string;
  sourceTitle?: string;
  via?: string;
  sourceUnarchived?: boolean;
  sourceProvenance?: SourceProvenance;
  selectedText?: string;
  note?: string;
  question?: string;
}): ReaderAnnotation | null => {
  const sourceUnarchived = input.sourceUnarchived === true;
  const docId = typeof input.docId === 'string' ? input.docId : '';
  if (!sourceUnarchived && !docId) {
    return null;
  }
  const sourceProvenance = normalizeSourceProvenance(input.sourceProvenance);
  const annotation: ReaderAnnotation = {
    id: generateAnnotationId(),
    docId,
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
    ...(sourceUnarchived ? { sourceUnarchived: true } : {}),
    ...(sourceProvenance ? { sourceProvenance } : {}),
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
  const sameBucketCount = sourceUnarchived
    ? state.annotations.filter((item) => item.sourceUnarchived === true).length
    : state.annotations.filter((item) => !item.sourceUnarchived && item.docId === docId).length;
  if (sameBucketCount >= MAX_ANNOTATIONS_PER_DOC) {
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

export const listReaderAnnotationsByDoc = (docId: string): ReaderAnnotation[] => {
  if (!docId) {
    return [];
  }
  return readState()
    .annotations.filter((item) => !item.sourceUnarchived && item.docId === docId)
    .sort((a, b) => a.paragraphIndex - b.paragraphIndex || a.createdAt.localeCompare(b.createdAt));
};

export const listStandaloneExcerpts = (): ReaderAnnotation[] =>
  readState()
    .annotations.filter((item) => item.sourceUnarchived === true)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

export const removeReaderAnnotation = (annotationId: string): void => {
  const state = readState();
  writeState({
    deviceUuid: state.deviceUuid,
    annotations: state.annotations.filter((item) => item.id !== annotationId),
  });
};

export const removeReaderAnnotationsByDoc = (docId: string): void => {
  if (!docId) {
    return;
  }
  const state = readState();
  writeState({
    deviceUuid: state.deviceUuid,
    annotations: state.annotations.filter((item) => item.sourceUnarchived === true || item.docId !== docId),
  });
};

export const countReaderAnnotations = (docId?: string): number => {
  const annotations = readState().annotations;
  if (docId === undefined) {
    return annotations.length;
  }
  if (!docId) {
    return 0;
  }
  return annotations.filter((item) => !item.sourceUnarchived && item.docId === docId).length;
};

export const isReaderAnnotationLimitReached = (docId: string): boolean =>
  countReaderAnnotations(docId) >= MAX_ANNOTATIONS_PER_DOC;

export const __clearReaderAnnotationsCacheForTests = (): void => {
  annotationParseCache = null;
};

export const __resetReaderAnnotationsForTests = (): void => {
  annotationParseCache = null;
  if (typeof window === 'undefined') {
    return;
  }
  window.localStorage.removeItem(buildScopedKey());
};

/** Return visible shelf memories plus standalone excerpts whose source was not archived. */
export const getReadingMemoriesVersion = (): number => {
  if (typeof window === 'undefined' || !window.localStorage) return 0;
  // readState also detects writes from other tabs via its raw storage cache.
  return readState().annotations.length ? memoriesVersion : 0;
};

export const listReadingMemories = (visible: Set<string>) =>
  readState().annotations.filter(item =>
    item.sourceUnarchived === true ||
    (visible.has(item.docId) && (item.kind === 'recall' || item.kind === 'qa_excerpt')))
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
