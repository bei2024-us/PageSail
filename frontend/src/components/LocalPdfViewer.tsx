import { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Maximize2, Search, ZoomIn, ZoomOut } from 'lucide-react';
import type { PDFDocumentProxy, RenderTask } from 'pdfjs-dist';
import 'pdfjs-dist/web/pdf_viewer.css';
import {
  DEFAULT_PDF_SCALE,
  MAX_PDF_SCALE,
  MIN_PDF_SCALE,
  clampPdfPage,
  clampPdfScale,
  openLocalPdfDocument,
  pdfCanvasOutputScale,
  type LocalPdfPageSearchMatch,
  type LocalPdfPageTextInfo,
  type LocalPdfSelectionContext,
  type LocalPdfSession,
  type LocalPdfSource,
} from '../lib/localPdfSession';

export type LocalPdfViewerProps = {
  source: LocalPdfSource | null;
  fileName?: string;
  initialPage?: number;
  targetPage?: number | null;
  targetPageTrigger?: number;
  dark?: boolean;
  className?: string;
  onPageChange?: (pageNumber: number, pageCount: number) => void;
  onTextSelect?: (selection: LocalPdfSelectionContext) => void;
  onLoadError?: (message: string) => void;
  onSessionReady?: (session: LocalPdfSession | null) => void;
};

export function LocalPdfViewer({
  source,
  fileName,
  initialPage = 1,
  targetPage = null,
  targetPageTrigger = 0,
  dark = false,
  className = '',
  onPageChange,
  onTextSelect,
  onLoadError,
  onSessionReady,
}: LocalPdfViewerProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const textLayerRef = useRef<HTMLDivElement>(null);
  const sessionRef = useRef<LocalPdfSession | null>(null);
  const [pdfDoc, setPdfDoc] = useState<PDFDocumentProxy | null>(null);
  const renderTaskRef = useRef<RenderTask | null>(null);
  const textLayerInstanceRef = useRef<{ cancel: () => void } | null>(null);
  const renderSeqRef = useRef(0);
  const onPageChangeRef = useRef(onPageChange);
  const onTextSelectRef = useRef(onTextSelect);
  const onLoadErrorRef = useRef(onLoadError);
  const onSessionReadyRef = useRef(onSessionReady);

  onPageChangeRef.current = onPageChange;
  onTextSelectRef.current = onTextSelect;
  onLoadErrorRef.current = onLoadError;
  onSessionReadyRef.current = onSessionReady;

  const [isLoading, setIsLoading] = useState(false);
  const [renderError, setRenderError] = useState<string | null>(null);
  const [renderRetryTick, setRenderRetryTick] = useState(0);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [pageCount, setPageCount] = useState(0);
  const [currentPage, setCurrentPage] = useState(initialPage);
  const [pageInput, setPageInput] = useState(String(initialPage));
  const [scale, setScale] = useState(DEFAULT_PDF_SCALE);
  const [fitWidth, setFitWidth] = useState(true);
  const [containerWidth, setContainerWidth] = useState(0);
  const [pageTextInfo, setPageTextInfo] = useState<LocalPdfPageTextInfo | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchMatches, setSearchMatches] = useState<LocalPdfPageSearchMatch[]>([]);
  const [isSearching, setIsSearching] = useState(false);

  const cancelActiveRender = useCallback(() => {
    renderTaskRef.current?.cancel();
    renderTaskRef.current = null;
    textLayerInstanceRef.current?.cancel();
    textLayerInstanceRef.current = null;
  }, []);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const updateWidth = () => {
      const next = Math.floor(el.clientWidth);
      if (next > 0) {
        setContainerWidth(next);
      }
    };
    updateWidth();
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', updateWidth);
      return () => window.removeEventListener('resize', updateWidth);
    }
    const observer = new ResizeObserver(updateWidth);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    let disposed = false;
    cancelActiveRender();
    setPdfDoc(null);
    setLoadError(null);
    setRenderError(null);
    setPageTextInfo(null);
    setSearchMatches([]);

    const cleanupPrevious = () => {
      const prevSession = sessionRef.current;
      sessionRef.current = null;
      onSessionReadyRef.current?.(null);
      if (prevSession) {
        void prevSession.destroy();
      }
    };

    if (!source) {
      cleanupPrevious();
      setPageCount(0);
      setCurrentPage(1);
      setPageInput('1');
      setIsLoading(false);
      return;
    }

    cleanupPrevious();
    setIsLoading(true);
    const loadController = new AbortController();

    void openLocalPdfDocument(source, {
      fileName,
      initialPage,
      initialScale: scale,
      signal: loadController.signal,
    })
      .then(({ session, pdfDocument }) => {
        if (disposed) {
          void session.destroy();
          return;
        }
        sessionRef.current = session;
        onSessionReadyRef.current?.(session);
        setPdfDoc(pdfDocument);
        const snapshot = session.getSnapshot();
        setPageCount(snapshot.pageCount);
        setCurrentPage(snapshot.currentPage);
        setPageInput(String(snapshot.currentPage));
        setScale(snapshot.scale);
        onPageChangeRef.current?.(snapshot.currentPage, snapshot.pageCount);
      })
      .catch((error) => {
        if (disposed || (error instanceof DOMException && error.name === 'AbortError')) return;
        const message =
          error instanceof Error && error.message
            ? `无法打开此 PDF：${error.message}`
            : '无法打开此 PDF，请确认文件完整且未损坏。';
        setLoadError(message);
        setPageCount(0);
        onLoadErrorRef.current?.(message);
      })
      .finally(() => {
        if (!disposed) {
          setIsLoading(false);
        }
      });

    return () => {
      disposed = true;
      loadController.abort();
      cancelActiveRender();
      cleanupPrevious();
    };
  }, [source, fileName]);

  useEffect(() => {
    if (!targetPage || pageCount <= 0) return;
    const clamped = clampPdfPage(targetPage, pageCount);
    setCurrentPage(clamped);
    setPageInput(String(clamped));
    sessionRef.current?.goToPage(clamped);
    onPageChangeRef.current?.(clamped, pageCount);
  }, [targetPage, targetPageTrigger, pageCount]);

  useEffect(() => {
    const session = sessionRef.current;
    const canvas = canvasRef.current;
    const textLayerEl = textLayerRef.current;
    if (isLoading || !pdfDoc || !session || !canvas || !textLayerEl || pageCount === 0) {
      return;
    }

    const seq = renderSeqRef.current + 1;
    renderSeqRef.current = seq;
    setRenderError(null);
    cancelActiveRender();
    session.goToPage(currentPage);

    void (async () => {
      try {
        const [page, textInfo, pdfjs] = await Promise.all([
          pdfDoc.getPage(currentPage),
          session.getPageTextInfo(currentPage),
          import('pdfjs-dist/legacy/build/pdf.mjs'),
        ]);
        if (renderSeqRef.current !== seq) return;

        setPageTextInfo(textInfo);

        const baseViewport = page.getViewport({ scale: 1 });
        const effectiveScale =
          fitWidth && containerWidth > 48 && baseViewport.width > 0
            ? clampPdfScale((containerWidth - 32) / baseViewport.width)
            : clampPdfScale(scale);

        session.setScale(effectiveScale);
        const viewport = page.getViewport({ scale: effectiveScale });
        const outputScale = pdfCanvasOutputScale(viewport.width, viewport.height, window.devicePixelRatio);

        canvas.width = Math.max(1, Math.floor(viewport.width * outputScale));
        canvas.height = Math.max(1, Math.floor(viewport.height * outputScale));
        canvas.style.width = `${Math.floor(viewport.width)}px`;
        canvas.style.height = `${Math.floor(viewport.height)}px`;

        const transform =
          outputScale !== 1 ? [outputScale, 0, 0, outputScale, 0, 0] : undefined;
        const renderTask = page.render({
          canvas,
          viewport,
          transform,
        });
        renderTaskRef.current = renderTask;
        await renderTask.promise;
        if (renderSeqRef.current !== seq) return;

        textLayerEl.innerHTML = '';
        textLayerEl.style.width = `${Math.floor(viewport.width)}px`;
        textLayerEl.style.height = `${Math.floor(viewport.height)}px`;
        textLayerEl.style.setProperty('--scale-factor', String(viewport.scale));
        textLayerEl.style.setProperty('--total-scale-factor', String(viewport.scale));

        if (textInfo.hasTextLayer) {
          const textContent = await page.getTextContent();
          if (renderSeqRef.current !== seq) return;
          const textLayer = new pdfjs.TextLayer({
            textContentSource: textContent,
            container: textLayerEl,
            viewport,
          });
          textLayerInstanceRef.current = textLayer;
          await textLayer.render();
        }
      } catch (error) {
        if (
          error &&
          typeof error === 'object' &&
          'name' in error &&
          (error as { name?: string }).name === 'RenderingCancelledException'
        ) {
          return;
        }
        if (renderSeqRef.current === seq) {
          setRenderError('当前页面渲染失败。');
        }
      }
    })();

    return () => {
      renderSeqRef.current += 1;
      cancelActiveRender();
    };
  }, [cancelActiveRender, containerWidth, currentPage, fitWidth, isLoading, pageCount, pdfDoc, renderRetryTick, scale]);

  const navigateToPage = (targetPage: number) => {
    if (pageCount === 0) return;
    const clamped = clampPdfPage(targetPage, pageCount);
    setCurrentPage(clamped);
    setPageInput(String(clamped));
    sessionRef.current?.goToPage(clamped);
    onPageChangeRef.current?.(clamped, pageCount);
  };

  const handleSearchSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const session = sessionRef.current;
    if (!session || !searchQuery.trim()) {
      setSearchMatches([]);
      return;
    }
    setIsSearching(true);
    try {
      const matches = await session.searchDocument(searchQuery);
      setSearchMatches(matches);
      if (matches.length > 0) {
        navigateToPage(matches[0].pageNumber);
      }
    } finally {
      setIsSearching(false);
    }
  };

  const handleTextSelection = () => {
    const selectionText = window.getSelection()?.toString().trim() || '';
    const session = sessionRef.current;
    if (!selectionText || !session) return;
    void session.extractSelectionContext(selectionText, currentPage).then((context) => {
      if (context) {
        onTextSelectRef.current?.(context);
      }
    });
  };

  return (
    <div
      className={
        `flex h-full min-h-0 flex-col overflow-hidden rounded-2xl border ` +
        (dark
          ? 'border-slate-700/70 bg-[#14161b] text-slate-100'
          : 'border-slate-200 bg-slate-100/80 text-slate-800') +
        (className ? ` ${className}` : '')
      }
    >
      <div
        className={
          'flex shrink-0 flex-wrap items-center justify-between gap-2 border-b px-3 py-2 text-xs ' +
          (dark ? 'border-slate-700/70 bg-[#1b1e25]' : 'border-slate-200 bg-white')
        }
      >
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            aria-label="上一页"
            disabled={pageCount === 0 || currentPage <= 1}
            onClick={() => navigateToPage(currentPage - 1)}
            className="rounded-lg p-1.5 hover:bg-slate-500/15 disabled:opacity-35"
          >
            <ChevronLeft size={16} />
          </button>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const parsed = Number.parseInt(pageInput, 10);
              if (Number.isFinite(parsed)) {
                navigateToPage(parsed);
              }
            }}
            className="flex items-center gap-1"
          >
            <span className="opacity-70">第</span>
            <input
              type="text"
              inputMode="numeric"
              aria-label="页码"
              value={pageInput}
              onChange={(e) => setPageInput(e.target.value)}
              onBlur={() => {
                const parsed = Number.parseInt(pageInput, 10);
                if (Number.isFinite(parsed)) navigateToPage(parsed);
                else setPageInput(String(currentPage));
              }}
              className="w-11 rounded border border-current/20 bg-transparent px-1 py-0.5 text-center outline-none"
            />
            <span className="opacity-70">/ {pageCount || '—'} 页</span>
          </form>
          <button
            type="button"
            aria-label="下一页"
            disabled={pageCount === 0 || currentPage >= pageCount}
            onClick={() => navigateToPage(currentPage + 1)}
            className="rounded-lg p-1.5 hover:bg-slate-500/15 disabled:opacity-35"
          >
            <ChevronRight size={16} />
          </button>
        </div>

        <div className="flex items-center gap-1">
          <button
            type="button"
            aria-label="缩小"
            onClick={() => {
              setFitWidth(false);
              setScale((s) => clampPdfScale(Math.max(MIN_PDF_SCALE, s - 0.15)));
            }}
            className="rounded-lg p-1.5 hover:bg-slate-500/15"
          >
            <ZoomOut size={15} />
          </button>
          <button
            type="button"
            aria-label="适应宽度"
            aria-pressed={fitWidth}
            onClick={() => setFitWidth(true)}
            className={
              'flex items-center gap-1 rounded-lg px-2 py-1 ' +
              (fitWidth ? 'bg-[#6B46C1] text-white' : 'hover:bg-slate-500/15')
            }
          >
            <Maximize2 size={13} />
            <span>适应宽度</span>
          </button>
          <button
            type="button"
            aria-label="放大"
            onClick={() => {
              setFitWidth(false);
              setScale((s) => clampPdfScale(Math.min(MAX_PDF_SCALE, s + 0.15)));
            }}
            className="rounded-lg p-1.5 hover:bg-slate-500/15"
          >
            <ZoomIn size={15} />
          </button>
        </div>

        <form onSubmit={(e) => void handleSearchSubmit(e)} className="flex items-center gap-1 rounded-lg border border-current/20 px-2 py-1">
          <Search size={13} className="opacity-70" />
          <input
            type="search"
            aria-label="PDF 内检索"
            placeholder="文内查找…"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="w-28 bg-transparent text-xs outline-none sm:w-36"
          />
          <button
            type="submit"
            disabled={!searchQuery.trim() || isSearching}
            className="font-medium text-[#6B46C1] disabled:opacity-40 dark:text-violet-300"
          >
            {isSearching ? '…' : '找'}
          </button>
        </form>
      </div>

      {pageTextInfo && !pageTextInfo.hasTextLayer && !loadError && (
        <div
          role="status"
          className="shrink-0 border-b border-amber-500/30 bg-amber-500/10 px-3 py-1.5 text-xs text-amber-800 dark:text-amber-200"
        >
          本页无可复制文字，未伪造正文。
        </div>
      )}

      {searchMatches.length > 0 && (
        <div
          className={
            'flex shrink-0 gap-1.5 overflow-x-auto border-b px-3 py-1.5 text-[11px] ' +
            (dark ? 'border-slate-700/70 bg-[#181b22]' : 'border-slate-200 bg-slate-50')
          }
        >
          {searchMatches.map((match) => (
            <button
              key={match.pageNumber}
              type="button"
              onClick={() => navigateToPage(match.pageNumber)}
              className={
                'shrink-0 rounded-md border px-2 py-1 ' +
                (match.pageNumber === currentPage
                  ? 'border-[#6B46C1] bg-[#6B46C1]/15 font-medium'
                  : 'border-current/15 hover:bg-slate-500/10')
              }
            >
              第 {match.pageNumber} 页（{match.matchCount}）
            </button>
          ))}
        </div>
      )}

      <div
        ref={containerRef}
        onMouseUp={handleTextSelection}
        onTouchEnd={handleTextSelection}
        className="relative flex min-h-0 flex-1 items-start justify-center overflow-auto p-4"
      >
        {isLoading && (
          <p className="py-12 text-sm opacity-70">正在本机加载 PDF…</p>
        )}
        {loadError && (
          <div role="alert" className="max-w-md rounded-xl bg-rose-500/10 p-4 text-sm text-rose-700 dark:text-rose-300">
            {loadError}
          </div>
        )}
        {renderError && (
          <div role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-800">
            {renderError}
            <button type="button" className="ml-2 underline" onClick={() => setRenderRetryTick((tick) => tick + 1)}>
              重试当前页
            </button>
          </div>
        )}
        {!isLoading && !loadError && pageCount > 0 && (
          <div hidden={Boolean(renderError)} className="relative bg-white shadow-md">
            <canvas ref={canvasRef} className="block" />
            <div
              ref={textLayerRef}
              className="textLayer pointer-events-auto absolute inset-0 select-text overflow-hidden"
            />
          </div>
        )}
        {!isLoading && !loadError && !source && (
          <p className="py-12 text-sm opacity-60">暂未选择本地 PDF 文件。</p>
        )}
      </div>
    </div>
  );
}
