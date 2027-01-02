import React from 'react';
import { Loader2, RotateCcw, Sparkles } from 'lucide-react';
import type { TextFoldLevel } from '../../lib/textFold';

type TextFoldStreamBannerProps = {
  level: Exclude<TextFoldLevel, 'l1_map'>;
  aiCount: number;
  foldableCount: number;
  isStale: boolean;
  modelName: string | null;
  allowRemoteFetch: boolean;
  generatingFolds: boolean;
  overrideCount: number;
  error: string | null;
  onGenerateFolds: (forceRegenerate: boolean) => void;
  onResetOverrides: () => void;
};

const LEVEL_META: Record<
  Exclude<TextFoldLevel, 'l1_map'>,
  { label: string; hint: string }
> = {
  l2_takeaway: {
    label: 'L2 主线',
    hint: '点击段落就地展开承重句或原文',
  },
  l3_brief: {
    label: 'L3 承重句',
    hint: '逐字原文摘取，点击展开全文',
  },
  l4_full: {
    label: 'L4 原文',
    hint: '已有段落处于单段折叠状态',
  },
};

export const TextFoldStreamBanner: React.FC<TextFoldStreamBannerProps> = ({
  level,
  aiCount,
  foldableCount,
  isStale,
  modelName,
  allowRemoteFetch,
  generatingFolds,
  overrideCount,
  error,
  onGenerateFolds,
  onResetOverrides,
}) => {
  if (level === 'l4_full' && overrideCount === 0) {
    return null;
  }

  const meta = LEVEL_META[level];
  const hasAiCache = aiCount > 0 && !isStale;
  const needsPartialOrRefresh = isStale || (foldableCount > 0 && aiCount > 0 && aiCount < foldableCount);

  return (
    <div
      data-testid="textfold-stream-banner"
      className="font-sans rounded-xl border px-3.5 py-2.5 text-[12px] flex flex-col gap-2"
      style={{
        borderColor: 'var(--ps-border)',
        backgroundColor: 'var(--ps-bg-subtle)',
        color: 'var(--ps-ink-secondary)',
      }}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2 min-w-0">
          <span className="font-semibold" style={{ color: 'var(--ps-ink)' }}>
            {meta.label}
          </span>
          {!allowRemoteFetch ? (
            <span
              className="ps-tag"
              style={{ backgroundColor: 'var(--ps-surface-tint)', color: 'var(--ps-ink-muted)' }}
            >
              离线本地规则
            </span>
          ) : isStale ? (
            <span
              className="ps-tag"
              style={{ backgroundColor: 'var(--ps-warn-soft)', color: 'var(--ps-warn)' }}
            >
              原文已更新，建议重新分析
            </span>
          ) : hasAiCache ? (
            <span
              className="ps-tag"
              style={{ backgroundColor: 'var(--ps-accent-soft)', color: 'var(--ps-accent)' }}
            >
              AI 已缓存{modelName ? ` · ${modelName}` : ''} · {aiCount}/{foldableCount} 段
            </span>
          ) : (
            <span
              className="ps-tag"
              style={{ backgroundColor: 'var(--ps-surface-tint)', color: 'var(--ps-ink-muted)' }}
            >
              规则预览（未调用 AI）
            </span>
          )}
          <span className="hidden sm:inline text-[11.5px]" style={{ color: 'var(--ps-ink-muted)' }}>
            {meta.hint}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 shrink-0">
          {overrideCount > 0 ? (
            <button
              type="button"
              onClick={onResetOverrides}
              className="ps-btn-secondary h-7 px-2.5 text-[11.5px] inline-flex items-center gap-1"
            >
              <RotateCcw className="h-3 w-3" />
              恢复统一 ({overrideCount})
            </button>
          ) : null}
          {allowRemoteFetch && level !== 'l4_full' && foldableCount > 0 ? (
            <button
              type="button"
              disabled={generatingFolds}
              onClick={() => onGenerateFolds(hasAiCache || needsPartialOrRefresh)}
              className={
                hasAiCache
                  ? 'ps-btn-secondary h-7 px-2.5 text-[11.5px] inline-flex items-center gap-1'
                  : 'ps-btn-primary h-7 px-2.5 text-[11.5px] inline-flex items-center gap-1'
              }
            >
              {generatingFolds ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : (
                <Sparkles className="h-3 w-3" />
              )}
              {generatingFolds
                ? '正在全篇分析…'
                : isStale || needsPartialOrRefresh
                  ? '重新分析'
                  : hasAiCache
                    ? '重新分析'
                    : 'AI 语义分析'}
            </button>
          ) : null}
        </div>
      </div>

      {error ? (
        <p className="text-[11.5px]" style={{ color: 'var(--ps-warn)' }}>
          {error}
        </p>
      ) : null}
    </div>
  );
};
