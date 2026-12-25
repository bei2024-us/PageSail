const extensions: Record<string, string> = {
  'application/pdf': 'pdf',
  'application/msword': 'doc',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/vnd.ms-powerpoint': 'ppt',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'pptx',
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/bmp': 'bmp',
  'text/markdown': 'md',
  'text/html': 'html',
};

export const MAX_SHARE_FILE_BYTES = 25 * 1024 * 1024;

export type ShareEntryType = 'view' | 'send' | 'process_text';

export type IncomingSharePayload = {
  entryType?: ShareEntryType;
  readonly?: boolean;
  title?: string;
  text?: string;
  token?: string;
  mime?: string;
  name?: string;
  providerMime?: string;
  error?: string;
  example?: boolean;
};

export type NativeStorageErrorCode =
  | 'insufficient_space'
  | 'oversize'
  | 'expired'
  | 'unreadable'
  | 'empty'
  | 'corrupted'
  | 'not_found'
  | 'invalid_id'
  | 'invalid_name'
  | 'invalid_storage'
  | 'io_error'
  | 'permission'
  | 'full';

export type TempViewFileHandle = {
  sessionId: string;
  filePath: string;
  fileName: string;
  mime: string;
  byteSize: number;
  contentHash: string;
  createdAt: string;
};

export type ReadLaterInboxItem = {
  id: string;
  filePath: string;
  fileName: string;
  mime: string;
  byteSize: number;
  contentHash: string;
  createdAt: string;
};

export type StoredFileChunk = {
  chunk?: string;
  nextOffset: number;
  done: boolean;
  byteSize: number;
};

export type Chunk = { chunk?: string; done: boolean };
export const sharedExtension = (mime = '') => (Object.hasOwn(extensions, mime) ? extensions[mime] : '');

const aliases: Record<string, string> = {
  'application/x-pdf': 'application/pdf',
  'application/mspowerpoint': 'application/vnd.ms-powerpoint',
  'application/ppt': 'application/vnd.ms-powerpoint',
};
const generic = new Set(['', '*/*', 'application/octet-stream', 'application/zip', 'application/x-zip-compressed']);
function canonical(value = '') {
  const type = (value || '').split(';')[0].trim().toLowerCase();
  return Object.hasOwn(aliases, type) ? aliases[type] : type;
}

export function normalizeShareEntryType(value: unknown): ShareEntryType {
  if (value === 'view') return 'view';
  if (value === 'process_text') return 'process_text';
  return 'send';
}

export function resolveDefaultShareAction(entryType?: ShareEntryType): 'temp_view' | 'choose' {
  return entryType === 'view' ? 'temp_view' : 'choose';
}

export function describeShare({ mime, providerMime, name }: { mime?: string; providerMime?: string; name?: string }) {
  const label = (name || '')
    .split(/[\\/]/)
    .pop()!
    .replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069:*?"<>|]/g, '')
    .trim()
    .replace(/^\.+/, '');
  const suffix = label.match(/\.([^.]+)$/)?.[1].toLowerCase();
  const ext = suffix === 'jpeg' ? 'jpg' : suffix === 'markdown' ? 'md' : suffix;
  const declared = canonical(mime);
  const type = generic.has(declared) ? canonical(providerMime) : declared;
  if ([declared, type].some((t) => t === 'application/zip' || t === 'application/x-zip-compressed') &&
      ext !== 'pptx' && ext !== 'docx') return null;
  const resolved = generic.has(type)
    ? Object.keys(extensions).find((key) => extensions[key] === ext) || ''
    : type;
  const expected = sharedExtension(resolved);
  if (!expected || (ext && ext !== expected)) return null;
  const stem = (suffix ? label.slice(0, -suffix.length - 1) : label).trim();
  const safeName = stem ? Array.from(stem).slice(0, 75).join('') + '.' + (suffix || expected) : '';
  return { mime: resolved, name: safeName, extension: expected };
}

const isValidStoredBase = (value: Record<string, unknown>) => {
  const filePath = typeof value.filePath === 'string' ? value.filePath.trim() : '';
  const fileName = typeof value.fileName === 'string' ? value.fileName.trim() : '';
  const mime = canonical(typeof value.mime === 'string' ? value.mime : '');
  const byteSize = Number(value.byteSize);
  const contentHash = typeof value.contentHash === 'string' ? value.contentHash.trim() : '';
  const createdAt = typeof value.createdAt === 'string' ? value.createdAt.trim() : '';

  if (!filePath || !fileName || !sharedExtension(mime)) return null;
  if (!Number.isInteger(byteSize) || byteSize <= 0 || byteSize > MAX_SHARE_FILE_BYTES) return null;
  if (!contentHash || !createdAt) return null;

  return { filePath, fileName, mime, byteSize, contentHash, createdAt };
};

export function validateTempViewFileHandle(value: unknown): TempViewFileHandle | null {
  if (!value || typeof value !== 'object') return null;
  const record = value as Record<string, unknown>;
  const sessionId = typeof record.sessionId === 'string' ? record.sessionId.trim() : '';
  if (!sessionId) return null;
  const base = isValidStoredBase(record);
  if (!base) return null;
  return { sessionId, ...base };
}

export function validateReadLaterInboxItem(value: unknown): ReadLaterInboxItem | null {
  if (!value || typeof value !== 'object') return null;
  const record = value as Record<string, unknown>;
  const id = typeof record.id === 'string' ? record.id.trim() : '';
  if (!id) return null;
  const base = isValidStoredBase(record);
  if (!base) return null;
  return { id, ...base };
}

const NATIVE_ERROR_MESSAGES: Record<string, string> = {
  insufficient_space: '设备存储空间不足，未能完整保存副本，请清理空间后重试。',
  oversize: '文件超过 25 MB 上限。',
  expired: '原文件授权已过期，请从原应用重新分享或通过文件选择器打开。',
  unreadable: '无法读取文件内容，请从原应用重新分享或先另存为本地文件。',
  empty: '文件内容为空，未能保存。',
  corrupted: '本机副本已损坏或不完整，请删除后重新保存。',
  not_found: '未找到本机副本，可能已被清理。',
  invalid_id: '无效的文件会话标识。',
  invalid_name: '文件名包含非法字符，未能保存。',
  invalid_storage: '不支持的本机存储位置。',
  io_error: '本机写入失败，未能保存完整副本，请重试。',
  permission: '缺少读取权限，请从原应用重新分享或在书架选择文件。',
  full: '待处理文件过多，请先处理已收到的文件后再试。',
};

export function describeNativeShareError(error: unknown): string {
  const raw =
    typeof error === 'string'
      ? error
      : error instanceof Error
        ? error.message
        : error && typeof error === 'object' && 'message' in error && typeof (error as { message?: unknown }).message === 'string'
          ? (error as { message: string }).message
          : '';
  const code = raw.trim().toLowerCase();
  if (Object.hasOwn(NATIVE_ERROR_MESSAGES, code)) {
    return NATIVE_ERROR_MESSAGES[code];
  }
  for (const [key, message] of Object.entries(NATIVE_ERROR_MESSAGES)) {
    if (code.includes(key)) {
      return message;
    }
  }
  return '无法读取或保存文件，请检查空间后重试或从原应用重新分享。';
}

export async function readShareFile(mime: string, read: () => Promise<Chunk>, name = '') {
  const ext = sharedExtension(mime);
  if (!ext) throw new Error('unsupported');
  const parts: BlobPart[] = [];
  let size = 0;
  for (;;) {
    const { chunk, done } = await read();
    if (done) break;
    if (!chunk) throw new Error('unreadable');
    const bytes = Uint8Array.from(atob(chunk), (ch) => ch.charCodeAt(0));
    size += bytes.length;
    if (size > MAX_SHARE_FILE_BYTES) throw new Error('oversize');
    parts.push(bytes);
  }
  if (!size) throw new Error('empty');
  return new File(parts, name || '分享文件-' + Date.now() + '.' + ext, { type: mime });
}

export async function readStoredFileToFile(
  mime: string,
  readChunk: (offset: number) => Promise<StoredFileChunk>,
  name = '',
): Promise<File> {
  const resolvedMime = canonical(mime);
  const ext = sharedExtension(resolvedMime);
  if (!ext) throw new Error('unsupported');
  const parts: BlobPart[] = [];
  let offset = 0;
  let size = 0;
  for (;;) {
    const result = await readChunk(offset);
    if (result.chunk) {
      const bytes = Uint8Array.from(atob(result.chunk), (ch) => ch.charCodeAt(0));
      size += bytes.length;
      if (size > MAX_SHARE_FILE_BYTES) throw new Error('oversize');
      parts.push(bytes);
    } else if (!result.done) {
      throw new Error('unreadable');
    }
    if (result.done) break;
    if (!Number.isFinite(result.nextOffset) || result.nextOffset <= offset) {
      throw new Error('corrupted');
    }
    offset = result.nextOffset;
  }
  if (!size) throw new Error('empty');
  return new File(parts, name || '本机副本-' + Date.now() + '.' + ext, { type: resolvedMime });
}
