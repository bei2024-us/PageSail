import { usePrototypeStore } from '../../store/usePrototypeStore';
import type { TextFoldLevel } from '../../types/models';
import { cn } from '../../utils/cn';

const FOLD_LEVELS: { id: TextFoldLevel; label: string; desc: string }[] = [
  { id: 'L1', label: 'L1 地图', desc: '难点与骨架' },
  { id: 'L2', label: 'L2 主干', desc: '核心关键句' },
  { id: 'L3', label: 'L3 原文', desc: '完整内容' },
];

export function ReaderStructureRail() {
  const { activeDoc, textFoldLevel, setTextFoldLevel, structureRailOpen } = usePrototypeStore();

  if (!structureRailOpen) return null;

  const jumpToParagraph = (id: string) => {
    document.getElementById(`para-${id}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  };

  return (
    <aside
      aria-label="结构大纲与语义折叠"
      className="hidden md:flex flex-col w-[248px] shrink-0 border-r border-[var(--ps-border)] bg-[var(--ps-bg-subtle)] h-[calc(100dvh-56px)] sticky top-14 overflow-y-auto px-4 pt-5 pb-16 space-y-6"
    >
      {/* Semantic TextFold Selector */}
      <div className="space-y-2.5">
        <p className="text-[12px] font-medium text-[var(--ps-ink-muted)]">语义折叠层级</p>
        <div className="grid grid-cols-3 gap-1 p-1 rounded-[10px] bg-[var(--ps-surface)] border border-[var(--ps-border)]">
          {FOLD_LEVELS.map((lvl) => {
            const active = textFoldLevel === lvl.id;
            return (
              <button
                key={lvl.id}
                type="button"
                onClick={() => setTextFoldLevel(lvl.id)}
                className={cn(
                  'py-1.5 rounded-[7px] text-[12px] font-medium transition-colors whitespace-nowrap',
                  active
                    ? 'bg-[var(--ps-accent)] text-[var(--ps-accent-ink)]'
                    : 'text-[var(--ps-ink-secondary)] hover:text-[var(--ps-ink)]',
                )}
              >
                {lvl.label}
              </button>
            );
          })}
        </div>
        <p className="text-[11.5px] text-[var(--ps-ink-muted)]">
          {FOLD_LEVELS.find((l) => l.id === textFoldLevel)?.desc}
        </p>
      </div>

      {/* Document Outline */}
      <div className="flex-1 space-y-2">
        <p className="text-[12px] font-medium text-[var(--ps-ink-muted)]">章节目录</p>
        <nav className="space-y-0.5">
          {activeDoc.paragraphs
            .filter((p) => p.heading)
            .map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => jumpToParagraph(p.id)}
                className={cn(
                  'w-full text-left py-1.5 px-2.5 rounded-lg text-[13px] leading-[1.4] text-[var(--ps-ink-secondary)] hover:bg-[var(--ps-surface)] hover:text-[var(--ps-ink)] transition-colors',
                  p.level === 3 && 'pl-5 text-[12.5px] text-[var(--ps-ink-muted)]',
                )}
              >
                <span className="line-clamp-2">{p.heading}</span>
              </button>
            ))}
        </nav>
      </div>

      {/* Reading Progress */}
      <div className="pt-4 border-t border-[var(--ps-border)] space-y-2">
        <div className="flex items-center justify-between text-[12px] text-[var(--ps-ink-muted)] tabular-nums">
          <span>阅读进度</span>
          <span className="font-medium text-[var(--ps-ink)]">{activeDoc.readProgress}%</span>
        </div>
        <div className="h-1.5 rounded-full bg-[var(--ps-border-strong)] overflow-hidden">
          <div
            className="h-full rounded-full bg-[var(--ps-accent)]"
            style={{ width: `${activeDoc.readProgress}%` }}
          />
        </div>
        <p className="text-[11.5px] text-[var(--ps-ink-muted)] tabular-nums">
          {activeDoc.wordCount} 字 · 预计 {activeDoc.readingMinutes} 分钟
        </p>
      </div>
    </aside>
  );
}
