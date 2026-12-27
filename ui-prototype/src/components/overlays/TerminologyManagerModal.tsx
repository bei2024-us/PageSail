import { Plus, RotateCcw, Trash2, X } from 'lucide-react';
import { useState } from 'react';
import { usePrototypeStore } from '../../store/usePrototypeStore';
import { cn } from '../../utils/cn';

export function TerminologyManagerModal() {
  const { overlays, setOverlay, terms, addTerm, toggleTermStatus, deleteTerm } = usePrototypeStore();
  const [left, setLeft] = useState('');
  const [right, setRight] = useState('');
  const [domain, setDomain] = useState('ML');
  const [filter, setFilter] = useState('');

  if (!overlays.terminologyOpen) return null;

  const visible = terms.filter((t) => {
    const q = filter.trim().toLowerCase();
    if (!q) return true;
    return t.left.toLowerCase().includes(q) || t.right.toLowerCase().includes(q) || t.domain.toLowerCase().includes(q);
  });

  const handleAdd = (e: React.FormEvent) => {
    e.preventDefault();
    if (!left.trim() || !right.trim()) return;
    addTerm(left, right, domain);
    setLeft('');
    setRight('');
  };

  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center bg-black/45 p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) setOverlay('terminologyOpen', false);
      }}
    >
      <div
        role="dialog"
        aria-label="术语词典管理"
        className="w-full max-w-[580px] max-h-[82dvh] flex flex-col rounded-[16px] bg-[var(--ps-surface-raised)] border border-[var(--ps-border-strong)] shadow-[var(--ps-shadow-lg)] overflow-hidden"
      >
        <div className="flex items-center justify-between px-5 h-14 border-b border-[var(--ps-border)]">
          <h2 className="font-display text-[19px] font-semibold">已确认术语词典</h2>
          <button
            type="button"
            onClick={() => setOverlay('terminologyOpen', false)}
            aria-label="关闭术语词典"
            className="grid place-items-center w-8 h-8 rounded-lg text-[var(--ps-ink-muted)] hover:bg-[var(--ps-bg-subtle)]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleAdd} className="p-4 bg-[var(--ps-bg-subtle)] border-b border-[var(--ps-border)] grid grid-cols-1 sm:grid-cols-12 gap-2">
          <input
            type="text"
            value={left}
            onChange={(e) => setLeft(e.target.value)}
            placeholder="缩写 / 英文（如 PEFT）"
            className="sm:col-span-4 h-9 px-3 rounded-[9px] border border-[var(--ps-border-strong)] bg-[var(--ps-surface)] text-base sm:text-[13px]"
          />
          <input
            type="text"
            value={right}
            onChange={(e) => setRight(e.target.value)}
            placeholder="对应中文词（如 参数高效微调）"
            className="sm:col-span-4 h-9 px-3 rounded-[9px] border border-[var(--ps-border-strong)] bg-[var(--ps-surface)] text-base sm:text-[13px]"
          />
          <input
            type="text"
            value={domain}
            onChange={(e) => setDomain(e.target.value)}
            placeholder="领域"
            className="sm:col-span-2 h-9 px-2.5 rounded-[9px] border border-[var(--ps-border-strong)] bg-[var(--ps-surface)] text-base sm:text-[13px]"
          />
          <button
            type="submit"
            disabled={!left.trim() || !right.trim()}
            className="sm:col-span-2 inline-flex items-center justify-center gap-1 h-9 px-3 rounded-[9px] bg-[var(--ps-accent)] text-[var(--ps-accent-ink)] text-[13px] font-medium"
          >
            <Plus className="w-4 h-4" /> 添加
          </button>
        </form>

        <div className="px-4 pt-3 pb-2">
          <input
            type="text"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder="筛选现有词条…"
            className="w-full h-9 px-3 rounded-[9px] border border-[var(--ps-border)] bg-[var(--ps-surface)] text-base sm:text-[13px]"
          />
        </div>

        <div className="flex-1 overflow-y-auto px-4 pb-4 space-y-2">
          {visible.map((term) => (
            <div
              key={term.id}
              className={cn(
                'flex items-center justify-between gap-3 p-3 rounded-[12px] border border-[var(--ps-border)] bg-[var(--ps-surface)]',
                term.status === 'revoked' && 'opacity-55',
              )}
            >
              <div className="min-w-0">
                <p className={cn('text-[14px] font-medium', term.status === 'revoked' && 'line-through')}>
                  {term.left} <span className="text-[var(--ps-ink-muted)] mx-1">↔</span> {term.right}
                </p>
                <p className="text-[11.5px] text-[var(--ps-ink-muted)] truncate mt-0.5">
                  领域：{term.domain} · 来源：{term.sourceDocTitle}
                </p>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => toggleTermStatus(term.id)}
                  className="inline-flex items-center gap-1 h-7 px-2.5 rounded-md border border-[var(--ps-border)] text-[12px] hover:border-[var(--ps-accent)]"
                >
                  {term.status === 'active' ? (
                    '撤销'
                  ) : (
                    <>
                      <RotateCcw className="w-3 h-3" /> 恢复
                    </>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => deleteTerm(term.id)}
                  aria-label="删除词条"
                  className="grid place-items-center w-7 h-7 rounded-md text-[var(--ps-ink-muted)] hover:text-[var(--ps-danger)] hover:bg-[var(--ps-danger-soft)]"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
