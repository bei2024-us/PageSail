import { useState } from 'react';
import { ArrowUpRight, ChevronDown, Compass, X } from 'lucide-react';
import { MathRichText } from './MathRichText';
import type { RagInlineHit } from '../types/rag';
import { buildSkyWhisperKey } from '../lib/readerTieredQa';
import { extractPlainTextPreview } from '../lib/documentTitle';

type Props = {
  hits: RagInlineHit[];
  titleByDocId: Map<string, string>;
  isDarkMode: boolean;
  placement?: 'right' | 'left';
  onOpenHit: (hit: RagInlineHit) => void;
  onDismissHit: (key: string) => void;
};

const SOURCE_LABELS: Record<string, string> = {
  on_device_vector: '端侧语义',
  bm25_local: '本地联想',
  local: '本地联想',
  cloud: '云端增强',
};

export function SkyModeWhisperCard({
  hits,
  titleByDocId,
  placement = 'right',
  onOpenHit,
  onDismissHit,
}: Props) {
  const [collapsed, setCollapsed] = useState(false);

  if (hits.length === 0) return null;

  const positionClass =
    placement === 'left' ? 'right-4 lg:right-auto lg:left-6 lg:bottom-6' : 'right-4';

  if (collapsed) {
    return (
      <button
        type="button"
        aria-label="展开思跃线索"
        onClick={() => setCollapsed(false)}
        className={
          'ps-card-elevated fixed bottom-[max(5rem,calc(env(safe-area-inset-bottom)+4.5rem))] z-30 inline-flex items-center gap-1.5 rounded-full! border px-3.5 py-2 text-xs font-medium shadow-md transition-colors hover:border-[var(--ps-accent)] ' +
          positionClass
        }
        style={{
          backgroundColor: 'var(--ps-surface-raised)',
          borderColor: 'var(--ps-border-strong)',
          color: 'var(--ps-accent)',
        }}
      >
        <Compass className="h-3.5 w-3.5" />
        <span>思跃线索 · {hits.length}</span>
      </button>
    );
  }

  return (
    <aside
      aria-label="思跃模式轻提示"
      className={
        'ps-card-elevated fixed bottom-[max(5rem,calc(env(safe-area-inset-bottom)+4.5rem))] z-30 w-[min(88vw,296px)] p-3.5 ' +
        positionClass
      }
      style={{
        backgroundColor: 'var(--ps-surface-raised)',
        borderColor: 'var(--ps-border-strong)',
        color: 'var(--ps-ink)',
      }}
    >
      <div className="mb-2.5 flex items-center justify-between gap-2">
        <div
          className="flex items-center gap-1.5 text-[11px] font-medium"
          style={{ color: 'var(--ps-accent)' }}
        >
          <Compass className="h-3.5 w-3.5" />
          <span>思跃线索 · 相关资料</span>
        </div>
        <button
          type="button"
          aria-label="收起思跃线索"
          onClick={() => setCollapsed(true)}
          className="ps-btn-ghost inline-flex h-6 items-center gap-0.5 rounded-md px-1.5 text-[11px]"
          style={{ color: 'var(--ps-ink-muted)' }}
        >
          <span>收起</span>
          <ChevronDown className="h-3 w-3" />
        </button>
      </div>
      <div className="space-y-2">
        {hits.map((hit) => {
          const key = buildSkyWhisperKey(hit);
          const sourceLabel = SOURCE_LABELS[hit.rag_hit_source ?? ''] ?? '相关线索';
          const docTitle = titleByDocId.get(hit.doc_id) ?? '关联资料';
          const cleanPreview = extractPlainTextPreview(hit.content, 160);
          return (
            <div
              key={key}
              className="rounded-lg border px-2.5 py-2 text-xs transition-colors"
              style={{
                borderColor: 'var(--ps-border)',
                backgroundColor: 'var(--ps-bg-subtle)',
              }}
            >
              <div className="flex items-start justify-between gap-2">
                <button
                  type="button"
                  onClick={() => onOpenHit(hit)}
                  className="min-w-0 flex-1 text-left"
                >
                  <div className="flex items-center gap-1.5">
                    <span
                      className="truncate font-medium"
                      style={{ color: 'var(--ps-ink)' }}
                    >
                      <MathRichText text={docTitle} inline compact />
                    </span>
                    <span
                      className="ps-tag shrink-0"
                      style={{
                        backgroundColor: 'var(--ps-accent-soft)',
                        color: 'var(--ps-accent)',
                      }}
                    >
                      {sourceLabel}
                    </span>
                  </div>
                  <div
                    className="mt-1 line-clamp-2 break-words [overflow-wrap:anywhere] text-[11px] leading-4"
                    style={{ color: 'var(--ps-ink-secondary)' }}
                  >
                    <MathRichText text={cleanPreview} inline compact />
                  </div>
                </button>
                <div className="flex shrink-0 flex-col gap-0.5">
                  <button
                    type="button"
                    aria-label="打开关联资料"
                    onClick={() => onOpenHit(hit)}
                    className="ps-btn-ghost h-7 w-7 p-0"
                  >
                    <ArrowUpRight className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    aria-label="忽略此线索"
                    onClick={() => onDismissHit(key)}
                    className="ps-btn-ghost h-7 w-7 p-0"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </aside>
  );
}
