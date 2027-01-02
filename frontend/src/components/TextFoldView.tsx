import React, { useMemo } from 'react';
import { Compass, Loader2, Sparkles } from 'lucide-react';
import { cn } from '../lib/utils';
import { MathRichText } from './MathRichText';
import type { StudyGuideItem } from '../api/studyGuides';
import {
  buildLocalFallbackStudyMap,
  resolveStudyDifficultyCard,
  stripDanglingTruncatedMath,
  TEXTFOLD_LEVEL_META,
  type FoldReaderBlock,
  type TextFoldLevel,
} from '../lib/textFold';

const AI_TEXT_SAFE_COMPONENTS = {
  img: () => null,
};

export function TextFoldToggle({
  level,
  onChange,
}: {
  level: TextFoldLevel;
  onChange: (next: TextFoldLevel) => void;
  isDarkMode?: boolean;
}) {
  const btn = (active: boolean) =>
    cn(
      'rounded-[6px] px-2 py-1 text-[11px] font-medium transition-colors whitespace-nowrap min-h-[30px]',
      active
        ? 'bg-[var(--ps-accent-soft)] text-[var(--ps-accent)]'
        : 'text-[var(--ps-ink-muted)] hover:text-[var(--ps-ink)] hover:bg-[var(--ps-surface-tint)]',
    );

  return (
    <div
      role="group"
      aria-label="语义折叠层级"
      className="inline-flex max-w-full items-center gap-0.5 overflow-x-auto rounded-lg border p-0.5 text-[11px]"
      style={{
        borderColor: 'var(--ps-border)',
        backgroundColor: 'var(--ps-bg-subtle)',
      }}
    >
      {TEXTFOLD_LEVEL_META.map((item) => (
        <button
          key={item.id}
          type="button"
          aria-pressed={level === item.id}
          onClick={() => onChange(item.id)}
          className={btn(level === item.id)}
        >
          {item.label}
        </button>
      ))}
    </div>
  );
}

type TextFoldViewProps = {
  title: string;
  blocks: FoldReaderBlock[];
  documentPurpose?: 'study' | 'record' | null;
  guide: StudyGuideItem | null;
  generatingMap: boolean;
  generatingFolds: boolean;
  aiFoldCount: number;
  foldableCount: number;
  foldsStale: boolean;
  error: string | null;
  allowRemoteFetch?: boolean;
  onGenerateMap: (useAi: boolean) => void;
  onGenerateFolds: (forceRegenerate: boolean) => void;
  onJumpToAnchor: (anchorId: string | null | undefined) => void;
  onSwitchLevel: (level: TextFoldLevel) => void;
};

export const TextFoldView: React.FC<TextFoldViewProps> = ({
  title,
  blocks,
  documentPurpose,
  guide,
  generatingMap,
  generatingFolds,
  aiFoldCount,
  foldableCount,
  foldsStale,
  error,
  allowRemoteFetch = true,
  onGenerateMap,
  onGenerateFolds,
  onJumpToAnchor,
  onSwitchLevel,
}) => {
  const localMap = useMemo(() => buildLocalFallbackStudyMap(title, blocks), [title, blocks]);
  const { blocksById, headingByAnchorId } = useMemo(() => {
    const byId = new Map<string, FoldReaderBlock>();
    const headingById = new Map<string, string>();
    let currentHeading = '';
    for (const block of blocks) {
      byId.set(block.id, block);
      const raw = block.markdown.trim();
      if (block.kind === 'heading' || /^#{1,6}\s+/.test(raw)) {
        const firstLine = raw.split('\n', 1)[0];
        currentHeading = firstLine.replace(/^#{1,6}\s+/, '').trim();
      }
      if (currentHeading) {
        headingById.set(block.id, currentHeading);
      }
    }
    return { blocksById: byId, headingByAnchorId: headingById };
  }, [blocks]);
  const skeleton = guide?.skeleton ?? localMap.skeleton;
  const difficulties = guide?.difficulty_items ?? localMap.difficulty_items;
  const concepts = guide?.prerequisite_concepts ?? localMap.prerequisite_concepts;
  const hasAiFolds = aiFoldCount > 0 && !foldsStale;

  return (
    <section
      className="ps-card space-y-5 p-5 font-sans"
      style={{ backgroundColor: 'var(--ps-surface)', color: 'var(--ps-ink)' }}
      data-testid="textfold-l1-view"
    >
      <div
        className="flex flex-wrap items-center justify-between gap-2 border-b pb-3"
        style={{ borderColor: 'var(--ps-border)' }}
      >
        <div className="flex flex-wrap items-center gap-2">
          <Compass className="h-4 w-4" style={{ color: 'var(--ps-accent)' }} />
          <h2 className="font-display text-sm font-semibold">L1 骨架与难点地图</h2>
          {guide?.model_name ? (
            <span
              className="ps-tag"
              style={{ backgroundColor: 'var(--ps-accent-soft)', color: 'var(--ps-accent)' }}
            >
              {guide.model_name}
            </span>
          ) : (
            <span
              className="ps-tag"
              style={{ backgroundColor: 'var(--ps-surface-tint)', color: 'var(--ps-ink-secondary)' }}
            >
              本地即时骨架
            </span>
          )}
          {documentPurpose === 'record' ? (
            <span
              className="ps-tag"
              style={{ backgroundColor: 'var(--ps-surface-tint)', color: 'var(--ps-ink-muted)' }}
            >
              参考记录
            </span>
          ) : null}
        </div>
        {allowRemoteFetch ? (
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={generatingMap}
              onClick={() => onGenerateMap(false)}
              className="ps-btn-secondary h-7 px-2.5 text-xs"
            >
              {generatingMap ? <Loader2 className="mr-1 inline h-3 w-3 animate-spin" /> : null}
              规则导读
            </button>
            <button
              type="button"
              disabled={generatingMap}
              onClick={() => onGenerateMap(true)}
              className="ps-btn-primary h-7 px-2.5 text-xs inline-flex items-center gap-1"
            >
              <Compass className="h-3 w-3" />
              AI 深度导读
            </button>
          </div>
        ) : null}
      </div>

      {/* Quick bridge to per-paragraph semantic zoom (L2 / L3) */}
      <div
        className="flex flex-wrap items-center justify-between gap-2 rounded-xl border px-3.5 py-2.5 text-xs"
        style={{
          borderColor: 'var(--ps-border)',
          backgroundColor: 'var(--ps-bg-subtle)',
          color: 'var(--ps-ink-secondary)',
        }}
      >
        <div className="flex flex-wrap items-center gap-2">
          <Sparkles className="h-3.5 w-3.5 shrink-0" style={{ color: 'var(--ps-accent)' }} />
          <span>
            {hasAiFolds
              ? `段落语义缩放已就绪（AI 已覆盖 ${aiFoldCount}/${foldableCount} 段）`
              : foldsStale
                ? '原文已更新，建议重新分析段落语义缩放'
                : '可一键让 AI 为全篇每段生成中文主线并挑选承重原句'}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {hasAiFolds ? (
            <>
              <button
                type="button"
                onClick={() => onSwitchLevel('l2_takeaway')}
                className="ps-btn-secondary h-7 px-2.5 text-xs"
              >
                进入 L2 主线
              </button>
              <button
                type="button"
                onClick={() => onSwitchLevel('l3_brief')}
                className="ps-btn-secondary h-7 px-2.5 text-xs"
              >
                进入 L3 承重句
              </button>
            </>
          ) : allowRemoteFetch && foldableCount > 0 ? (
            <button
              type="button"
              disabled={generatingFolds}
              onClick={() => onGenerateFolds(foldsStale)}
              className="ps-btn-primary h-7 px-2.5 text-xs inline-flex items-center gap-1"
            >
              {generatingFolds ? <Loader2 className="h-3 w-3 animate-spin" /> : <Sparkles className="h-3 w-3" />}
              {generatingFolds ? '分析中…' : 'AI 语义缩放分析'}
            </button>
          ) : null}
        </div>
      </div>

      {error ? (
        <p className="text-xs" style={{ color: 'var(--ps-warn)' }}>
          {error}
        </p>
      ) : null}

      {concepts.length > 0 ? (
        <div className="space-y-2">
          <h3 className="text-xs font-medium" style={{ color: 'var(--ps-ink-muted)' }}>前置概念</h3>
          <div className="flex flex-wrap gap-1.5">
            {concepts.map((c) => (
              <span
                key={c.concept}
                title={c.brief}
                className="ps-tag max-w-full break-words border"
                style={{
                  borderColor: 'var(--ps-border)',
                  backgroundColor: 'var(--ps-accent-soft)',
                  color: 'var(--ps-accent)',
                }}
              >
                <MathRichText text={c.concept} inline compact components={AI_TEXT_SAFE_COMPONENTS} />
              </span>
            ))}
          </div>
        </div>
      ) : null}

      <div className="space-y-2">
        <h3 className="text-xs font-medium" style={{ color: 'var(--ps-ink-muted)' }}>章节骨架</h3>
        <div className="space-y-2">
          {skeleton.map((item, idx) => (
            <button
              key={`${item.anchor_id || idx}-${item.heading}`}
              type="button"
              onClick={() => onJumpToAnchor(item.anchor_id)}
              className="block w-full min-w-0 overflow-hidden rounded-xl border px-3.5 py-2.5 text-left text-xs transition-colors hover:border-[var(--ps-accent)]"
              style={{
                borderColor: 'var(--ps-border)',
                backgroundColor: 'var(--ps-bg-subtle)',
              }}
            >
              <div className="min-w-0 break-words font-semibold" style={{ color: 'var(--ps-ink)' }}>
                <MathRichText text={item.heading} inline compact components={AI_TEXT_SAFE_COMPONENTS} />
              </div>
              {item.summary ? (
                <span className="mt-1 block min-w-0 break-words" style={{ color: 'var(--ps-ink-secondary)' }}>
                  <MathRichText text={stripDanglingTruncatedMath(item.summary)} inline compact components={AI_TEXT_SAFE_COMPONENTS} />
                </span>
              ) : null}
            </button>
          ))}
        </div>
      </div>

      {difficulties.length > 0 ? (
        <div className="space-y-2">
          <h3 className="text-xs font-medium" style={{ color: 'var(--ps-ink-muted)' }}>难点与公式提示</h3>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {difficulties.map((item, idx) => {
              const resolved = resolveStudyDifficultyCard(item, blocksById, headingByAnchorId);
              return (
                <div
                  key={`${item.anchor_id || idx}-${idx}`}
                  data-testid="l1-difficulty-card"
                  className="flex w-full min-w-0 flex-col overflow-hidden rounded-xl border px-3 py-2.5 text-left text-xs transition-colors"
                  style={{
                    borderColor:
                      item.level === 'formula'
                        ? 'color-mix(in srgb, var(--ps-warn) 28%, transparent)'
                        : 'color-mix(in srgb, var(--ps-danger) 28%, transparent)',
                    backgroundColor:
                      item.level === 'formula' ? 'var(--ps-warn-soft)' : 'var(--ps-danger-soft)',
                  }}
                >
                  <button
                    type="button"
                    onClick={() => onJumpToAnchor(item.anchor_id)}
                    className="block w-full min-w-0 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ps-accent)] rounded"
                  >
                    <div className="flex min-w-0 items-start justify-between gap-2">
                      <span className="min-w-0 flex-1 break-words font-semibold" style={{ color: 'var(--ps-ink)' }}>
                        <MathRichText text={resolved.title} inline compact components={AI_TEXT_SAFE_COMPONENTS} />
                      </span>
                      <span
                        className="ps-tag shrink-0"
                        style={{ backgroundColor: 'var(--ps-surface)', color: 'var(--ps-ink-secondary)' }}
                      >
                        {item.level === 'formula' ? '公式' : item.level === 'core' ? '核心' : '难点'}
                      </span>
                    </div>
                  </button>
                  {resolved.formulaMarkdown ? (
                    <div
                      data-testid="l1-formula-preview"
                      tabIndex={0}
                      role="region"
                      aria-label="公式预览"
                      className="mt-1.5 min-w-0 max-w-full max-h-36 overflow-y-auto py-0.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ps-accent)] rounded [&_.katex-display]:my-0 [&_.katex-display]:text-left [&_.katex]:text-[0.88em]"
                    >
                      <MathRichText text={resolved.formulaMarkdown} compact components={AI_TEXT_SAFE_COMPONENTS} />
                    </div>
                  ) : null}
                  {resolved.reason ? (
                    <button
                      type="button"
                      onClick={() => onJumpToAnchor(item.anchor_id)}
                      className="mt-1 block w-full line-clamp-2 min-w-0 break-words text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ps-accent)] rounded"
                      style={{ color: 'var(--ps-ink-secondary)' }}
                    >
                      <MathRichText text={resolved.reason} inline compact components={AI_TEXT_SAFE_COMPONENTS} />
                    </button>
                  ) : null}
                </div>
              );
            })}
          </div>
        </div>
      ) : null}
    </section>
  );
};
