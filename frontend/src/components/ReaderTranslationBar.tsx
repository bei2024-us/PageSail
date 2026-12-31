import { useEffect, useId, useRef, useState } from 'react';
import { ChevronDown, Languages, Pause, Play, RotateCw, Trash2 } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { cn } from '../lib/utils';
import { TARGET_LANG_LABELS, TARGET_LANG_OPTIONS, type TargetLang } from '../api/translations';
import { pickDefaultTargetLang, type TranslationViewMode } from '../lib/progressiveTranslation';

export type ReaderTranslationStatus =
  | 'idle'
  | 'loading_cache'
  | 'translating'
  | 'paused'
  | 'completed'
  | 'error'
  | 'confirm_same_lang';

type ReaderTranslationBarProps = {
  viewMode: TranslationViewMode;
  targetLang: TargetLang;
  status: ReaderTranslationStatus;
  translatedCount: number;
  totalTranslatable: number;
  error: string | null;
  isDarkMode: boolean;
  detectedSourceLang?: TargetLang | null;
  suggestedTargetLang?: TargetLang;
  onViewModeChange: (mode: TranslationViewMode) => void;
  onTargetLangChange: (lang: TargetLang) => void;
  onConfirmSameLanguage?: () => void;
  onTogglePause: () => void;
  onRetry: () => void;
  onClearTranslations: () => void;
};

const VIEW_MODES: Array<{ value: TranslationViewMode; label: string }> = [
  { value: 'original', label: '原文' },
  { value: 'translated', label: '译文' },
  { value: 'bilingual', label: '双语' },
];

export function ReaderTranslationBar({
  viewMode,
  targetLang,
  status,
  translatedCount,
  totalTranslatable,
  error,
  isDarkMode,
  detectedSourceLang,
  suggestedTargetLang,
  onViewModeChange,
  onTargetLangChange,
  onConfirmSameLanguage,
  onTogglePause,
  onRetry,
  onClearTranslations,
}: ReaderTranslationBarProps) {
  const isActive = viewMode !== 'original';

  const hasError = isActive && status === 'error';
  const needsSameLangConfirm = isActive && status === 'confirm_same_lang';
  const shouldAutoOpen = hasError || needsSameLangConfirm;
  const [showDetails, setShowDetails] = useState(shouldAutoOpen);
  const panelId = useId();
  const anchorName = `--tx-anchor-${panelId.replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const barRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const progress = `${translatedCount}/${totalTranslatable}`;
  const resolvedSuggestedLang = suggestedTargetLang || pickDefaultTargetLang(detectedSourceLang ?? targetLang);
  const statusLabel = {
    idle: '已译', loading_cache: '读取缓存…', translating: '翻译中',
    paused: '已暂停', completed: '已译', error: '翻译出错', confirm_same_lang: '同语种待确认',
  }[status];
  const triggerSummary = error || hasError
    ? '翻译提示'
    : needsSameLangConfirm
      ? '同语种提示'
      : status === 'completed' && totalTranslatable === 0
        ? `${TARGET_LANG_LABELS[targetLang]} · 无需翻译`
        : `${TARGET_LANG_LABELS[targetLang]} · ${progress}`;

  useEffect(() => {
    if (!isActive || shouldAutoOpen) setShowDetails(shouldAutoOpen);
  }, [isActive, shouldAutoOpen]);

  useEffect(() => {
    if (!showDetails) return;
    const dismissOutside = (event: Event) => {
      if (!barRef.current?.contains(event.target as Node)) setShowDetails(false);
    };
    const dismissOnEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      setShowDetails(false);
      if (barRef.current?.contains(document.activeElement)) triggerRef.current?.focus();
    };
    document.addEventListener('pointerdown', dismissOutside);
    document.addEventListener('focusin', dismissOutside);
    document.addEventListener('keydown', dismissOnEscape);
    return () => {
      document.removeEventListener('pointerdown', dismissOutside);
      document.removeEventListener('focusin', dismissOutside);
      document.removeEventListener('keydown', dismissOnEscape);
    };
  }, [showDetails]);

  return (
    <div
      ref={barRef}
      data-testid="reader-translation-bar"
      className="relative mb-5 flex items-center justify-between gap-2 rounded-xl border px-2 py-1 font-sans text-xs transition-colors"
      style={{
        borderColor: 'var(--ps-border)',
        backgroundColor: 'var(--ps-surface)',
        color: 'var(--ps-ink-secondary)',
      }}
    >
      <div
        role="group"
        aria-label="原文译文视图切换"
        className="inline-flex shrink-0 items-center gap-0.5 rounded-lg border p-0.5"
        style={{
          borderColor: 'var(--ps-border)',
          backgroundColor: 'var(--ps-bg-subtle)',
        }}
      >
        {VIEW_MODES.map((item) => {
          const active = viewMode === item.value;
          return (
            <span key={item.value} className="relative inline-flex">
              {active && (
                <motion.span
                  layoutId="reader-tx-mode-pill"
                  aria-hidden="true"
                  transition={{ type: 'spring', stiffness: 460, damping: 36 }}
                  className="pointer-events-none absolute inset-0 rounded-[6px]"
                  style={{ backgroundColor: 'var(--ps-accent-soft)' }}
                />
              )}
              <button
                type="button"
                aria-pressed={active}
                onClick={() => {
                  setShowDetails(false);
                  onViewModeChange(item.value);
                }}
                className={cn(
                  'relative z-10 min-h-8 rounded-[6px] px-3 font-medium transition-colors',
                  active
                    ? 'text-[var(--ps-accent)]'
                    : 'text-[var(--ps-ink-muted)] hover:text-[var(--ps-ink)] hover:bg-[var(--ps-surface-tint)]',
                )}
              >
                {item.label}
              </button>
            </span>
          );
        })}
      </div>
      {isActive ? (
        <button
          ref={triggerRef}
          style={{ anchorName }}
          type="button"
          aria-label={`语言与进度：${TARGET_LANG_LABELS[targetLang]}，${statusLabel} ${progress}`}
          aria-expanded={showDetails}
          aria-controls={showDetails ? panelId : undefined}
          onClick={() => setShowDetails(open => !open)}
          className="ps-btn-ghost flex h-10 min-w-0 items-center gap-1 px-2"
        >
          <span className="truncate tabular-nums">
            {triggerSummary}
          </span>
          <ChevronDown className={cn('h-4 w-4 shrink-0', showDetails && 'rotate-180')} />
        </button>
      ) : (
        <span className="flex h-10 min-w-0 items-center gap-1.5 px-2" style={{ color: 'var(--ps-ink-muted)' }}>
          <Languages className="h-4 w-4" style={{ color: 'var(--ps-accent)' }} />
          <span className="truncate">翻译视图</span>
        </span>
      )}

      <AnimatePresence>
        {isActive && showDetails && (
          <motion.div
            id={panelId}
            initial={{ opacity: 0, y: -4, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -4, scale: 0.98 }}
            transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
            style={{
              positionAnchor: anchorName,
              borderColor: 'var(--ps-border-strong)',
              backgroundColor: 'var(--ps-surface-raised)',
              color: 'var(--ps-ink)',
            }}
            className="reader-translation-details absolute top-full right-0 z-20 mt-1 w-full max-w-sm max-h-[min(60dvh,24rem)] overflow-y-auto overscroll-contain space-y-2 rounded-xl border p-3 shadow-lg"
          >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <select
              aria-label="目标语言"
              value={targetLang}
              onChange={(e) => onTargetLangChange(e.target.value as TargetLang)}
              className="ps-select min-h-8 px-2 text-base font-medium sm:text-sm"
            >
              {TARGET_LANG_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>{opt.label}</option>
              ))}
            </select>
            <span className="tabular-nums opacity-75">{statusLabel} {progress}</span>
          </div>
          {needsSameLangConfirm && (
            <div
              role="status"
              className="space-y-2 rounded-lg border px-2.5 py-2 text-xs leading-relaxed"
              style={{
                borderColor: 'color-mix(in srgb, var(--ps-warn) 40%, transparent)',
                backgroundColor: 'var(--ps-warn-soft)',
                color: 'var(--ps-warm-ink)',
              }}
            >
              <p>
                检测到本文主体已是{TARGET_LANG_LABELS[detectedSourceLang || targetLang]}
                ，与目标语言相同，已暂停自动翻译以避免重复消耗额度。
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => onTargetLangChange(resolvedSuggestedLang)}
                  className="ps-btn-primary min-h-8 px-2.5 py-1 text-[11px] font-medium"
                >
                  改译为 {TARGET_LANG_LABELS[resolvedSuggestedLang]}
                </button>
                <button
                  type="button"
                  onClick={() => onConfirmSameLanguage?.()}
                  className="ps-btn-secondary min-h-8 px-2.5 py-1 text-[11px] font-medium"
                >
                  仍要翻译（仅译其他语种段落）
                </button>
              </div>
            </div>
          )}
          <div className="flex flex-wrap items-center gap-2 text-[11px] empty:hidden">
            {translatedCount < totalTranslatable && (status === 'translating' || status === 'paused') && (
              <button
                type="button"
                onClick={onTogglePause}
                className="ps-btn-secondary min-h-8 px-2.5 py-0.5 font-medium"
              >
                {status === 'translating' ? (
                  <>
                    <Pause className="h-3 w-3" />
                    暂停
                  </>
                ) : (
                  <>
                    <Play className="h-3 w-3" />
                    继续
                  </>
                )}
              </button>
            )}
            {status === 'error' && (
              <button
                type="button"
                onClick={onRetry}
                className="ps-btn-secondary min-h-8 px-2.5 py-0.5 font-medium"
                style={{ color: 'var(--ps-warn)', borderColor: 'color-mix(in srgb, var(--ps-warn) 40%, transparent)' }}
              >
                <RotateCw className="h-3 w-3" />
                重试
              </button>
            )}
            {translatedCount > 0 && (
              <button
                type="button"
                aria-label="清除当前语言译文"
                onClick={onClearTranslations}
                className="ps-btn-ghost min-h-8 px-2 py-0.5"
              >
                <Trash2 className="h-3 w-3" />
                清缓存
              </button>
            )}
          </div>
          {error && (
            <p role="alert" className="break-words text-xs" style={{ color: 'var(--ps-warn)' }}>{error}</p>
          )}
          <p className="text-[11px] leading-relaxed" style={{ color: 'var(--ps-ink-muted)' }}>
            仅作展示与译文字面检索，向量库仍只保留单份权威原文；纯公式与代码块自动跳过。
          </p>
        </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
