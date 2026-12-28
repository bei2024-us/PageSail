import type { PDFDocumentProxy } from 'pdfjs-dist';

export type LocalPdfTextItemLike = {
  str?: string;
  hasEOL?: boolean;
};

export type LocalPdfPageLike = {
  getTextContent: () => Promise<{ items: Array<LocalPdfTextItemLike | Record<string, unknown>> }>;
};

export type LocalPdfDocumentLike = {
  numPages: number;
  getPage: (pageNumber: number) => Promise<LocalPdfPageLike>;
  destroy?: () => Promise<void> | void;
};

export type LocalPdfPageTextInfo = {
  pageNumber: number;
  pageIndex: number;
  text: string;
  itemCount: number;
  hasTextLayer: boolean;
};

export type LocalPdfSelectionContext = {
  selectedText: string;
  surroundingContext: string;
  pageNumber: number;
  pageIndex: number;
  hasTextLayer: boolean;
  fileName?: string;
};

export type LocalPdfPageSearchMatch = {
  pageNumber: number;
  pageIndex: number;
  snippet: string;
  matchCount: number;
};

export type LocalPdfSessionSnapshot = {
  sessionId: string;
  fileName: string;
  pageCount: number;
  currentPage: number;
  scale: number;
  destroyed: boolean;
};

export type LocalPdfSource =
  | { data: Uint8Array | ArrayBuffer }
  | { url: string };

export const MIN_PDF_SCALE = 0.5;
export const MAX_PDF_SCALE = 3.0;
export const DEFAULT_PDF_SCALE = 1.0;
export const MAX_PDF_CANVAS_PIXELS = 4_194_304;

export function pdfCanvasOutputScale(width: number, height: number, pixelRatio: number): number {
  let outputScale = Math.min(pixelRatio || 1, 2);
  if (width * height * outputScale * outputScale > MAX_PDF_CANVAS_PIXELS) {
    // A fixed 0.5 floor would exceed the pixel budget for very large poster pages.
    outputScale = Math.sqrt(MAX_PDF_CANVAS_PIXELS / Math.max(1, width * height));
  }
  return outputScale;
}

export function clampPdfPage(page: number, pageCount: number): number {
  const safeCount = Number.isFinite(pageCount) && pageCount >= 1 ? Math.floor(pageCount) : 1;
  if (!Number.isFinite(page)) {
    return 1;
  }
  return Math.min(safeCount, Math.max(1, Math.floor(page)));
}

export function clampPdfScale(scale: number): number {
  if (!Number.isFinite(scale)) {
    return DEFAULT_PDF_SCALE;
  }
  return Math.min(MAX_PDF_SCALE, Math.max(MIN_PDF_SCALE, Math.round(scale * 100) / 100));
}

function normalizeBaseUrl(baseUrl?: string): string {
  const candidate = (baseUrl ?? '/').trim();
  if (!candidate) return '/';
  return candidate.endsWith('/') ? candidate : `${candidate}/`;
}

export function buildLocalPdfDocumentOptions(source: LocalPdfSource, baseUrl?: string) {
  const base = normalizeBaseUrl(baseUrl);
  // PDF.js transfers the buffer to its worker. Keep the source reusable across opens.
  const input = 'data' in source
    ? { data: source.data instanceof ArrayBuffer ? source.data.slice(0) : source.data.slice() }
    : source;
  return {
    ...input,
    cMapUrl: `${base}pdfjs/cmaps/`,
    cMapPacked: true,
    standardFontDataUrl: `${base}pdfjs/standard_fonts/`,
    wasmUrl: `${base}pdfjs/wasm/`,
    useSystemFonts: true,
    isOffscreenCanvasSupported: false,
  };
}

export async function extractPageTextInfo(
  page: LocalPdfPageLike,
  pageNumber: number,
): Promise<LocalPdfPageTextInfo> {
  const safePageNumber = Math.max(1, Math.floor(pageNumber));
  const content = await page.getTextContent();
  const rawItems = Array.isArray(content?.items) ? content.items : [];
  const parts: string[] = [];
  let itemCount = 0;

  for (const rawItem of rawItems) {
    if (!rawItem || typeof rawItem !== 'object' || !('str' in rawItem)) {
      continue;
    }
    const item = rawItem as LocalPdfTextItemLike;
    const text = typeof item.str === 'string' ? item.str : '';
    if (text.length > 0) {
      parts.push(text);
      itemCount += 1;
    }
    if (item.hasEOL) {
      parts.push('\n');
    } else if (text.length > 0 && !/\s$/.test(text)) {
      parts.push(' ');
    }
  }

  const joined = parts
    .join('')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();

  if (!joined) {
    return {
      pageNumber: safePageNumber,
      pageIndex: safePageNumber - 1,
      text: '',
      itemCount: 0,
      hasTextLayer: false,
    };
  }

  return {
    pageNumber: safePageNumber,
    pageIndex: safePageNumber - 1,
    text: joined,
    itemCount,
    hasTextLayer: true,
  };
}

export function buildSelectionContext(
  selectedText: string,
  pageTextInfo: LocalPdfPageTextInfo,
  options?: { fileName?: string; radiusChars?: number },
): LocalPdfSelectionContext | null {
  const cleanedSelection = selectedText.trim();
  if (!cleanedSelection) {
    return null;
  }
  const radius = Math.max(40, options?.radiusChars ?? 160);
  const fullText = pageTextInfo.text;
  let surroundingContext = cleanedSelection;

  if (pageTextInfo.hasTextLayer && fullText) {
    const idx = fullText.toLowerCase().indexOf(cleanedSelection.toLowerCase());
    if (idx >= 0) {
      const start = Math.max(0, idx - radius);
      const end = Math.min(fullText.length, idx + cleanedSelection.length + radius);
      surroundingContext = fullText.slice(start, end).trim();
    } else {
      surroundingContext = fullText.slice(0, radius * 2).trim();
    }
  }

  return {
    selectedText: cleanedSelection,
    surroundingContext,
    pageNumber: pageTextInfo.pageNumber,
    pageIndex: pageTextInfo.pageIndex,
    hasTextLayer: pageTextInfo.hasTextLayer,
    ...(options?.fileName ? { fileName: options.fileName } : {}),
  };
}

export function searchPageText(
  pageTextInfo: LocalPdfPageTextInfo,
  query: string,
): LocalPdfPageSearchMatch | null {
  const trimmedQuery = query.trim();
  if (!trimmedQuery || !pageTextInfo.hasTextLayer || !pageTextInfo.text) {
    return null;
  }
  const lowerText = pageTextInfo.text.toLowerCase();
  const lowerQuery = trimmedQuery.toLowerCase();
  const firstIdx = lowerText.indexOf(lowerQuery);
  if (firstIdx < 0) {
    return null;
  }

  let matchCount = 0;
  let fromIndex = 0;
  while (fromIndex < lowerText.length) {
    const found = lowerText.indexOf(lowerQuery, fromIndex);
    if (found < 0) break;
    matchCount += 1;
    fromIndex = found + lowerQuery.length;
  }

  const start = Math.max(0, firstIdx - 36);
  const end = Math.min(pageTextInfo.text.length, firstIdx + trimmedQuery.length + 72);
  const snippet = pageTextInfo.text.slice(start, end).replace(/\s+/g, ' ').trim();

  return {
    pageNumber: pageTextInfo.pageNumber,
    pageIndex: pageTextInfo.pageIndex,
    snippet,
    matchCount,
  };
}

const generateSessionId = (): string => {
  const cryptoRef = (globalThis as { crypto?: Crypto }).crypto;
  if (cryptoRef?.randomUUID) {
    return cryptoRef.randomUUID();
  }
  return `pdf-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
};

export type LocalPdfSession = {
  getSnapshot: () => LocalPdfSessionSnapshot;
  goToPage: (page: number) => number;
  nextPage: () => number;
  prevPage: () => number;
  setScale: (scale: number) => number;
  getPageTextInfo: (pageNumber?: number) => Promise<LocalPdfPageTextInfo>;
  searchDocument: (query: string) => Promise<LocalPdfPageSearchMatch[]>;
  extractSelectionContext: (
    selectedText: string,
    pageNumber?: number,
  ) => Promise<LocalPdfSelectionContext | null>;
  destroy: () => Promise<void>;
};

export function createLocalPdfSession(
  doc: LocalPdfDocumentLike,
  options?: {
    fileName?: string;
    initialPage?: number;
    initialScale?: number;
    sessionId?: string;
    onDestroy?: () => Promise<void> | void;
  },
): LocalPdfSession {
  const pageCount = Math.max(1, Math.floor(doc.numPages || 1));
  const sessionId = options?.sessionId || generateSessionId();
  const fileName = options?.fileName || 'document.pdf';
  const textCache = new Map<number, LocalPdfPageTextInfo>();

  let currentPage = clampPdfPage(options?.initialPage ?? 1, pageCount);
  let scale = clampPdfScale(options?.initialScale ?? DEFAULT_PDF_SCALE);
  let destroyed = false;

  const getPageTextInfo = async (pageNumber?: number): Promise<LocalPdfPageTextInfo> => {
    const targetPage = clampPdfPage(pageNumber ?? currentPage, pageCount);
    const cached = textCache.get(targetPage);
    if (cached) {
      return cached;
    }
    if (destroyed) {
      return {
        pageNumber: targetPage,
        pageIndex: targetPage - 1,
        text: '',
        itemCount: 0,
        hasTextLayer: false,
      };
    }
    const page = await doc.getPage(targetPage);
    const info = await extractPageTextInfo(page, targetPage);
    textCache.set(targetPage, info);
    return info;
  };

  return {
    getSnapshot: () => ({
      sessionId,
      fileName,
      pageCount,
      currentPage,
      scale,
      destroyed,
    }),
    goToPage: (page: number) => {
      currentPage = clampPdfPage(page, pageCount);
      return currentPage;
    },
    nextPage: () => {
      currentPage = clampPdfPage(currentPage + 1, pageCount);
      return currentPage;
    },
    prevPage: () => {
      currentPage = clampPdfPage(currentPage - 1, pageCount);
      return currentPage;
    },
    setScale: (nextScale: number) => {
      // Scaling or rotating viewport must never reset the reader's current page.
      scale = clampPdfScale(nextScale);
      return scale;
    },
    getPageTextInfo,
    searchDocument: async (query: string) => {
      if (!query.trim() || destroyed) {
        return [];
      }
      const matches: LocalPdfPageSearchMatch[] = [];
      for (let pageNumber = 1; pageNumber <= pageCount; pageNumber += 1) {
        if (destroyed) break;
        const info = await getPageTextInfo(pageNumber);
        const match = searchPageText(info, query);
        if (match) {
          matches.push(match);
        }
      }
      return matches;
    },
    extractSelectionContext: async (selectedText: string, pageNumber?: number) => {
      const info = await getPageTextInfo(pageNumber ?? currentPage);
      return buildSelectionContext(selectedText, info, { fileName });
    },
    destroy: async () => {
      if (destroyed) return;
      destroyed = true;
      textCache.clear();
      try {
        if (typeof doc.destroy === 'function') {
          await doc.destroy();
        }
      } finally {
        try {
          await options?.onDestroy?.();
        } catch {
          // Teardown is best effort and remains idempotent even if the loading task
          // has already completed or rejected its own destroy operation.
        }
      }
    },
  };
}

let pdfjsWorkerConfigured = false;

export type OpenLocalPdfResult = {
  session: LocalPdfSession;
  pdfDocument: PDFDocumentProxy;
};

type PdfLoadingTask = { promise: Promise<PDFDocumentProxy>; destroy: () => Promise<void> | void };

async function startPdfLoad(initOptions: ReturnType<typeof buildLocalPdfDocumentOptions>) {
  const [pdfjs, workerModule] = await Promise.all([
    import('pdfjs-dist/legacy/build/pdf.mjs'),
    import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url'),
  ]);

  if (!pdfjsWorkerConfigured) {
    pdfjs.GlobalWorkerOptions.workerSrc = workerModule.default;
    pdfjsWorkerConfigured = true;
  }

  return pdfjs.getDocument(initOptions);
}

export async function openLocalPdfDocument(
  source: LocalPdfSource,
  options?: {
    fileName?: string;
    initialPage?: number;
    initialScale?: number;
    baseUrl?: string;
    signal?: AbortSignal;
    timeoutMs?: number;
    startLoad?: (options: ReturnType<typeof buildLocalPdfDocumentOptions>) => PdfLoadingTask;
  },
): Promise<OpenLocalPdfResult> {
  const effectiveBaseUrl =
    options?.baseUrl ??
    (typeof import.meta !== 'undefined' && import.meta.env?.BASE_URL
      ? import.meta.env.BASE_URL
      : '/');

  const initOptions = buildLocalPdfDocumentOptions(source, effectiveBaseUrl);
  const loadingTask = options?.startLoad?.(initOptions) ?? await startPdfLoad(initOptions);
  const timeoutMs = options?.timeoutMs ?? ('url' in source && /^https?:\/\//i.test(source.url) ? 30_000 : undefined);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const signal = options?.signal;
  let handleAbort: (() => void) | undefined;
  let handedOff = false;
  let destroyed = false;
  const destroyOnce = () => {
    if (destroyed) return;
    destroyed = true;
    void Promise.resolve().then(() => loadingTask.destroy()).catch(() => {});
  };
  try {
    const pdfDocument = await new Promise<PDFDocumentProxy>((resolve, reject) => {
      const cancel = (error: Error) => {
        reject(error);
        destroyOnce();
      };
      loadingTask.promise.then(resolve, reject);
      handleAbort = () => cancel(new DOMException('PDF load aborted', 'AbortError'));
      if (signal?.aborted) return handleAbort();
      signal?.addEventListener('abort', handleAbort, { once: true });
      if (timeoutMs !== undefined) {
        timer = setTimeout(() => cancel(new Error('PDF 加载超时，请重试。')), timeoutMs);
      }
    });
    if (signal?.aborted) throw new DOMException('PDF load aborted', 'AbortError');
    const session = createLocalPdfSession(pdfDocument, {
      fileName: options?.fileName,
      initialPage: options?.initialPage,
      initialScale: options?.initialScale,
      onDestroy: () => loadingTask.destroy(),
    });
    handedOff = true;
    return { session, pdfDocument };
  } catch (error) {
    if (!handedOff) {
      destroyOnce();
    }
    throw error;
  } finally {
    clearTimeout(timer);
    if (handleAbort) signal?.removeEventListener('abort', handleAbort);
  }
}
