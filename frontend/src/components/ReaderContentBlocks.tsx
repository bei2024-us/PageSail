import { memo, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { BookmarkPlus, Highlighter, PenLine, X } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import type { TranslationViewMode } from '../lib/progressiveTranslation';
import type { ReaderBlock } from '../lib/readerBlocks';
import { resolveReaderImageAspectRatio, resolveReaderImageSource } from '../lib/readerImageSource';
import type { ReaderRagVisibilityStatus } from '../lib/readerRagVisibility';
import { sanitizeExternalHref } from '../lib/safeUrl';
import { cn } from '../lib/utils';
import type { ReaderAnnotation } from '../offline/readerAnnotations';
import type { ImageAssetItem } from '../types/document';
import { MathRichText, type MathRichTextProps } from './MathRichText';

type ReaderMarkdownImageProps = {
  src?: string | null;
  alt?: string | null;
  title?: string | null;
  width?: string | number | null;
  height?: string | number | null;
  imageAssets?: ImageAssetItem[] | null;
  documentSourceUrl?: string | null;
  isDarkMode: boolean;
};

export const ReaderMarkdownImage = memo(function ReaderMarkdownImage({
  src,
  alt,
  title,
  width,
  height,
  imageAssets,
  documentSourceUrl,
  isDarkMode,
}: ReaderMarkdownImageProps) {
  const [loadState, setLoadState] = useState<'loading' | 'loaded' | 'error'>('loading');
  const resolved = useMemo(
    () => resolveReaderImageSource(src, imageAssets, documentSourceUrl),
    [src, imageAssets, documentSourceUrl],
  );
  const previousSrcRef = useRef<string | null>(resolved.src);
  const imageDescription = alt || title || resolved.asset?.caption || '文档图片';
  // Keep the reserved frame stable even when the decoded image has a different ratio.
  const aspectRatio = resolveReaderImageAspectRatio(width, height, resolved.asset?.bbox);
  const aspectRatioStyle = `${Math.min(6, Math.max(0.45, aspectRatio))}`;

  useEffect(() => {
    if (previousSrcRef.current === resolved.src) {
      return;
    }
    previousSrcRef.current = resolved.src;
    setLoadState(resolved.src ? 'loading' : 'error');
  }, [resolved.src]);

  return (
    <figure className="my-3 flex w-full flex-col items-center gap-2">
      <div
        className={cn(
          'reader-markdown-image-frame',
          'relative w-full max-w-full overflow-hidden rounded-2xl border shadow-[0_10px_30px_rgba(0,0,0,0.08)]',
          isDarkMode ? 'border-white/8 bg-white/[0.04]' : 'border-black/6 bg-black/[0.02]',
        )}
        style={{ aspectRatio: aspectRatioStyle }}
      >
        {resolved.src && loadState !== 'error' ? (
          <img
            src={resolved.src}
            alt={imageDescription}
            title={title || undefined}
            loading="lazy"
            decoding="async"
            draggable={false}
            referrerPolicy="no-referrer"
            onLoad={() => setLoadState('loaded')}
            onError={() => setLoadState((current) => (current === 'error' ? current : 'error'))}
            className={cn(
              'reader-markdown-image absolute inset-0 h-full w-full object-contain',
              loadState === 'loaded' ? 'opacity-100' : 'opacity-0',
            )}
          />
        ) : null}
        {loadState !== 'loaded' ? (
          <div
            className={cn(
              'absolute inset-0 flex items-center justify-center px-4 text-center font-sans text-xs leading-5',
              isDarkMode ? 'text-gray-400' : 'text-gray-500',
            )}
          >
            {resolved.src && loadState !== 'error' ? '图片加载中' : '图片暂不可用'}
          </div>
        ) : null}
      </div>
    </figure>
  );
}, (previous, next) =>
  previous.src === next.src &&
  previous.alt === next.alt &&
  previous.title === next.title &&
  previous.width === next.width &&
  previous.height === next.height &&
  previous.imageAssets === next.imageAssets &&
  previous.documentSourceUrl === next.documentSourceUrl &&
  previous.isDarkMode === next.isDarkMode
);

type ReaderBlockViewProps = {
  block: ReaderBlock;
  isDarkMode: boolean;
  isDeferred: boolean;
  isWormholeHit: boolean;
  shouldShowRagVisibility: boolean;
  ragRenderKey: string;
  ragVisibilityStatus: ReaderRagVisibilityStatus | null;
  annotationItems: ReaderAnnotation[] | undefined;
  documentImageAssetsVersion: string;
  renderBlockBody: (block: ReaderBlock) => ReactNode;
  markdownImageComponents?: MathRichTextProps['components'];
  renderRagVisibilityStatus: (status: ReaderRagVisibilityStatus | null) => ReactNode;
  onRecallJump: (docId: string, excerpt: string) => void;
  onRemoveAnnotation: (annotationId: string) => void;
  translationViewMode?: TranslationViewMode;
  translatedText?: string | null;
  isTranslationPending?: boolean;
  isTranslationSkipped?: boolean;
};

export const ReaderBlockView = memo(function ReaderBlockView({
  block,
  isDarkMode,
  isDeferred,
  isWormholeHit,
  shouldShowRagVisibility,
  ragVisibilityStatus,
  annotationItems,
  renderBlockBody,
  markdownImageComponents,
  renderRagVisibilityStatus,
  onRemoveAnnotation,
  onRecallJump,
  translationViewMode = 'original',
  translatedText = null,
  isTranslationPending = false,
  isTranslationSkipped = false,
}: ReaderBlockViewProps) {
  return (
    <motion.div
      data-rag-paragraph={block.id}
      data-active={shouldShowRagVisibility || undefined}
      data-rag-legacy-paragraph={block.legacyId}
      initial={false}
      animate={
        isWormholeHit
          ? {
              backgroundColor: isDarkMode
                ? ['rgba(107, 70, 193, 0.08)', 'rgba(107, 70, 193, 0.18)', 'rgba(107, 70, 193, 0.08)']
                : ['rgba(107, 70, 193, 0.05)', 'rgba(107, 70, 193, 0.12)', 'rgba(107, 70, 193, 0.05)'],
              boxShadow: isDarkMode
                ? [
                    '0 0 0 rgba(107,70,193,0)',
                    '0 12px 40px rgba(107,70,193,0.14)',
                    '0 0 0 rgba(107,70,193,0)',
                  ]
                : [
                    '0 0 0 rgba(107,70,193,0)',
                    '0 12px 30px rgba(107,70,193,0.10)',
                    '0 0 0 rgba(107,70,193,0)',
                  ],
            }
          : {
              backgroundColor: 'rgba(0,0,0,0)',
              boxShadow: '0 0 0 rgba(0,0,0,0)',
            }
      }
      transition={
        isWormholeHit
          ? { duration: 3, ease: 'easeInOut', times: [0, 0.5, 1] }
          : { duration: 0.2 }
      }
      className={cn(
        "wormhole-target-shell relative -mx-4 rounded-[28px] px-4 py-3",
        isDeferred && 'reader-block-deferred',
        isWormholeHit && "wormhole-jump-hit",
        isWormholeHit && (isDarkMode ? "wormhole-jump-hit-dark" : "wormhole-jump-hit-light"),
      )}
    >
      {isWormholeHit && (
        <span
          aria-hidden="true"
          className={cn(
            "wormhole-jump-rail absolute left-0 top-3 bottom-3 w-[2px] rounded-full",
            isDarkMode ? "wormhole-jump-rail-dark" : "wormhole-jump-rail-light",
          )}
        />
      )}
      {translationViewMode === 'translated' && !isTranslationSkipped && translatedText ? (
        <motion.div
          data-testid="reader-translated-block"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ duration: 0.18, ease: 'easeOut' }}
          className={cn(
            'font-sans text-[0.98em] leading-relaxed',
            isDarkMode ? 'text-[#E2E4EC]' : 'text-[#242934]',
          )}
        >
          <MathRichText text={translatedText} components={markdownImageComponents} />
        </motion.div>
      ) : (
        renderBlockBody(block)
      )}
      {translationViewMode === 'bilingual' && !isTranslationSkipped && translatedText ? (
        <motion.div
          data-testid="reader-bilingual-translation"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ duration: 0.18, ease: 'easeOut' }}
          className="mt-2 rounded-lg border-l-2 px-3 py-2 font-sans text-[0.93em] leading-relaxed"
          style={{
            borderLeftColor: 'var(--ps-accent)',
            backgroundColor: 'var(--ps-bg-subtle)',
            color: 'var(--ps-ink-secondary)',
          }}
        >
          <MathRichText text={translatedText} components={markdownImageComponents} />
        </motion.div>
      ) : null}
      {translationViewMode !== 'original' && !isTranslationSkipped && !translatedText && isTranslationPending ? (
        <span className={cn('mt-1 inline-block rounded-full px-2 py-0.5 font-sans text-[10px] opacity-65', isDarkMode ? 'bg-white/10' : 'bg-black/5')}>
          正在翻译此段…
        </span>
      ) : null}
      {annotationItems?.map((annotation) => (
        <div
          key={annotation.id}
          className={cn(
            'mt-2 flex items-start gap-2 rounded-2xl border px-3 py-2 text-[12px] leading-5 font-sans',
            annotation.kind === 'highlight'
              ? isDarkMode
                ? 'border-amber-300/25 bg-amber-500/[0.07] text-amber-100'
                : 'border-amber-200 bg-amber-50/80 text-amber-900'
              : annotation.kind === 'note'
                ? 'border-[var(--ps-border-strong)] bg-[var(--ps-accent-soft)] text-[var(--ps-ink)]'
                : isDarkMode
                  ? 'border-sky-300/25 bg-sky-500/[0.08] text-sky-100'
                  : 'border-sky-200 bg-sky-50/80 text-sky-900',
          )}
        >
          <span className="mt-0.5 shrink-0">
            {annotation.kind === 'highlight' ? (
              <Highlighter className="h-3.5 w-3.5" />
            ) : annotation.kind === 'note' ? (
              <PenLine className="h-3.5 w-3.5" />
            ) : (
              <BookmarkPlus className="h-3.5 w-3.5" />
            )}
          </span>
          <div className="min-w-0 flex-1 break-words">
            {annotation.kind === 'recall' ? (
              <details>
                <summary className="cursor-pointer font-medium">先回忆一下 · <MathRichText text={annotation.question} inline compact /></summary>
                {annotation.originalIdea && <div className="break-words"><MathRichText text={annotation.originalIdea} inline compact /></div>}
                <span className="block opacity-75">「{annotation.selectedText}」{annotation.via && ' · ' + annotation.via}</span>
                <div className="my-2 border-l-2 border-current/30 pl-3"><MathRichText text={annotation.note} compact /></div>
                <button type="button" className="text-left font-semibold underline underline-offset-4"
                  onClick={() => annotation.sourceDocId && onRecallJump(annotation.sourceDocId, annotation.note)}>
                  回到原文 · {annotation.sourceTitle || '来源文档'} ↗
                </button>
              </details>
            ) : annotation.kind === 'qa_excerpt' ? (
              <>
                <span className="font-medium">Q：<MathRichText text={annotation.question} inline compact /></span>
                <br />
                <MathRichText text={annotation.note} inline compact />
              </>
            ) : (
              <>
                {annotation.selectedText && (
                  <span className={cn('opacity-80', annotation.kind === 'note' && 'block')}>
                    「{annotation.selectedText}」
                  </span>
                )}
                {annotation.note && <span className="font-medium"><MathRichText text={annotation.note} inline compact /></span>}
              </>
            )}
          </div>
          <button
            type="button"
            aria-label="删除批注"
            onClick={() => onRemoveAnnotation(annotation.id)}
            className={cn(
              'mt-0.5 shrink-0 rounded-full p-0.5 transition-colors',
              isDarkMode ? 'hover:bg-white/10' : 'hover:bg-black/10',
            )}
          >
            <X className="h-3 w-3" />
          </button>
        </div>
      ))}
      <AnimatePresence>
        {shouldShowRagVisibility ? renderRagVisibilityStatus(ragVisibilityStatus) : null}
      </AnimatePresence>
    </motion.div>
  );
}, (previous, next) =>
  previous.block === next.block &&
  previous.isDarkMode === next.isDarkMode &&
  previous.isDeferred === next.isDeferred &&
  previous.isWormholeHit === next.isWormholeHit &&
  previous.shouldShowRagVisibility === next.shouldShowRagVisibility &&
  previous.ragRenderKey === next.ragRenderKey &&
  previous.ragVisibilityStatus === next.ragVisibilityStatus &&
  previous.annotationItems === next.annotationItems &&
  previous.documentImageAssetsVersion === next.documentImageAssetsVersion &&
  previous.markdownImageComponents === next.markdownImageComponents &&
  previous.onRemoveAnnotation === next.onRemoveAnnotation &&
  previous.translationViewMode === next.translationViewMode &&
  previous.translatedText === next.translatedText &&
  previous.isTranslationPending === next.isTranslationPending &&
  previous.isTranslationSkipped === next.isTranslationSkipped
);

const findEarliestInlineMatch = (text: string) => {
  const patterns = [
    { type: 'link', regex: /\[([^\]]+)\]\(([^)]+)\)/ },
    { type: 'bold', regex: /\*\*([^*]+)\*\*|__([^_]+)__/ },
    { type: 'italic', regex: /\*([^*]+)\*|_([^_]+)_/ },
    { type: 'code', regex: /`([^`]+)`/ },
  ] as const;

  let earliest: {
    type: 'link' | 'bold' | 'italic' | 'code';
    index: number;
    match: RegExpExecArray;
  } | null = null;

  for (const pattern of patterns) {
    const match = pattern.regex.exec(text);
    if (!match || match.index < 0) {
      continue;
    }
    if (!earliest || match.index < earliest.index) {
      earliest = { type: pattern.type, index: match.index, match };
    }
  }

  return earliest;
};

export const renderInlineMarkdown = (text: string, keyPrefix: string): ReactNode[] => {
  const earliest = findEarliestInlineMatch(text);
  if (!earliest) {
    return [text];
  }

  const { type, index, match } = earliest;
  const full = match[0];
  const before = text.slice(0, index);
  const after = text.slice(index + full.length);
  const nodes: ReactNode[] = [];

  if (before) {
    nodes.push(...renderInlineMarkdown(before, `${keyPrefix}-b`));
  }

  if (type === 'link') {
    const safeHref = sanitizeExternalHref(match[2]);
    nodes.push(
      safeHref ? (
        <a
          key={`${keyPrefix}-link-${index}`}
          href={safeHref}
          target="_blank"
          rel="noreferrer"
          className="underline underline-offset-4"
          style={{ color: 'var(--ps-accent)' }}
        >
          {match[1]}
        </a>
      ) : (
        <span key={`${keyPrefix}-link-${index}`}>{match[1]}</span>
      ),
    );
  } else if (type === 'bold') {
    nodes.push(
      <strong key={`${keyPrefix}-strong-${index}`} className="font-semibold text-inherit">
        {renderInlineMarkdown(match[1] || match[2] || '', `${keyPrefix}-strong-inner`)}
      </strong>,
    );
  } else if (type === 'italic') {
    nodes.push(
      <em key={`${keyPrefix}-italic-${index}`} className="italic text-inherit">
        {renderInlineMarkdown(match[1] || match[2] || '', `${keyPrefix}-italic-inner`)}
      </em>,
    );
  } else if (type === 'code') {
    nodes.push(
      <code
        key={`${keyPrefix}-code-${index}`}
        className="rounded-md bg-black/8 px-1.5 py-0.5 font-mono text-[0.92em] dark:bg-white/8"
      >
        {match[1] || ''}
      </code>,
    );
  }

  if (after) {
    nodes.push(...renderInlineMarkdown(after, `${keyPrefix}-a`));
  }

  return nodes;
};
