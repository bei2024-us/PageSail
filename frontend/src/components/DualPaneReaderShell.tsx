import { createContext, lazy, Suspense, startTransition, use, useMemo, useCallback, useEffect, useRef, useState, ViewTransition } from 'react';
import { Columns2, FileText, Loader2, RefreshCw, X } from 'lucide-react';
import { cn } from '../lib/utils';
import { fetchDocumentSourceUrl } from '../api/documentSource';
import type { LocalPdfSource } from '../lib/localPdfSession';
import type { ReaderLayoutMode } from '../lib/dualPaneMapping';

const LazyLocalPdfViewer = lazy(() =>
  import('./LocalPdfViewer').then((mod) => ({ default: mod.LocalPdfViewer })),
);

type Props = {
  docId: string;
  fileName?: string;
  layoutMode: ReaderLayoutMode;
  onLayoutModeChange: (mode: ReaderLayoutMode) => void;
  targetPage: number | null;
  isDarkMode: boolean;
  children: React.ReactNode;
};

type DualPaneValue = Omit<Props, 'children' | 'onLayoutModeChange'> & {
  setLayoutMode: Props['onLayoutModeChange'];
  source: LocalPdfSource | null;
  loading: boolean;
  error: string;
  retry: () => void;
};

const DualPaneContext = createContext<DualPaneValue | null>(null);

export function useDualPane() {
  const context = use(DualPaneContext);
  if (!context) throw new Error('useDualPane must be used inside DualPane.Root');
  return context;
}

function ModeToggle() {
  const { layoutMode, setLayoutMode, isDarkMode } = useDualPane();
  return <DualPaneModeToggle layoutMode={layoutMode} onLayoutModeChange={setLayoutMode} isDarkMode={isDarkMode} />;
}

export function DualPaneModeToggle({
  layoutMode,
  onLayoutModeChange,
  isDarkMode,
}: Pick<Props, 'layoutMode' | 'onLayoutModeChange' | 'isDarkMode'>) {
  const changeMode = (mode: ReaderLayoutMode) => startTransition(() => onLayoutModeChange(mode));
  const buttonClass = (active: boolean) =>
    cn(
      'inline-flex items-center gap-1 rounded-[6px] px-2.5 py-1 text-[11px] font-medium transition-colors whitespace-nowrap',
      active
        ? 'bg-[var(--ps-accent-soft)] text-[var(--ps-accent)]'
        : 'text-[var(--ps-ink-muted)] hover:text-[var(--ps-ink)] hover:bg-[var(--ps-surface-tint)]',
    );

  return (
    <div
      role="group"
      aria-label="原页对照视图"
      className="inline-flex items-center gap-0.5 rounded-lg border p-0.5 text-[11px]"
      style={{
        borderColor: 'var(--ps-border)',
        backgroundColor: 'var(--ps-bg-subtle)',
      }}
    >
      <button
        type="button"
        aria-pressed={layoutMode === 'markdown'}
        onClick={() => changeMode('markdown')}
        className={buttonClass(layoutMode === 'markdown')}
      >
        精读
      </button>
      <button
        type="button"
        aria-pressed={layoutMode === 'split'}
        onClick={() => changeMode('split')}
        className={cn(buttonClass(layoutMode === 'split'), 'hidden lg:inline-flex')}
      >
        <Columns2 className="h-3 w-3" />
        双栏
      </button>
      <button
        type="button"
        aria-pressed={layoutMode === 'original_pdf'}
        onClick={() => changeMode('original_pdf')}
        className={buttonClass(layoutMode === 'original_pdf')}
      >
        <FileText className="h-3 w-3" />
        原页
      </button>
    </div>
  );
}

function Root({
  docId,
  fileName,
  layoutMode,
  onLayoutModeChange,
  targetPage,
  isDarkMode,
  children,
}: Props) {
  const [source, setSource] = useState<LocalPdfSource | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [retryToken, setRetryToken] = useState(0);
  const loadedDocIdRef = useRef<string | null>(null);
  const expiresAtMsRef = useRef<number>(0);

  useEffect(() => {
    loadedDocIdRef.current = null;
    expiresAtMsRef.current = 0;
    setSource(null);
    setError('');
    setLoading(false);
  }, [docId]);

  useEffect(() => {
    if (layoutMode === 'markdown' || !docId) return;
    if (loadedDocIdRef.current === docId && Date.now() < expiresAtMsRef.current - 60_000) return;

    let active = true;
    setLoading(true);
    setError('');
    void fetchDocumentSourceUrl(docId)
      .then((res) => {
        if (!active) return;
        loadedDocIdRef.current = docId;
        const ttlSec = typeof res.expires_in_sec === 'number' && res.expires_in_sec > 0 ? res.expires_in_sec : 900;
        expiresAtMsRef.current = Date.now() + ttlSec * 1000;
        setSource({ url: res.signed_url });
      })
      .catch(() => {
        if (!active) return;
        setError('未能获取原件签名地址，可能尚未留存原件或网络不可用。');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [docId, layoutMode, retryToken]);

  const handleRetry = useCallback(() => {
    loadedDocIdRef.current = null;
    expiresAtMsRef.current = 0;
    setSource(null);
    setError('');
    setRetryToken((n) => n + 1);
  }, []);

  const value = useMemo<DualPaneValue>(() => ({
    docId, fileName, layoutMode, setLayoutMode: onLayoutModeChange, targetPage, isDarkMode,
    source, loading, error, retry: handleRetry,
  }), [docId, fileName, layoutMode, onLayoutModeChange, targetPage, isDarkMode, source, loading, error, handleRetry]);

  return <DualPaneContext value={value}>{children}</DualPaneContext>;
}

function Viewport({ children }: Pick<Props, 'children'>) {
  const { layoutMode, setLayoutMode } = useDualPane();
  const container = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (layoutMode !== 'split' || !container.current || typeof ResizeObserver === 'undefined') return;
    // Match the grid's container query when rotation or another panel narrows the reader.
    const observer = new ResizeObserver(([entry]) => {
      const width = entry.contentRect.width;
      if (width > 0 && width < 900) setLayoutMode('markdown');
    });
    observer.observe(container.current);
    return () => observer.disconnect();
  }, [layoutMode, setLayoutMode]);
  return (
    <div ref={container} className="dual-pane-container">
      <div className={layoutMode === 'split' ? 'dual-pane-grid gap-4 px-3' : undefined}>
        {children}
      </div>
    </div>
  );
}

function Content({ children }: Pick<Props, 'children'>) {
  const { layoutMode } = useDualPane();
  if (layoutMode === 'original_pdf') return null;
  return (
    <ViewTransition default="none" enter="fade-in" exit="fade-out">
      <div className="min-w-0">{children}</div>
    </ViewTransition>
  );
}

function PdfPane() {
  const { layoutMode, setLayoutMode, fileName, targetPage, isDarkMode, source, loading, error, retry } = useDualPane();
  if (layoutMode === 'markdown') return null;

  const pdfPane = (
    <div
      className="relative flex h-full min-h-[60vh] flex-col overflow-hidden rounded-xl border"
      style={{
        borderColor: 'var(--ps-border-strong)',
        backgroundColor: 'var(--ps-surface)',
      }}
    >
      <div
        className="flex items-center justify-between border-b px-3 py-2 text-xs"
        style={{
          borderColor: 'var(--ps-border)',
          color: 'var(--ps-ink-secondary)',
          backgroundColor: 'var(--ps-bg-subtle)',
        }}
      >
        <span className="truncate font-medium">
          原页 PDF{fileName ? ` · ${fileName}` : ''}
          {targetPage ? `（定位第 ${targetPage} 页）` : '（当前段无可靠页码映射）'}
        </span>
        <button
          type="button"
          aria-label="返回精读视图"
          onClick={() => startTransition(() => setLayoutMode('markdown'))}
          className="ps-btn-ghost h-6 w-6 p-0"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-auto">
        {loading ? (
          <div className="flex h-full min-h-[240px] items-center justify-center gap-2 text-xs opacity-70">
            <Loader2 className="h-4 w-4 animate-spin" />
            正在获取原件短期签名地址…
          </div>
        ) : error ? (
          <div className="flex h-full min-h-[240px] flex-col items-center justify-center gap-3 p-6 text-center text-xs">
            <p className="max-w-xs text-amber-600 dark:text-amber-300">{error}</p>
            <button
              type="button"
              onClick={retry}
              className={cn(
                'inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 font-medium transition-colors',
                isDarkMode
                  ? 'border-white/20 bg-white/5 text-gray-100 hover:bg-white/10'
                  : 'border-black/15 bg-white text-gray-800 hover:bg-black/5',
              )}
            >
              <RefreshCw className="h-3.5 w-3.5" />
              重试加载原页
            </button>
          </div>
        ) : source ? (
          <Suspense
            fallback={
              <div className="flex h-full min-h-[240px] items-center justify-center gap-2 text-xs opacity-70">
                <Loader2 className="h-4 w-4 animate-spin" />
                正在加载 PDF 阅读组件…
              </div>
            }
          >
            <LazyLocalPdfViewer
              source={source}
              fileName={fileName}
              targetPage={targetPage}
              dark={isDarkMode}
              className="h-full"
            />
          </Suspense>
        ) : null}
      </div>
    </div>
  );

  return (
    <ViewTransition default="none" enter="fade-in" exit="fade-out">
      <aside className={layoutMode === 'split'
        ? 'sticky top-20 h-[calc(100vh-6rem)] min-w-0'
        : 'mx-auto h-[calc(100vh-5rem)] max-w-5xl px-4 pb-6 pt-20'}
      >
        {pdfPane}
      </aside>
    </ViewTransition>
  );
}

export const DualPane = { Root, ModeToggle, Viewport, Content, PdfPane };

export function DualPaneReaderShell({ children, ...props }: Props) {
  return (
    <DualPane.Root {...props}>
      <DualPane.Viewport>
        <DualPane.Content>{children}</DualPane.Content>
        <DualPane.PdfPane />
      </DualPane.Viewport>
    </DualPane.Root>
  );
}
