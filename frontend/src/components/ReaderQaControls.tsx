import { cn } from '../lib/utils';
import {
  READER_QA_SCOPE_OPTIONS,
  READER_QA_TIER_OPTIONS,
  RESOLVED_TIER_LABELS,
  SCOPE_LABELS,
  recommendQaTier,
  type ReaderQaScope,
  type ReaderQaTier,
  type ResolvedReaderQaTier,
} from '../lib/readerTieredQa';

type ControlsProps = {
  scope: ReaderQaScope;
  onScopeChange: (scope: ReaderQaScope) => void;
  tier: ReaderQaTier;
  onTierChange: (tier: ReaderQaTier) => void;
  question: string;
  folderName: string;
  folderDocCount: number;
  isDarkMode: boolean;
};

export function ReaderQaControls({
  scope,
  onScopeChange,
  tier,
  onTierChange,
  question,
  folderName,
  folderDocCount,
  isDarkMode,
}: ControlsProps) {
  const recommended = recommendQaTier(scope, question);

  const chipClass = (active: boolean) =>
    cn(
      'rounded-full px-2.5 py-1 text-[11px] font-medium transition-colors',
      active
        ? isDarkMode
          ? 'bg-[#6E7EA8] text-white'
          : 'bg-[#5D77A6] text-white'
        : isDarkMode
          ? 'bg-white/6 text-gray-300 hover:bg-white/10'
          : 'bg-black/[0.04] text-gray-600 hover:bg-black/[0.08]',
    );

  return (
    <div className="space-y-2 pb-2">
      <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="检索范围">
        {READER_QA_SCOPE_OPTIONS.map((option) => (
          <button
            key={option.value}
            type="button"
            aria-pressed={scope === option.value}
            onClick={() => onScopeChange(option.value)}
            className={chipClass(scope === option.value)}
          >
            {option.value === 'folder' ? `${option.label}·${folderName}` : option.label}
          </button>
        ))}
        {scope === 'folder' && (
          <span className={cn('text-[10px]', isDarkMode ? 'text-gray-400' : 'text-gray-500')}>
            {folderDocCount} 篇
          </span>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="问答档位">
        {READER_QA_TIER_OPTIONS.map((option) => (
          <button
            key={option.value}
            type="button"
            aria-pressed={tier === option.value}
            onClick={() => onTierChange(option.value)}
            className={chipClass(tier === option.value)}
          >
            {option.value === 'auto'
              ? `自动（${RESOLVED_TIER_LABELS[recommended].replace(' RCS', '')}）`
              : option.label}
          </button>
        ))}
      </div>
    </div>
  );
}

export function ReaderQaMetaBadges({
  resolvedTier,
  resolvedScope,
  rcsScreenedCount,
  isDarkMode,
}: {
  resolvedTier?: ResolvedReaderQaTier | null;
  resolvedScope?: ReaderQaScope | null;
  rcsScreenedCount?: number;
  isDarkMode: boolean;
}) {
  if (!resolvedTier && !resolvedScope) return null;
  const badgeClass = cn(
    'rounded-md px-1.5 py-0.5 text-[10px] font-medium',
    isDarkMode ? 'bg-white/8 text-gray-300' : 'bg-black/[0.05] text-gray-600',
  );
  return (
    <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
      {resolvedScope && <span className={badgeClass}>范围：{SCOPE_LABELS[resolvedScope]}</span>}
      {resolvedTier && <span className={badgeClass}>{RESOLVED_TIER_LABELS[resolvedTier]}</span>}
      {resolvedTier === 'tier3_rcs' && typeof rcsScreenedCount === 'number' && rcsScreenedCount > 0 && (
        <span className={badgeClass}>筛选候选 {rcsScreenedCount} 条</span>
      )}
    </div>
  );
}
