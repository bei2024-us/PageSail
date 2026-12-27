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
        'flex h-full min-h-0 flex-col overflow-hidden rounded-2xl border border-[var(--ps-border)] bg-[var(--ps-bg-subtle)] text-[var(--ps-ink)] ' +
        (dark ? 'scheme-dark' : 'scheme-light') +
        (className ? ` ${className}` : '')
      }
    >
      <div
        className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--ps-border)] bg-[var(--ps-surface)] px-3 py-2 text-xs"
      >
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            aria-label="上一页"
            disabled={pageCount === 0 || currentPage <= 1}
            onClick={() => navigateToPage(currentPage - 1)}
            className="ps-btn-ghost p-1.5 disabled:opacity-35"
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
            <span className="text-[var(--ps-ink-secondary)]">第</span>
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
              className="ps-select w-14 text-center tabular-nums px-1 py-0.5 text-base sm:text-sm"
            />
            <span className="text-[var(--ps-ink-secondary)]">/ {pageCount || '—'} 页</span>
          </form>
          <button
            type="button"
            aria-label="下一页"
            disabled={pageCount === 0 || currentPage >= pageCount}
            onClick={() => navigateToPage(currentPage + 1)}
            className="ps-btn-ghost p-1.5 disabled:opacity-35"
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
            className="ps-btn-ghost p-1.5"
          >
            <ZoomOut size={15} />
          </button>
          <button
            type="button"
            aria-label="适应宽度"
            aria-pressed={fitWidth}
            onClick={() => setFitWidth(true)}
            className={
              'px-2 py-1 tabular-nums ' + (fitWidth ? 'ps-btn-primary' : 'ps-btn-ghost')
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
            className="ps-btn-ghost p-1.5"
          >
            <ZoomIn size={15} />
          </button>
        </div>

        <form onSubmit={(e) => void handleSearchSubmit(e)} className="flex items-center gap-1 rounded-lg border border-[var(--ps-border-strong)] bg-[var(--ps-surface)] focus-within:border-[var(--ps-accent)] px-2 py-1">
          <Search size={13} className="text-[var(--ps-ink-secondary)]" />
          <input
            type="search"
            aria-label="PDF 内检索"
            placeholder="文内查找…"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="w-28 bg-transparent sm:w-36 text-base sm:text-sm outline-none"
          />
          <button
            type="submit"
            disabled={!searchQuery.trim() || isSearching}
            className={
              'shrink-0 rounded-md px-2 py-0.5 text-xs font-semibold transition-colors ' +
              (searchQuery.trim() && !isSearching
                ? 'bg-[var(--ps-accent)] text-[color:var(--ps-accent-ink)] hover:opacity-90'
                : 'border border-[var(--ps-border-strong)] bg-[var(--ps-bg-subtle)] text-[color:var(--ps-ink-secondary)] cursor-not-allowed')
            }
          >
            {isSearching ? '…' : '找'}
          </button>
        </form>
      </div>

      {pageTextInfo && !pageTextInfo.hasTextLayer && !loadError && (
        <div
          role="status"
          className="shrink-0 border-b border-[var(--ps-warn)] bg-[var(--ps-warn-soft)] px-3 py-1.5 text-xs text-[var(--ps-warm-ink)]"
        >
          本页无可复制文字，未伪造正文。
        </div>
      )}

      {searchMatches.length > 0 && (
        <div
          className="flex shrink-0 gap-1.5 overflow-x-auto border-b border-[var(--ps-border)] bg-[var(--ps-surface-raised)] px-3 py-1.5 text-[11px]"
        >
          {searchMatches.map((match) => (
            <button
              key={match.pageNumber}
              type="button"
              onClick={() => navigateToPage(match.pageNumber)}
              className={
                'shrink-0 rounded-md border px-2 py-1 ' +
                (match.pageNumber === currentPage
                  ? 'border-[var(--ps-accent)] bg-[var(--ps-accent-soft)] font-medium text-[var(--ps-accent)]'
                  : 'border-[var(--ps-border-strong)] hover:bg-[var(--ps-surface-tint)]')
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
          <p className="py-12 text-sm text-[var(--ps-ink-secondary)]">正在本机加载 PDF…</p>
        )}
        {loadError && (
          <div role="alert" className="max-w-md rounded-xl bg-[var(--ps-danger-soft)] p-4 text-sm text-[var(--ps-danger)]">
            {loadError}
          </div>
        )}
        {renderError && (
          <div role="alert" className="rounded-lg bg-[var(--ps-danger-soft)] p-3 text-sm text-[var(--ps-danger)]">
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
          <p className="py-12 text-sm text-[var(--ps-ink-secondary)]">暂未选择本地 PDF 文件。</p>
        )}
      </div>
    </div>
  );
}
