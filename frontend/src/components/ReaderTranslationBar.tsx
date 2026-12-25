import { Languages, Pause, Play, RotateCw, Trash2 } from 'lucide-react';
import { cn } from '../lib/utils';
import { TARGET_LANG_OPTIONS, type TargetLang } from '../api/translations';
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

  return (
    <div
      data-testid="reader-translation-bar"
      className={cn(
        'mb-5 flex flex-col gap-2 rounded-2xl border px-3 py-2 font-sans text-xs transition-colors',
        isDarkMode
          ? 'border-white/10 bg-white/[0.04] text-gray-200'
          : 'border-[#D6DCE8] bg-white/80 text-slate-700',
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1 font-medium opacity-80">
            <Languages className="h-3.5 w-3.5 text-[#6B46C1] dark:text-[#C4B5FD]" />
            <span>翻译视图</span>
          </span>
          <div
            role="group"
            aria-label="原文译文视图切换"
            className={cn(
              'inline-flex items-center rounded-full border p-0.5',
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
                  onClick={() => onViewModeChange(item.value)}
                  className={cn(
                    'rounded-full px-2.5 py-0.5 text-[11px] font-medium transition-colors',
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
          {isActive && (
            <select
              aria-label="目标语言"
              value={targetLang}
              onChange={(e) => onTargetLangChange(e.target.value as TargetLang)}
              className={cn(
                'rounded-lg border px-2 py-1 text-[11px] font-medium outline-none',
                isDarkMode
                  ? 'border-white/15 bg-[#1B1D22] text-gray-200'
                  : 'border-[#C7D2E2] bg-white text-slate-700',
              )}
            >
              {TARGET_LANG_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          )}
        </div>

        {isActive && (
          <div className="flex flex-wrap items-center gap-2 text-[11px]">
            <span className="tabular-nums opacity-75">
              {status === 'loading_cache'
                ? '读取缓存…'
                : status === 'translating'
                  ? `翻译中 ${translatedCount}/${totalTranslatable}`
                  : status === 'completed'
                    ? `已译 ${translatedCount}/${totalTranslatable}`
                    : status === 'paused'
                      ? `已暂停 ${translatedCount}/${totalTranslatable}`
                      : `已译 ${translatedCount}/${totalTranslatable}`}
            </span>
            {translatedCount < totalTranslatable && (status === 'translating' || status === 'paused') && (
              <button
                type="button"
                onClick={onTogglePause}
                className={cn(
                  'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-medium transition-colors',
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
                className="inline-flex items-center gap-1 rounded-full border border-amber-500/40 px-2 py-0.5 font-medium text-amber-700 hover:bg-amber-500/10 dark:text-amber-300"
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
                  'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 opacity-70 hover:opacity-100',
                  isDarkMode ? 'border-white/12' : 'border-black/10',
                )}
              >
                <Trash2 className="h-3 w-3" />
                清缓存
              </button>
            )}
          </div>
        )}
      </div>

      {isActive && error && (
        <p role="alert" className="text-[11px] text-amber-700 dark:text-amber-300">
          {error}
        </p>
      )}
      {isActive && (
        <p className="text-[10px] opacity-60">
          仅作展示与译文字面检索，向量库仍只保留单份权威原文；纯公式与代码块自动跳过。
        </p>
      )}
    </div>
  );
}
