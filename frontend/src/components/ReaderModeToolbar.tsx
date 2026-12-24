import { BookOpen, Sparkles } from 'lucide-react';
import { cn } from '../lib/utils';
import type { ReadingMode } from '../lib/readerRagLocalFirst';

type Props = {
  mode: ReadingMode;
  onChange: (mode: ReadingMode) => void;
  lockedImmersive?: boolean;
  isDarkMode: boolean;
};

export function ReaderModeToolbar({ mode, onChange, lockedImmersive = false, isDarkMode }: Props) {
  const buttonClass = (active: boolean) =>
    cn(
      'inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-medium transition-colors',
      active
        ? isDarkMode
          ? 'bg-[#332840] text-[#D6BCFA] shadow-sm'
          : 'bg-white text-[#6B46C1] shadow-sm'
        : isDarkMode
          ? 'text-gray-400 hover:text-gray-200'
          : 'text-gray-500 hover:text-gray-700',
    );

  return (
    <div
      role="group"
      aria-label="阅读模式"
      title={lockedImmersive ? '临时会话已锁定沉浸模式' : '切换沉浸 / 思跃模式'}
      className={cn(
        'inline-flex items-center rounded-full p-0.5 border text-[11px]',
        isDarkMode ? 'border-white/10 bg-white/5' : 'border-black/8 bg-black/[0.04]',
      )}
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
        <Sparkles className="h-3 w-3" />
        思跃
      </button>
    </div>
  );
}
