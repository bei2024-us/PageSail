import { ArrowUpRight, Sparkles, X } from 'lucide-react';
import { cn } from '../lib/utils';
import { MathRichText } from './MathRichText';
import type { RagInlineHit } from '../types/rag';
import { buildSkyWhisperKey } from '../lib/readerTieredQa';

type Props = {
  hits: RagInlineHit[];
  titleByDocId: Map<string, string>;
  isDarkMode: boolean;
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
  isDarkMode,
  onOpenHit,
  onDismissHit,
}: Props) {
  if (hits.length === 0) return null;

  return (
    <aside
      aria-label="思跃模式轻提示"
      className={cn(
        'fixed bottom-[max(5rem,calc(env(safe-area-inset-bottom)+4.5rem))] right-4 z-30 w-[min(90vw,310px)] rounded-2xl border p-3 shadow-lg backdrop-blur-xl',
        isDarkMode
          ? 'border-[#9F7AEA]/25 bg-[#1C1C22]/92 text-gray-100'
          : 'border-[#6B46C1]/18 bg-white/94 text-gray-900',
      )}
    >
      <div className="mb-2 flex items-center gap-1.5 text-[11px] font-medium text-[#6B46C1] dark:text-[#D6BCFA]">
        <Sparkles className="h-3.5 w-3.5" />
        <span>思跃线索 · 相关资料</span>
      </div>
      <div className="space-y-2">
        {hits.map((hit) => {
          const key = buildSkyWhisperKey(hit);
          const sourceLabel = SOURCE_LABELS[hit.rag_hit_source ?? ''] ?? '相关线索';
          const docTitle = titleByDocId.get(hit.doc_id) ?? '关联资料';
          return (
            <div
              key={key}
              className={cn(
                'rounded-xl border px-2.5 py-2 text-xs',
                isDarkMode ? 'border-white/8 bg-white/[0.04]' : 'border-black/6 bg-[#FAF9FE]',
              )}
            >
              <div className="flex items-start justify-between gap-2">
                <button
                  type="button"
                  onClick={() => onOpenHit(hit)}
                  className="min-w-0 flex-1 text-left"
                >
                  <div className="flex items-center gap-1.5">
                    <span className="truncate font-medium"><MathRichText text={docTitle} inline compact /></span>
                    <span className="shrink-0 rounded bg-[#6B46C1]/12 px-1.5 py-0.5 text-[10px] text-[#6B46C1] dark:bg-[#9F7AEA]/20 dark:text-[#D6BCFA]">
                      {sourceLabel}
                    </span>
                  </div>
                  <span className={cn('mt-1 block line-clamp-2 text-[11px] leading-4', isDarkMode ? 'text-gray-400' : 'text-gray-600')}>
                    <MathRichText text={hit.content} inline compact />
                  </span>
                </button>
                <div className="flex shrink-0 flex-col gap-1">
                  <button
                    type="button"
                    aria-label="打开关联资料"
                    onClick={() => onOpenHit(hit)}
                    className="flex min-h-9 min-w-9 items-center justify-center rounded-md p-1 opacity-65 hover:opacity-100"
                  >
                    <ArrowUpRight className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    aria-label="忽略此线索"
                    onClick={() => onDismissHit(key)}
                    className="flex min-h-9 min-w-9 items-center justify-center rounded-md p-1 opacity-55 hover:opacity-100"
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
