import { useEffect, useId, useRef, useState } from 'react';
import { ChevronDown, Languages, Pause, Play, RotateCw, Trash2 } from 'lucide-react';
import { cn } from '../lib/utils';
import { TARGET_LANG_LABELS, TARGET_LANG_OPTIONS, type TargetLang } from '../api/translations';
import type { TranslationViewMode } from '../lib/progressiveTranslation';

export type ReaderTranslationStatus =
  | 'idle'
  | 'loading_cache'
  | 'translating'
  | 'paused'
  | 'completed'
  | 'error';

type ReaderTranslationBarProps = {
  viewMode: TranslationViewMode;
  targetLang: TargetLang;
  status: ReaderTranslationStatus;
  translatedCount: number;
  totalTranslatable: number;
  error: string | null;
  isDarkMode: boolean;
  onViewModeChange: (mode: TranslationViewMode) => void;
  onTargetLangChange: (lang: TargetLang) => void;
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
  onViewModeChange,
  onTargetLangChange,
  onTogglePause,
  onRetry,
  onClearTranslations,
}: ReaderTranslationBarProps) {
  const isActive = viewMode !== 'original';

  const hasError = isActive && status === 'error';
  const [showDetails, setShowDetails] = useState(hasError);
  const panelId = useId();
  const anchorName = `--tx-anchor-${panelId.replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const barRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const progress = `${translatedCount}/${totalTranslatable}`;
  const statusLabel = {
    idle: '已译', loading_cache: '读取缓存…', translating: '翻译中',
    paused: '已暂停', completed: '已译', error: '翻译出错',
  }[status];

  useEffect(() => {
    if (!isActive || hasError) setShowDetails(hasError);
  }, [isActive, hasError]);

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
      className={cn(
        'relative mb-5 flex items-center justify-between gap-2 rounded-2xl border px-2 py-1 font-sans text-xs transition-colors',
        isDarkMode
          ? 'border-white/10 bg-white/[0.04] text-gray-200'
          : 'border-[#D6DCE8] bg-white/80 text-slate-700',
      )}
    >
      <div
        role="group"
        aria-label="原文译文视图切换"
        className={cn(
          'inline-flex shrink-0 items-center rounded-full border p-0.5',
          isDarkMode ? 'border-white/10 bg-black/20' : 'border-black/8 bg-black/[0.04]',
        )}
      >
        {VIEW_MODES.map((item) => {
          const active = viewMode === item.value;
          return (
            <button
              key={item.value}
              type="button"
              aria-pressed={active}
              onClick={() => {
                setShowDetails(false);
                onViewModeChange(item.value);
              }}
              className={cn(
                'min-h-9 rounded-full px-3 font-medium transition-colors',
                active
                  ? isDarkMode
                    ? 'bg-[#332840] text-[#D6BCFA] shadow-sm'
                    : 'bg-white text-[#6B46C1] shadow-sm'
                  : isDarkMode
                    ? 'text-gray-400 hover:text-gray-200'
                    : 'text-gray-500 hover:text-gray-800',
              )}
            >
              {item.label}
            </button>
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
          className="flex h-11 min-w-0 items-center gap-1 rounded-xl px-2 hover:bg-black/5 dark:hover:bg-white/10"
        >
          <span className="truncate tabular-nums">
            {error || hasError ? '翻译提示' : TARGET_LANG_LABELS[targetLang]} · {progress}
          </span>
          <ChevronDown className={cn('h-4 w-4 shrink-0', showDetails && 'rotate-180')} />
        </button>
      ) : (
        <span className="flex h-11 min-w-0 items-center gap-1 px-2 opacity-80">
          <Languages className="h-4 w-4 text-[#6B46C1] dark:text-[#C4B5FD]" />
          <span className="truncate">翻译视图</span>
        </span>
      )}

      {isActive && showDetails && (
        <div
          id={panelId}
          style={{ positionAnchor: anchorName }}
          className={cn(
            'reader-translation-details absolute top-full right-0 z-20 mt-1 w-full max-w-sm max-h-[min(60dvh,24rem)] overflow-y-auto overscroll-contain space-y-2 rounded-2xl border p-3 shadow-lg',
            isDarkMode ? 'border-white/15 bg-[#1B1D22]' : 'border-[#D6DCE8] bg-white',
          )}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <select
              aria-label="目标语言"
              value={targetLang}
              onChange={(e) => onTargetLangChange(e.target.value as TargetLang)}
              className={cn(
                'min-h-9 rounded-lg border px-2 text-base font-medium sm:text-sm',
                isDarkMode ? 'border-white/15 bg-[#1B1D22]' : 'border-[#C7D2E2] bg-white',
              )}
            >
              {TARGET_LANG_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>{opt.label}</option>
              ))}
            </select>
            <span className="tabular-nums opacity-75">{statusLabel} {progress}</span>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-[11px] empty:hidden">
            {translatedCount < totalTranslatable && (status === 'translating' || status === 'paused') && (
              <button
                type="button"
                onClick={onTogglePause}
                className={cn(
                  'inline-flex min-h-9 items-center gap-1 rounded-full border px-2 py-0.5 font-medium transition-colors',
                  isDarkMode
                    ? 'border-white/15 hover:bg-white/10'
                    : 'border-black/10 hover:bg-black/5',
                )}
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
                className="inline-flex min-h-9 items-center gap-1 rounded-full border border-amber-500/40 px-2 py-0.5 font-medium text-amber-700 hover:bg-amber-500/10 dark:text-amber-300"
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
                className={cn(
                  'inline-flex min-h-9 items-center gap-1 rounded-full border px-2 py-0.5 opacity-70 hover:opacity-100',
                  isDarkMode ? 'border-white/12' : 'border-black/10',
                )}
              >
                <Trash2 className="h-3 w-3" />
                清缓存
              </button>
            )}
          </div>
          {error && (
            <p role="alert" className="break-words text-amber-700 dark:text-amber-300">{error}</p>
          )}
          <p className="text-[11px] leading-relaxed opacity-75">
            仅作展示与译文字面检索，向量库仍只保留单份权威原文；纯公式与代码块自动跳过。
          </p>
        </div>
      )}
    </div>
  );
}
