import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core';
import type { OpenMode } from './readerRagLocalFirst';
import type { LocalPdfSelectionContext, LocalPdfSource } from './localPdfSession';
import type { RunShelfSemanticSearchInput } from './libraryLookup';
import type { ReaderAnnotationKind, SourceProvenance } from '../offline/readerAnnotations';
import {
  MAX_SHARE_FILE_BYTES,
  describeShare,
  readStoredFileToFile,
  sharedExtension,
  validateReadLaterInboxItem,
  validateTempViewFileHandle,
  type Chunk,
  type IncomingSharePayload,
  type ReadLaterInboxItem,
  type StoredFileChunk,
  type TempViewFileHandle,
} from './shareFile';
import {
  getIndexedDbJsonRecord,
  putIndexedDbJsonRecord,
} from '../offline/indexedDbJsonStore';
import { getOrCreateDeviceUUID } from '../utils/device';

export const OPEN_TEMP_READING_EVENT = 'pagesail:open-temp-reading';
export const OPEN_READ_LATER_INBOX_EVENT = 'pagesail:open-read-later-inbox';
export const OPEN_QUICK_LOOKUP_EVENT = 'pagesail:open-quick-lookup';
export const HANDOFF_SHARE_TEXT_EVENT = 'pagesail:handoff-share-text';
const WEB_READ_LATER_KEY_PREFIX = 'pagesail.read-later-inbox.v1';

export type QuickLookupPayload = {
  text: string;
  entryType?: 'process_text' | 'manual';
  sourceLabel?: string;
  readonly?: boolean;
};

export type TempReadingOpenMode = Exclude<OpenMode, 'library'>;

let activeMode: OpenMode = 'library';
const modeListeners = new Set<(mode: OpenMode) => void>();

export const getActiveTempReadingOpenMode = () => activeMode;
export const isNonLibrarySessionActive = () => activeMode !== 'library';

export function setActiveTempReadingOpenMode(mode: OpenMode): void {
  if (mode === activeMode) return;
  activeMode = mode;
  for (const listener of modeListeners) listener(mode);
}

export function subscribeActiveTempReadingOpenMode(listener: (mode: OpenMode) => void) {
  modeListeners.add(listener);
  return () => { modeListeners.delete(listener); };
}

export type TempReadingSession = {
  sessionId: string;
  openMode: TempReadingOpenMode;
  fileName: string;
  mime: string;
  byteSize: number;
  contentHash: string;
  createdAt: string;
  source: LocalPdfSource | null;
  imageUrl?: string;
  nativeStorage?: TempReadingOpenMode;
  nativeId?: string;
  webFile?: File;
};

export type ReadLaterEntry = {
  storage?: 'native' | 'web';
  id: string;
  fileName: string;
  mime: string;
  byteSize: number;
  contentHash: string;
  createdAt: string;
  filePath?: string;
};

type WebStoredReadLaterRecord = ReadLaterEntry & {
  bytes: Uint8Array;
};

export const pageSailSharePlugin = registerPlugin<{
  pasteText(): Promise<{ text: string }>;
  readChunk(args: { token: string }): Promise<Chunk>;
  release(args: { token: string }): Promise<void>;
  copyToTempView(args: {
    token: string;
    sessionId?: string;
    fileName?: string;
    mime?: string;
  }): Promise<unknown>;
  clearTempView(args?: { sessionId?: string }): Promise<{ cleared: boolean }>;
  copyToReadLater(args: {
    token?: string;
    tempSessionId?: string;
    fileName?: string;
    mime?: string;
  }): Promise<unknown>;
  listReadLater(): Promise<{ items: unknown[]; totalBytes: number }>;
  openReadLater(args: { id: string }): Promise<unknown>;
  deleteReadLater(args: { id: string }): Promise<{ deleted: boolean }>;
  readStoredChunk(args: {
    storage: TempReadingOpenMode;
    id: string;
    offset?: number;
    length?: number;
  }): Promise<StoredFileChunk>;
  addListener(
    name: 'share',
    handle: (share: IncomingSharePayload) => void,
  ): Promise<PluginListenerHandle>;
}>('PageSailShare');

export const isPdfMime = (mime = ''): boolean => {
  const normalized = mime.split(';')[0].trim().toLowerCase();
  return normalized === 'application/pdf' || normalized === 'application/x-pdf';
};

export const isImageMime = (mime = ''): boolean =>
  mime.split(';')[0].trim().toLowerCase().startsWith('image/');

export function formatByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function buildTempViewLookupOptions(
  input: Omit<RunShelfSemanticSearchInput, 'allowCloud'>,
): RunShelfSemanticSearchInput {
  // Contract 3 hard guard: temp_view and read_later sessions never auto-send queries to cloud.
  return {
    ...input,
    allowCloud: false,
  };
}

export function buildStandaloneExcerptInput(
  selection: Pick<LocalPdfSelectionContext, 'selectedText' | 'pageIndex' | 'fileName'>,
  session: Pick<TempReadingSession, 'fileName' | 'contentHash'>,
  note?: string,
): {
  docId: string;
  paragraphIndex: number;
  kind: ReaderAnnotationKind;
  sourceUnarchived: true;
  sourceProvenance: SourceProvenance;
  selectedText: string;
  note?: string;
} {
  const trimmedNote = note?.trim();
  return {
    docId: '',
    paragraphIndex: Math.max(0, selection.pageIndex),
    kind: trimmedNote ? 'note' : 'highlight',
    sourceUnarchived: true,
    sourceProvenance: {
      fileName: selection.fileName || session.fileName,
      pageIndex: selection.pageIndex,
      contentHash: session.contentHash,
    },
    selectedText: selection.selectedText.trim(),
    ...(trimmedNote ? { note: trimmedNote } : {}),
  };
}

export async function computeFileContentHash(bytes: Uint8Array): Promise<string> {
  const cryptoRef = (globalThis as { crypto?: Crypto }).crypto;
  if (cryptoRef?.subtle) {
    try {
      const digest = await cryptoRef.subtle.digest('SHA-256', bytes as BufferSource);
      const hex = Array.from(new Uint8Array(digest))
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
      return `sha256:${hex}`;
    } catch {
      // Fallback below when SubtleCrypto is unavailable in insecure contexts.
    }
  }
  let hash = 2166136261;
  for (let i = 0; i < bytes.length; i += 1) {
    hash ^= bytes[i];
    hash = Math.imul(hash, 16777619);
  }
  return `fnv1a:${(hash >>> 0).toString(16).padStart(8, '0')}-${bytes.length}`;
}

const generateId = (prefix: string): string => {
  const cryptoRef = (globalThis as { crypto?: Crypto }).crypto;
  if (cryptoRef?.randomUUID) {
    return cryptoRef.randomUUID();
  }
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
};

const buildWebReadLaterKey = (): string =>
  `${WEB_READ_LATER_KEY_PREFIX}:${getOrCreateDeviceUUID()}`;

const readWebRecords = async (): Promise<WebStoredReadLaterRecord[]> => {
  const records = await getIndexedDbJsonRecord<WebStoredReadLaterRecord[]>(buildWebReadLaterKey());
  return Array.isArray(records) ? records : [];
};

const writeWebRecords = async (records: WebStoredReadLaterRecord[]): Promise<void> => {
  await putIndexedDbJsonRecord(buildWebReadLaterKey(), records);
};

// M8: encode '#' and '?' in native file paths before Capacitor converts them to URLs,
// so filenames such as "lecture#1.pdf" are never truncated as URL fragments.
export function encodeNativePathSegments(filePath: string): string {
  return filePath.replace(/#/g, '%23').replace(/\?/g, '%3F');
}

export function convertNativeFileSrc(filePath: string): string {
  const encodedPath = encodeNativePathSegments(filePath);
  return Capacitor.convertFileSrc(encodedPath);
}

export function createSessionFromNativeHandle(
  handle: TempViewFileHandle | ReadLaterInboxItem,
  openMode: TempReadingOpenMode,
): TempReadingSession {
  const id = 'sessionId' in handle ? handle.sessionId : handle.id;
  const convertedUrl = convertNativeFileSrc(handle.filePath);
  return {
    sessionId: id,
    openMode,
    fileName: handle.fileName,
    mime: handle.mime,
    byteSize: handle.byteSize,
    contentHash: handle.contentHash,
    createdAt: handle.createdAt,
    source: isPdfMime(handle.mime) ? { url: convertedUrl } : null,
    imageUrl: isImageMime(handle.mime) ? convertedUrl : undefined,
    nativeStorage: openMode,
    nativeId: id,
  };
}

export async function createWebTempReadingSession(
  file: File,
  openMode: TempReadingOpenMode = 'temp_view',
): Promise<TempReadingSession> {
  if (!file || file.size <= 0) {
    throw new Error('empty');
  }
  if (file.size > MAX_SHARE_FILE_BYTES) {
    throw new Error('oversize');
  }
  const info = describeShare({ mime: file.type, name: file.name });
  const fallbackMime = info?.mime || file.type || '';
  if (!sharedExtension(fallbackMime)) {
    throw new Error('unsupported');
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  const contentHash = await computeFileContentHash(bytes);
  const safeName = info?.name || file.name;
  const imageUrl =
    isImageMime(fallbackMime) && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function'
      ? URL.createObjectURL(file)
      : undefined;

  return {
    sessionId: generateId('temp'),
    openMode,
    fileName: safeName,
    mime: fallbackMime,
    byteSize: bytes.byteLength,
    contentHash,
    createdAt: new Date().toISOString(),
    source: isPdfMime(fallbackMime) ? { data: bytes } : null,
    imageUrl,
    webFile: file,
  };
}

export async function listReadLaterEntries(): Promise<{ items: ReadLaterEntry[]; totalBytes: number }> {
  const records = await readWebRecords();
  const items: ReadLaterEntry[] = records.map(({ bytes, ...entry }) => ({ ...entry, storage: 'web' }));
  if (Capacitor.getPlatform() === 'android') {
    const response = await pageSailSharePlugin.listReadLater();
    for (const raw of Array.isArray(response?.items) ? response.items : []) {
      const item = validateReadLaterInboxItem(raw);
      if (item) items.push({ ...item, storage: 'native' });
    }
  }
  items.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return {
    items,
    totalBytes: items.reduce((sum, item) => sum + item.byteSize, 0),
  };
}

export async function saveTempSessionToReadLater(
  session: TempReadingSession,
): Promise<ReadLaterEntry> {
  if (Capacitor.getPlatform() === 'android' && session.nativeStorage === 'temp_view' && session.nativeId) {
    const raw = await pageSailSharePlugin.copyToReadLater({
      tempSessionId: session.nativeId,
      fileName: session.fileName,
      mime: session.mime,
    });
    const validated = validateReadLaterInboxItem(raw);
    if (!validated) {
      throw new Error('corrupted');
    }
    return { ...validated, storage: 'native' };
  }

  const file = await exportSessionToFile(session);
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (bytes.byteLength <= 0) throw new Error('empty');
  if (bytes.byteLength > MAX_SHARE_FILE_BYTES) throw new Error('oversize');
  const contentHash = session.contentHash || (await computeFileContentHash(bytes));
  const record: WebStoredReadLaterRecord = {
    id: generateId('inbox'),
    fileName: session.fileName,
    mime: session.mime,
    byteSize: bytes.byteLength,
    contentHash,
    createdAt: new Date().toISOString(),
    bytes,
  };
  const existing = await readWebRecords();
  await writeWebRecords([record, ...existing.filter((item) => item.contentHash !== record.contentHash)]);
  const { bytes: _bytes, ...entry } = record;
  void _bytes;
  return { ...entry, storage: 'web' };
}

// Older callers only pass an ID. Only fall back to native for an unmarked Android ID.
async function webRecordsForEntry(id: string, storage: ReadLaterEntry['storage']) {
  if (storage === 'native') return null;
  const records = await readWebRecords();
  if (!storage && Capacitor.getPlatform() === 'android' && !records.some((item) => item.id === id)) {
    return null;
  }
  return records;
}

export async function openReadLaterAsSession(id: string, storage?: ReadLaterEntry['storage']): Promise<TempReadingSession> {
  const records = await webRecordsForEntry(id, storage);
  if (!records) {
    const raw = await pageSailSharePlugin.openReadLater({ id });
    const validated = validateReadLaterInboxItem(raw);
    if (!validated) {
      throw new Error('corrupted');
    }
    return createSessionFromNativeHandle(validated, 'read_later');
  }

  const target = records.find((item) => item.id === id);
  if (!target) {
    throw new Error('not_found');
  }
  const copiedBytes = new Uint8Array(target.bytes);
  const blobPart = copiedBytes.buffer.slice(
    copiedBytes.byteOffset,
    copiedBytes.byteOffset + copiedBytes.byteLength,
  ) as ArrayBuffer;
  const file = new File([blobPart], target.fileName, { type: target.mime });
  const imageUrl =
    isImageMime(target.mime) && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function'
      ? URL.createObjectURL(file)
      : undefined;
  return {
    sessionId: target.id,
    openMode: 'read_later',
    fileName: target.fileName,
    mime: target.mime,
    byteSize: target.byteSize,
    contentHash: target.contentHash,
    createdAt: target.createdAt,
    source: isPdfMime(target.mime) ? { data: copiedBytes } : null,
    imageUrl,
    webFile: file,
  };
}

export async function deleteReadLaterEntry(id: string, storage?: ReadLaterEntry['storage']): Promise<void> {
  const records = await webRecordsForEntry(id, storage);
  if (!records) {
    await pageSailSharePlugin.deleteReadLater({ id });
    return;
  }
  await writeWebRecords(records.filter((item) => item.id !== id));
}

export async function exportSessionToFile(session: TempReadingSession): Promise<File> {
  if (session.webFile) {
    return session.webFile;
  }
  if (Capacitor.getPlatform() === 'android' && session.nativeStorage && session.nativeId) {
    return readStoredFileToFile(
      session.mime,
      (offset) =>
        pageSailSharePlugin.readStoredChunk({
          storage: session.nativeStorage!,
          id: session.nativeId!,
          offset,
        }),
      session.fileName,
    );
  }
  throw new Error('unreadable');
}

export async function cleanupTempReadingSession(session: TempReadingSession | null): Promise<void> {
  if (!session) return;
  if (session.imageUrl?.startsWith('blob:') && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
    URL.revokeObjectURL(session.imageUrl);
  }
  if (Capacitor.getPlatform() === 'android' && session.nativeStorage === 'temp_view' && session.nativeId) {
    await pageSailSharePlugin.clearTempView({ sessionId: session.nativeId }).catch(() => {});
  }
}

export function dispatchOpenTempReading(session: TempReadingSession): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent<TempReadingSession>(OPEN_TEMP_READING_EVENT, { detail: session }));
}

export function dispatchOpenReadLaterInbox(): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new Event(OPEN_READ_LATER_INBOX_EVENT));
}

export function dispatchOpenQuickLookup(payload: QuickLookupPayload): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent<QuickLookupPayload>(OPEN_QUICK_LOOKUP_EVENT, { detail: payload }));
}

export function dispatchHandoffShareText(text: string): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent<{ text: string }>(HANDOFF_SHARE_TEXT_EVENT, { detail: { text } }));
}

export { validateTempViewFileHandle, validateReadLaterInboxItem };
