import React, { useEffect, useMemo, useRef, useState } from 'react';
import { BookOpen, Compass, Layers, Loader2 } from 'lucide-react';
import { cn } from '../lib/utils';
import { MathRichText } from './MathRichText';
import {
  fetchStudyGuide,
  generateStudyGuide,
  type StudyGuideItem,
} from '../api/studyGuides';
import {
  buildL2BriefBlocks,
  buildLocalFallbackStudyMap,
  type FoldReaderBlock,
  type TextFoldLevel,
} from '../lib/textFold';

export function TextFoldToggle({
  level,
  onChange,
  isDarkMode,
}: {
  level: TextFoldLevel;
  onChange: (next: TextFoldLevel) => void;
  isDarkMode: boolean;
}) {
  const btn = (active: boolean) =>
    cn(
      'rounded-[6px] px-2.5 py-1 text-[11px] font-medium transition-colors whitespace-nowrap',
      active
        ? 'bg-[var(--ps-accent-soft)] text-[var(--ps-accent)]'
        : 'text-[var(--ps-ink-muted)] hover:text-[var(--ps-ink)] hover:bg-[var(--ps-surface-tint)]',
    );

  return (
    <div
      role="group"
      aria-label="语义折叠层级"
      className="inline-flex items-center gap-0.5 rounded-lg border p-0.5 text-[11px]"
      style={{
        borderColor: 'var(--ps-border)',
        backgroundColor: 'var(--ps-bg-subtle)',
      }}
    >
      <button type="button" aria-pressed={level === 'l1_map'} onClick={() => onChange('l1_map')} className={btn(level === 'l1_map')}>
        L1 地图
      </button>
      <button type="button" aria-pressed={level === 'l2_brief'} onClick={() => onChange('l2_brief')} className={btn(level === 'l2_brief')}>
        L2 主干
      </button>
      <button type="button" aria-pressed={level === 'l3_full'} onClick={() => onChange('l3_full')} className={btn(level === 'l3_full')}>
        L3 原文
      </button>
    </div>
  );
}

type TextFoldViewProps = {
  docId: string;
  title: string;
  level: Exclude<TextFoldLevel, 'l3_full'>;
  blocks: FoldReaderBlock[];
  documentPurpose?: 'study' | 'record' | null;
  isDarkMode: boolean;
  onJumpToAnchor: (anchorId: string | null | undefined) => void;
  allowRemoteFetch?: boolean;
};

export const TextFoldView: React.FC<TextFoldViewProps> = ({
  docId,
  title,
  level,
  blocks,
  documentPurpose,
  isDarkMode,
  onJumpToAnchor,
  allowRemoteFetch = true,
}) => {
  const [guide, setGuide] = useState<StudyGuideItem | null>(null);
  const [generating, setGenerating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const requestSeqRef = useRef(0);
  const loadedDocIdRef = useRef<string | null>(null);

  useEffect(() => {
    // P2-09: preserve fetched guide across L1 <-> L2 switches; only reset when docId changes.
    if (loadedDocIdRef.current !== docId) {
      loadedDocIdRef.current = docId;
      setGuide(null);
      setError(null);
      setGenerating(false);
      requestSeqRef.current += 1;
    }
    if (!allowRemoteFetch || !docId || guide?.doc_id === docId) {
      return;
    }
    const seq = ++requestSeqRef.current;
    const controller = new AbortController();
    fetchStudyGuide(docId, { signal: controller.signal })
      .then((res) => {
        if (!controller.signal.aborted && requestSeqRef.current === seq) {
          setGuide(res);
        }
      })
      .catch(() => {
        // 404 simply means no persisted guide yet — fall back smoothly to local map.
      });
    return () => controller.abort();
  }, [docId, guide?.doc_id, allowRemoteFetch]);

  const localMap = useMemo(() => buildLocalFallbackStudyMap(title, blocks), [title, blocks]);
  const l2Blocks = useMemo(
    () => (guide?.l2_brief && guide.l2_brief.length > 0 ? guide.l2_brief : buildL2BriefBlocks(blocks)),
    [guide, blocks],
  );

  const handleGenerate = async (useAi: boolean) => {
    const seq = ++requestSeqRef.current;
    const requestedDocId = docId;
    setGenerating(true);
    setError(null);
    try {
      const created = await generateStudyGuide(requestedDocId, { useAi, forceRegenerate: true });
      if (requestSeqRef.current === seq && loadedDocIdRef.current === requestedDocId) {
        setGuide(created);
      }
    } catch (err) {
      if (requestSeqRef.current === seq && loadedDocIdRef.current === requestedDocId) {
        setError(err instanceof Error ? err.message : '生成导读失败，已保留本地骨架');
      }
    } finally {
      if (requestSeqRef.current === seq) {
        setGenerating(false);
      }
    }
  };

  const surface = isDarkMode
    ? 'border-white/10 bg-white/[0.04] text-gray-100'
    : 'border-black/10 bg-white/90 text-gray-900';

  if (level === 'l2_brief') {
    return (
      <section
        className="ps-card space-y-4 p-5 font-sans"
        style={{ backgroundColor: 'var(--ps-surface)', color: 'var(--ps-ink)' }}
        data-testid="textfold-l2-view"
      >
        <div
          className="flex flex-wrap items-center justify-between gap-2 border-b pb-3"
          style={{ borderColor: 'var(--ps-border)' }}
        >
          <div className="flex items-center gap-2">
            <Layers className="h-4 w-4" style={{ color: 'var(--ps-accent)' }} />
            <h2 className="font-display text-sm font-semibold">L2 核心主干（零改写原文抽取）</h2>
          </div>
          <span className="text-xs tabular-nums" style={{ color: 'var(--ps-ink-muted)' }}>
            共 {l2Blocks.length} 节关键句 · 点击跳转到原文
          </span>
        </div>
        <div className="space-y-3">
          {l2Blocks.map((seg) => (
            <div
              key={seg.anchor_id}
              className="rounded-xl border p-3.5 text-sm leading-7"
              style={{
                borderColor: 'var(--ps-border)',
                backgroundColor: 'var(--ps-bg-subtle)',
              }}
            >
              {seg.heading_path ? (
                <div className="mb-1 text-[11px] font-medium" style={{ color: 'var(--ps-accent)' }}>
                  <MathRichText text={seg.heading_path} inline compact />
                </div>
              ) : null}
              <MathRichText text={seg.brief_text} compact />
              <button
                type="button"
                onClick={() => onJumpToAnchor(seg.anchor_id)}
                className="mt-2 inline-flex items-center gap-1 text-xs font-medium hover:underline"
                style={{ color: 'var(--ps-accent)' }}
              >
                <BookOpen className="h-3.5 w-3.5" />
                展开到原文
              </button>
            </div>
          ))}
        </div>
      </section>
    );
  }

  const skeleton = guide?.skeleton ?? localMap.skeleton;
  const difficulties = guide?.difficulty_items ?? localMap.difficulty_items;
  const concepts = guide?.prerequisite_concepts ?? localMap.prerequisite_concepts;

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
        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={generating}
            onClick={() => handleGenerate(false)}
            className="ps-btn-secondary h-7 px-2.5 text-xs"
          >
            {generating ? <Loader2 className="mr-1 inline h-3 w-3 animate-spin" /> : null}
            生成规则导读
          </button>
          <button
            type="button"
            disabled={generating}
            onClick={() => handleGenerate(true)}
            className="ps-btn-primary h-7 px-2.5 text-xs"
          >
            <Compass className="h-3 w-3" />
            AI 深度导读
          </button>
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
                className="ps-tag border"
                style={{
                  borderColor: 'var(--ps-border)',
                  backgroundColor: 'var(--ps-accent-soft)',
                  color: 'var(--ps-accent)',
                }}
              >
                <MathRichText text={c.concept} inline compact />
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
              className="block w-full rounded-xl border px-3.5 py-2.5 text-left text-xs transition-colors hover:border-[var(--ps-accent)]"
              style={{
                borderColor: 'var(--ps-border)',
                backgroundColor: 'var(--ps-bg-subtle)',
              }}
            >
              <div className="font-semibold" style={{ color: 'var(--ps-ink)' }}>
                <MathRichText text={item.heading} inline compact />
              </div>
              {item.summary ? (
                <span className="mt-1 block" style={{ color: 'var(--ps-ink-secondary)' }}>
                  <MathRichText text={item.summary} inline compact />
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
            {difficulties.map((item, idx) => (
              <button
                key={`${item.anchor_id || idx}-${item.title}`}
                type="button"
                onClick={() => onJumpToAnchor(item.anchor_id)}
                className="rounded-xl border px-3 py-2.5 text-left text-xs transition-colors"
                style={{
                  borderColor:
                    item.level === 'formula'
                      ? 'color-mix(in srgb, var(--ps-warn) 28%, transparent)'
                      : 'color-mix(in srgb, var(--ps-danger) 28%, transparent)',
                  backgroundColor:
                    item.level === 'formula' ? 'var(--ps-warn-soft)' : 'var(--ps-danger-soft)',
                }}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold" style={{ color: 'var(--ps-ink)' }}>
                    <MathRichText text={item.title} inline compact />
                  </span>
                  <span
                    className="ps-tag"
                    style={{ backgroundColor: 'var(--ps-surface)', color: 'var(--ps-ink-secondary)' }}
                  >
                    {item.level === 'formula' ? '公式' : item.level === 'core' ? '核心' : '难点'}
                  </span>
                </div>
                <span className="mt-1 block line-clamp-2" style={{ color: 'var(--ps-ink-secondary)' }}>
                  <MathRichText text={item.reason} inline compact />
                </span>
              </button>
            ))}
          </div>
        </div>
      ) : null}
    </section>
  );
};
