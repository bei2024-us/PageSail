import type { ReactNode } from 'react';
import { X } from 'lucide-react';
import type { TextFoldLevel } from '../../lib/textFold';

const FOLD_LEVELS: { id: TextFoldLevel; label: string; desc: string }[] = [
  { id: 'l1_map', label: 'L1 地图', desc: '难点与骨架' },
  { id: 'l2_brief', label: 'L2 主干', desc: '核心关键句' },
  { id: 'l3_full', label: 'L3 原文', desc: '完整内容' },
];

type ReaderStructureRailProps = {
  open: boolean;
  onClose: () => void;
  showFoldToggle: boolean;
  textFoldLevel: TextFoldLevel;
  onChangeFoldLevel: (level: TextFoldLevel) => void;
  outlineContent: ReactNode;
  wordCount: number;
  estMinutes: number;
};

export function ReaderStructureRail({
  open,
  onClose,
  showFoldToggle,
  textFoldLevel,
  onChangeFoldLevel,
  outlineContent,
  wordCount,
  estMinutes,
}: ReaderStructureRailProps) {
  if (!open) return null;

  return (
    <>
      {/* Mobile drawer backdrop */}
      <button
        type="button"
        aria-label="关闭大纲栏"
        onClick={onClose}
        className="md:hidden fixed inset-0 z-40 bg-black/35"
      />
      <aside
        aria-label="结构大纲与语义折叠"
        className="fixed inset-y-0 left-0 z-50 w-[min(82vw,280px)] md:static md:z-auto md:w-[248px] shrink-0 border-r border-[var(--ps-border)] bg-[var(--ps-bg-subtle)] md:h-[calc(100dvh-56px)] md:sticky md:top-14 overflow-y-auto px-4 pt-5 pb-16 flex flex-col gap-6"
      >
        <div className="flex items-center justify-between md:hidden">
          <span className="text-[14px] font-semibold text-[var(--ps-ink)]">结构大纲</span>
          <button type="button" onClick={onClose} aria-label="收起大纲" className="ps-btn-ghost w-8 h-8 p-0">
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Semantic TextFold Selector */}
        {showFoldToggle && (
          <div className="space-y-2">
            <p className="text-[12px] font-medium text-[var(--ps-ink-muted)]">语义折叠层级</p>
            <div className="ps-tab-bar gap-3">
              {FOLD_LEVELS.map((lvl) => (
                <button
                  key={lvl.id}
                  type="button"
                  data-active={textFoldLevel === lvl.id}
                  onClick={() => onChangeFoldLevel(lvl.id)}
                  className="ps-tab flex-1 text-[12px]"
                >
                  {lvl.label}
                </button>
              ))}
            </div>
            <p className="text-[11.5px] text-[var(--ps-ink-muted)]">
              {FOLD_LEVELS.find((l) => l.id === textFoldLevel)?.desc}
            </p>
          </div>
        )}

        {/* Outline contents (embeds ReaderOutlineContents preserving its unit test contract) */}
        <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
          {outlineContent}
        </div>

        {/* Quiet reading metadata */}
        <div className="shrink-0 pt-3 border-t border-[var(--ps-border)] text-[11.5px] text-[var(--ps-ink-muted)] tabular-nums">
          约 {wordCount} 字 · 预计 {estMinutes} 分钟
        </div>
      </aside>
    </>
  );
}
