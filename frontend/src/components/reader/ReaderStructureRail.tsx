import type { ReactNode } from 'react';
import { X } from 'lucide-react';
import { TEXTFOLD_LEVEL_META, type TextFoldLevel } from '../../lib/textFold';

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

  const activeMeta = TEXTFOLD_LEVEL_META.find((l) => l.id === textFoldLevel);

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

        {/* Semantic TextFold Selector (2x2 grid for crisp 4-level access in 248px rail) */}
        {showFoldToggle && (
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <p className="text-[12px] font-medium text-[var(--ps-ink-muted)]">语义缩放层级</p>
              <span className="text-[10.5px] text-[var(--ps-ink-muted)] tabular-nums">键 1–4</span>
            </div>
            <div
              role="group"
              aria-label="语义缩放层级"
              className="grid grid-cols-2 gap-1.5"
            >
              {TEXTFOLD_LEVEL_META.map((lvl) => {
                const active = textFoldLevel === lvl.id;
                return (
                  <button
                    key={lvl.id}
                    type="button"
                    aria-pressed={active}
                    data-active={active}
                    onClick={() => onChangeFoldLevel(lvl.id)}
                    className="rounded-lg border px-2 py-1.5 text-[12px] font-medium transition-colors whitespace-nowrap text-center"
                    style={{
                      borderColor: active ? 'var(--ps-accent)' : 'var(--ps-border)',
                      backgroundColor: active ? 'var(--ps-accent-soft)' : 'var(--ps-surface)',
                      color: active ? 'var(--ps-accent)' : 'var(--ps-ink-secondary)',
                    }}
                  >
                    {lvl.label}
                  </button>
                );
              })}
            </div>
            <p className="text-[11.5px] text-[var(--ps-ink-muted)]">
              {activeMeta?.desc}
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
