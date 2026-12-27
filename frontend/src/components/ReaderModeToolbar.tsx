import { BookOpen, Compass } from 'lucide-react';
import { cn } from '../lib/utils';
import type { ReadingMode } from '../lib/readerRagLocalFirst';

type Props = {
  mode: ReadingMode;
  onChange: (mode: ReadingMode) => void;
  lockedImmersive?: boolean;
  isDarkMode: boolean;
};

export function ReaderModeToolbar({ mode, onChange, lockedImmersive = false }: Props) {
  const buttonClass = (active: boolean) =>
    cn(
      'inline-flex items-center gap-1 rounded-[6px] px-2.5 py-1 text-[11px] font-medium transition-colors whitespace-nowrap',
      active
        ? 'bg-[var(--ps-accent-soft)] text-[var(--ps-accent)]'
        : 'text-[var(--ps-ink-muted)] hover:text-[var(--ps-ink)] hover:bg-[var(--ps-surface-tint)]',
    );

  return (
    <div
      role="group"
      aria-label="阅读模式"
      title={lockedImmersive ? '临时会话已锁定沉浸模式' : '切换沉浸 / 思跃模式'}
      className="inline-flex items-center gap-0.5 rounded-lg border p-0.5"
      style={{
        borderColor: 'var(--ps-border)',
        backgroundColor: 'var(--ps-bg-subtle)',
      }}
    >
      <button
        type="button"
        aria-pressed={mode === 'immersive'}
        onClick={() => onChange('immersive')}
        className={buttonClass(mode === 'immersive')}
      >
        <BookOpen className="h-3 w-3" />
        沉浸
      </button>
      <button
        type="button"
        aria-pressed={mode === 'sky'}
        disabled={lockedImmersive}
        onClick={() => onChange('sky')}
        className={cn(buttonClass(mode === 'sky'), lockedImmersive && 'cursor-not-allowed opacity-45')}
      >
        <Compass className="h-3 w-3" />
        思跃
      </button>
    </div>
  );
}
