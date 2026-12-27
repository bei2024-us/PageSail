import { ChevronLeft, ChevronRight, ZoomIn, ZoomOut } from 'lucide-react';
import { useState } from 'react';
import { usePrototypeStore } from '../../store/usePrototypeStore';
import { cn } from '../../utils/cn';
import { MathText } from '../common/MathText';

export function ReaderDualPaneView() {
  const { activeDoc } = usePrototypeStore();
  const [page, setPage] = useState(1);
  const [zoom, setZoom] = useState(100);
  const [activeParaId, setActiveParaId] = useState<string | null>(activeDoc.paragraphs[0]?.id ?? null);

  const maxPage = Math.max(activeDoc.pdfPageCount ?? activeDoc.paragraphs.length, 1);

  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 min-h-[calc(100dvh-56px)]">
      {/* Left: Simulated Original PDF Page Sheet */}
      <section className="flex flex-col bg-[var(--ps-bg-subtle)] border-b lg:border-b-0 lg:border-r border-[var(--ps-border)]">
        <div className="flex items-center justify-between gap-2 px-4 h-11 border-b border-[var(--ps-border)] bg-[var(--ps-surface)] text-[12.5px]">
          <div className="flex items-center gap-1.5 tabular-nums">
            <button
              type="button"
              disabled={page <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              aria-label="上一页"
              className="grid place-items-center w-7 h-7 rounded-md hover:bg-[var(--ps-bg-subtle)]"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>
            <span>
              第 <strong>{page}</strong> / {maxPage} 页
            </span>
            <button
              type="button"
              disabled={page >= maxPage}
              onClick={() => setPage((p) => Math.min(maxPage, p + 1))}
              aria-label="下一页"
              className="grid place-items-center w-7 h-7 rounded-md hover:bg-[var(--ps-bg-subtle)]"
            >
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>
          <div className="flex items-center gap-1 tabular-nums">
            <button
              type="button"
              onClick={() => setZoom((z) => Math.max(80, z - 10))}
              aria-label="缩小"
              className="grid place-items-center w-7 h-7 rounded-md hover:bg-[var(--ps-bg-subtle)]"
            >
              <ZoomOut className="w-3.5 h-3.5" />
            </button>
            <span className="w-10 text-center">{zoom}%</span>
            <button
              type="button"
              onClick={() => setZoom((z) => Math.min(140, z + 10))}
              aria-label="放大"
              className="grid place-items-center w-7 h-7 rounded-md hover:bg-[var(--ps-bg-subtle)]"
            >
              <ZoomIn className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-auto p-5 sm:p-8 flex justify-center">
          <div
            style={{ width: `${zoom}%`, maxWidth: '640px' }}
            className="bg-white text-[#1C2124] rounded-[6px] shadow-[var(--ps-shadow-md)] border border-black/10 p-7 sm:p-10 space-y-5 h-fit font-display"
          >
            <div className="flex items-center justify-between text-[11px] text-[#667077] pb-3 border-b border-black/10">
              <span className="truncate">{activeDoc.title}</span>
              <span className="tabular-nums shrink-0">ORIGINAL PDF · P.{page}</span>
            </div>
            {activeDoc.paragraphs.map((p) => {
              const linked = activeParaId === p.id;
              return (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => {
                    setActiveParaId(p.id);
                    if (p.pageIndex) setPage(p.pageIndex);
                  }}
                  className={cn(
                    'block w-full text-left p-2.5 -mx-2.5 rounded-lg transition-colors',
                    linked ? 'bg-[#1B4D5C]/10 ring-1 ring-[#1B4D5C]/30' : 'hover:bg-black/5',
                  )}
                >
                  {p.heading && <p className="font-semibold text-[15px] mb-1.5">{p.heading}</p>}
                  <p className="text-[13.5px] leading-[1.7] text-[#2F373C]">
                    <MathText text={p.text} />
                  </p>
                </button>
              );
            })}
          </div>
        </div>
      </section>

      {/* Right: Structured Markdown View */}
      <section className="overflow-y-auto px-6 sm:px-10 py-8 space-y-6">
        <div className="flex items-center justify-between text-[12px] text-[var(--ps-ink-muted)] pb-3 border-b border-[var(--ps-border)]">
          <span>结构化精读对照</span>
          <span>点击左侧或右侧段落双向高亮同步</span>
        </div>
        {activeDoc.paragraphs.map((p) => {
          const linked = activeParaId === p.id;
          return (
            <div
              key={p.id}
              onClick={() => {
                setActiveParaId(p.id);
                if (p.pageIndex) setPage(p.pageIndex);
              }}
              className={cn(
                'p-4 rounded-[12px] border transition-colors cursor-pointer space-y-2',
                linked
                  ? 'border-[var(--ps-accent)] bg-[var(--ps-accent-soft)]/50'
                  : 'border-transparent hover:bg-[var(--ps-bg-subtle)]',
              )}
            >
              {p.heading && (
                <div className="flex items-center justify-between gap-2">
                  <h3 className="font-display text-[17px] font-semibold">{p.heading}</h3>
                  {p.pageIndex && (
                    <span className="text-[11px] font-mono-data px-2 py-0.5 rounded bg-[var(--ps-bg-subtle)] text-[var(--ps-ink-muted)]">
                      P.{p.pageIndex}
                    </span>
                  )}
                </div>
              )}
              <p className="text-[15px] leading-[1.75] text-[var(--ps-ink)]">
                <MathText text={p.text} />
              </p>
              {p.figureCaption && (
                <p className="text-[12.5px] text-[var(--ps-ink-muted)] pt-1">{p.figureCaption}</p>
              )}
            </div>
          );
        })}
      </section>
    </div>
  );
}
