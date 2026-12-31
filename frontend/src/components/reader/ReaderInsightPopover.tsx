import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { ArrowRight, ArrowUpRight, Compass, FileText, X } from 'lucide-react';
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type RefObject,
} from 'react';
import { formatInsightExcerpt } from '../../lib/documentTitle';
import {
  computeInsightPopoverPosition,
  type InsightAnchorRect,
  type InsightCardSize,
} from '../../lib/readerInsightPosition';
import type { InsightData } from '../../store/useAppStore';
import { MathRichText } from '../MathRichText';

type ReaderInsightPopoverProps = {
  open: boolean;
  insight: InsightData;
  anchorRect: DOMRect | null;
  triggerRef: RefObject<HTMLElement | null>;
  onClose: () => void;
  onOpenSourceDoc: (docId: string, snippet: string | null | undefined) => Promise<void> | void;
  onMissingSourceDoc: () => void;
  onOpenAllClues?: () => void;
  inspectorOpen?: boolean;
};

const DEFAULT_DESKTOP_CARD_SIZE: InsightCardSize = { width: 380, height: 260 };

function toAnchorRect(rect: DOMRect | null): InsightAnchorRect | null {
  if (!rect) return null;
  return {
    top: rect.top,
    bottom: rect.bottom,
    left: rect.left,
    right: rect.right,
    width: rect.width,
    height: rect.height,
  };
}

function getFocusableElements(container: HTMLElement): HTMLElement[] {
  return Array.from(
    container.querySelectorAll<HTMLElement>(
      'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
    ),
  ).filter((el) => el.getAttribute('aria-hidden') !== 'true');
}

export function ReaderInsightPopover({
  open,
  insight,
  anchorRect,
  triggerRef,
  onClose,
  onOpenSourceDoc,
  onMissingSourceDoc,
  onOpenAllClues,
  inspectorOpen = false,
}: ReaderInsightPopoverProps) {
  const prefersReducedMotion = useReducedMotion();
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const closeButtonRef = useRef<HTMLButtonElement | null>(null);
  const [isDesktop, setIsDesktop] = useState(() =>
    typeof window !== 'undefined' ? window.matchMedia('(min-width: 768px)').matches : true,
  );
  const [liveAnchor, setLiveAnchor] = useState<InsightAnchorRect | null>(() => toAnchorRect(anchorRect));
  const [viewport, setViewport] = useState(() => ({
    width: typeof window !== 'undefined' ? window.innerWidth : 1280,
    height: typeof window !== 'undefined' ? window.innerHeight : 800,
  }));
  const [cardSize, setCardSize] = useState<InsightCardSize>(DEFAULT_DESKTOP_CARD_SIZE);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const mq = window.matchMedia('(min-width: 768px)');
    const sync = () => setIsDesktop(mq.matches);
    sync();
    mq.addEventListener('change', sync);
    return () => mq.removeEventListener('change', sync);
  }, []);

  useLayoutEffect(() => {
    if (!open || typeof window === 'undefined') return;
    const nextViewport = { width: window.innerWidth, height: window.innerHeight };
    setViewport(nextViewport);
    const connectedRect =
      triggerRef.current && triggerRef.current.isConnected
        ? triggerRef.current.getBoundingClientRect()
        : anchorRect;
    setLiveAnchor(toAnchorRect(connectedRect));
  }, [open, isDesktop, anchorRect, insight?.docId, insight?.chunkId, insight?.paragraphId, insight?.phrase, triggerRef]);

  useLayoutEffect(() => {
    if (!open || !isDesktop || typeof window === 'undefined') return;
    const node = popoverRef.current;
    if (!node) return;
    const measure = () => {
      const rect = node.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setCardSize((prev) =>
          Math.abs(prev.width - rect.width) > 1 || Math.abs(prev.height - rect.height) > 1
            ? { width: rect.width, height: rect.height }
            : prev,
        );
      }
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(node);
    return () => ro.disconnect();
  }, [open, isDesktop, insight?.text, insight?.citations.length, insight?.relatedCount]);

  const desktopPosition = useMemo(() => {
    if (!isDesktop || !liveAnchor) return null;
    return computeInsightPopoverPosition(liveAnchor, viewport, cardSize);
  }, [isDesktop, liveAnchor, viewport, cardSize]);

  useEffect(() => {
    if (!open || !isDesktop || !desktopPosition || desktopPosition.visible) return;
    onClose();
  }, [open, isDesktop, desktopPosition, onClose]);

  useEffect(() => {
    if (!open || typeof window === 'undefined') return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
        if (triggerRef.current?.isConnected) {
          triggerRef.current.focus({ preventScroll: true });
        }
        return;
      }
      if (!isDesktop && event.key === 'Tab' && popoverRef.current) {
        const focusables = getFocusableElements(popoverRef.current);
        if (focusables.length === 0) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        const active = document.activeElement as HTMLElement | null;
        if (event.shiftKey) {
          if (!active || active === first || !popoverRef.current.contains(active)) {
            event.preventDefault();
            last.focus();
          }
        } else if (!active || active === last || !popoverRef.current.contains(active)) {
          event.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, isDesktop, onClose, triggerRef]);

  useEffect(() => {
    if (!open || isDesktop || typeof document === 'undefined') return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const focusTimer = window.requestAnimationFrame(() => {
      closeButtonRef.current?.focus({ preventScroll: true });
    });
    return () => {
      window.cancelAnimationFrame(focusTimer);
      document.body.style.overflow = previousOverflow;
    };
  }, [open, isDesktop]);

  useEffect(() => {
    if (!open || !isDesktop || typeof document === 'undefined') return;
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (popoverRef.current?.contains(target)) return;
      if (triggerRef.current?.contains(target)) return;
      onClose();
    };
    document.addEventListener('pointerdown', handlePointerDown);
    return () => document.removeEventListener('pointerdown', handlePointerDown);
  }, [open, isDesktop, onClose, triggerRef]);

  useEffect(() => {
    if (!open || !isDesktop || typeof window === 'undefined') return;
    const syncPosition = (event?: Event) => {
      if (event?.type === 'scroll' && event.target instanceof Node && popoverRef.current?.contains(event.target)) {
        return;
      }
      const nextViewport = { width: window.innerWidth, height: window.innerHeight };
      setViewport(nextViewport);
      const trigger = triggerRef.current;
      if (!trigger || !trigger.isConnected) {
        onClose();
        return;
      }
      const nextAnchor = toAnchorRect(trigger.getBoundingClientRect());
      if (!nextAnchor) return;
      const nextPos = computeInsightPopoverPosition(nextAnchor, nextViewport, cardSize);
      if (!nextPos.visible) {
        onClose();
        return;
      }
      setLiveAnchor(nextAnchor);
    };
    window.addEventListener('resize', syncPosition);
    window.addEventListener('scroll', syncPosition, { capture: true, passive: true });
    return () => {
      window.removeEventListener('resize', syncPosition);
      window.removeEventListener('scroll', syncPosition, { capture: true });
    };
  }, [open, isDesktop, cardSize, onClose, triggerRef]);

  const cleanedExcerpt = useMemo(
    () => (insight ? formatInsightExcerpt(insight.text, 420) : ''),
    [insight],
  );

  const handleCloseClick = () => {
    onClose();
    if (triggerRef.current?.isConnected) {
      triggerRef.current.focus({ preventScroll: true });
    }
  };

  const shouldRenderDialog = open && Boolean(insight) && (!isDesktop || !desktopPosition || desktopPosition.visible);
  const hasMultipleClues = !inspectorOpen && Boolean(onOpenAllClues) && (insight?.relatedCount ?? 0) > 1;
  const placement = desktopPosition?.placement ?? 'bottom';
  const desktopMaxHeight = desktopPosition
    ? `${Math.min(480, Math.max(120, desktopPosition.maxHeight))}px`
    : 'min(68dvh, 480px)';

  const desktopStyle: CSSProperties = desktopPosition
    ? {
        top: `${desktopPosition.top}px`,
        left: `${desktopPosition.left}px`,
        maxHeight: desktopMaxHeight,
        transformOrigin: placement === 'top' ? 'bottom left' : placement === 'center' ? 'center' : 'top left',
        backgroundColor: 'var(--ps-surface-raised)',
        borderColor: 'var(--ps-border-strong)',
        boxShadow: 'var(--ps-shadow-lg)',
        color: 'var(--ps-ink)',
      }
    : {
        top: '50%',
        left: '50%',
        maxHeight: desktopMaxHeight,
        transform: 'translate(-50%, -50%)',
        backgroundColor: 'var(--ps-surface-raised)',
        borderColor: 'var(--ps-border-strong)',
        boxShadow: 'var(--ps-shadow-lg)',
        color: 'var(--ps-ink)',
      };

  const mobileStyle: CSSProperties = {
    backgroundColor: 'var(--ps-surface-raised)',
    borderColor: 'var(--ps-border-strong)',
    boxShadow: 'var(--ps-shadow-lg)',
    color: 'var(--ps-ink)',
  };

  const desktopInitial = prefersReducedMotion
    ? { opacity: 0 }
    : { opacity: 0, y: placement === 'top' ? 6 : placement === 'center' ? 0 : -6, scale: 0.98 };
  const desktopAnimate = prefersReducedMotion ? { opacity: 1 } : { opacity: 1, y: 0, scale: 1 };
  const desktopExit = prefersReducedMotion
    ? { opacity: 0 }
    : { opacity: 0, y: placement === 'top' ? 4 : placement === 'center' ? 0 : -4, scale: 0.98 };

  const headerContent = insight && (
    <div
      className="flex shrink-0 items-center justify-between gap-2 border-b px-4 py-2.5"
      style={{ borderColor: 'var(--ps-border)' }}
    >
      <div className="flex min-w-0 items-center gap-2">
        <Compass className="h-4 w-4 shrink-0" style={{ color: 'var(--ps-accent)' }} />
        <h3 className="truncate text-[13px] font-semibold" style={{ color: 'var(--ps-ink)' }}>
          思跃关联
        </h3>
        {insight.sourceLabel && (
          <span
            className="ps-tag shrink-0"
            style={{
              backgroundColor: 'var(--ps-accent-soft)',
              color: 'var(--ps-accent)',
            }}
          >
            {insight.sourceLabel}
          </span>
        )}
      </div>
      <button
        ref={closeButtonRef}
        type="button"
        aria-label="关闭关联洞察"
        onClick={handleCloseClick}
        className="ps-btn-ghost -mr-1.5 inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-lg p-0 md:h-8 md:w-8"
        style={{ color: 'var(--ps-ink-muted)' }}
      >
        <X className="h-4 w-4" />
      </button>
    </div>
  );

  const excerptContent = insight && (
    <div className="space-y-2.5 px-4 py-3">
      {insight.phrase && (
        <p className="text-[12px] leading-5" style={{ color: 'var(--ps-ink-muted)' }}>
          关于{' '}
          <span className="font-medium" style={{ color: 'var(--ps-ink)' }}>
            「{insight.phrase}」
          </span>{' '}
          {insight.isSameDoc ? '的文内呼应' : '的跨文线索'}
        </p>
      )}

      {cleanedExcerpt && (
        <blockquote
          className="rounded-r-[8px] border-l-2 px-3.5 py-2.5 text-[13.5px] leading-[1.68] break-words [overflow-wrap:anywhere] [&_p:last-child]:mb-0"
          style={{
            backgroundColor: 'var(--ps-bg-subtle)',
            borderLeftColor: 'var(--ps-accent)',
            color: 'var(--ps-ink)',
          }}
        >
          <MathRichText text={cleanedExcerpt} compact />
        </blockquote>
      )}
    </div>
  );

  const footerContent = insight && (
    <div
      className="space-y-2 border-t px-4 py-3"
      style={{ borderColor: 'var(--ps-border)' }}
    >
      {insight.citations.map((citation) => (
        <button
          key={citation.id}
          type="button"
          onClick={() => {
            if (citation.docId) {
              onClose();
              void onOpenSourceDoc(citation.docId, citation.content);
            } else {
              onMissingSourceDoc();
            }
          }}
          className="group flex min-h-11 w-full items-center justify-between gap-3 rounded-[10px] border px-3 py-2 text-left transition-colors hover:border-[var(--ps-accent)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ps-accent)] md:min-h-0"
          style={{
            borderColor: 'var(--ps-border)',
            backgroundColor: 'var(--ps-surface)',
          }}
        >
          <span className="flex min-w-0 items-start gap-2.5">
            <FileText
              className="mt-0.5 h-4 w-4 shrink-0"
              style={{ color: 'var(--ps-ink-muted)' }}
            />
            <span className="block min-w-0">
              <span
                className="font-display line-clamp-1 block text-[13px] font-medium"
                style={{ color: 'var(--ps-ink)' }}
              >
                <MathRichText text={citation.title} inline compact />
              </span>
              {citation.sectionTitle && (
                <span
                  className="mt-0.5 line-clamp-1 block text-[11px]"
                  style={{ color: 'var(--ps-ink-muted)' }}
                >
                  {citation.sectionTitle}
                </span>
              )}
            </span>
          </span>
          <span
            className="inline-flex shrink-0 items-center gap-0.5 text-[12px] font-medium"
            style={{ color: 'var(--ps-accent)' }}
          >
            <span>跳转原文</span>
            <ArrowUpRight className="h-3.5 w-3.5 transition-transform duration-150 motion-safe:group-hover:-translate-y-0.5 motion-safe:group-hover:translate-x-0.5" />
          </span>
        </button>
      ))}

      {hasMultipleClues && (
        <button
          type="button"
          onClick={() => {
            onClose();
            onOpenAllClues?.();
          }}
          className="inline-flex min-h-11 w-full items-center justify-center gap-1.5 rounded-[10px] px-3 py-2 text-[12px] font-medium transition-colors hover:bg-[var(--ps-accent-soft)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ps-accent)] md:min-h-8"
          style={{ color: 'var(--ps-accent)' }}
        >
          <span>在研读栏查看全部 {insight.relatedCount} 条线索</span>
          <ArrowRight className="h-3.5 w-3.5" />
        </button>
      )}
    </div>
  );

  return (
    <AnimatePresence>
      {shouldRenderDialog && insight && (
        <>
          {!isDesktop && (
            <motion.div
              key="insight-mobile-backdrop"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: prefersReducedMotion ? 0.08 : 0.16 }}
              onClick={handleCloseClick}
              className="fixed inset-0 z-[60]"
              style={{ backgroundColor: 'var(--ps-scrim, rgba(14, 18, 22, 0.30))' }}
              aria-hidden="true"
            />
          )}

          <motion.div
            key={isDesktop ? 'insight-desktop-popover' : 'insight-mobile-sheet'}
            ref={popoverRef}
            role="dialog"
            aria-modal={!isDesktop}
            aria-label="思跃关联洞察"
            data-placement={isDesktop ? placement : 'bottom-sheet'}
            initial={
              isDesktop
                ? desktopInitial
                : prefersReducedMotion
                  ? { opacity: 0 }
                  : { opacity: 0, y: 28 }
            }
            animate={
              isDesktop
                ? desktopAnimate
                : prefersReducedMotion
                  ? { opacity: 1 }
                  : { opacity: 1, y: 0 }
            }
            exit={
              isDesktop
                ? desktopExit
                : prefersReducedMotion
                  ? { opacity: 0 }
                  : { opacity: 0, y: 20 }
            }
            transition={{
              duration: prefersReducedMotion ? 0.08 : isDesktop ? 0.18 : 0.2,
              ease: [0.2, 0.72, 0.25, 1],
            }}
            style={isDesktop ? desktopStyle : mobileStyle}
            className={
              isDesktop
                ? 'fixed z-[61] flex w-[min(380px,calc(100vw-32px))] flex-col overflow-hidden rounded-[var(--ps-radius-card)] border font-sans'
                : 'fixed inset-x-0 bottom-0 z-[61] mx-auto flex h-auto max-h-[min(78dvh,calc(100dvh-48px))] w-full max-w-[520px] flex-col overflow-hidden rounded-t-[20px] border border-b-0 pb-[max(0.75rem,env(safe-area-inset-bottom))] font-sans'
            }
          >
            {!isDesktop && (
              <div className="flex shrink-0 justify-center pt-2.5 pb-1" aria-hidden="true">
                <div
                  className="h-1 w-10 rounded-full"
                  style={{ backgroundColor: 'var(--ps-border-strong)' }}
                />
              </div>
            )}

            {headerContent}

            {isDesktop ? (
              <>
                <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
                  {excerptContent}
                </div>
                <div className="shrink-0">{footerContent}</div>
              </>
            ) : (
              <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
                {excerptContent}
                {footerContent}
              </div>
            )}
          </motion.div>
        </>
      )}
    </AnimatePresence>
  );
}
