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
}: ControlsProps) {
  const recommended = recommendQaTier(scope, question);

  return (
    <div className="grid grid-cols-2 gap-2.5 pb-2.5">
      <label className="flex flex-col gap-1 min-w-0">
        <span
          className="text-[11px] font-medium h-4 flex items-center justify-between gap-1"
          style={{ color: 'var(--ps-ink-muted)' }}
        >
          <span>检索范围</span>
          {scope === 'folder' && (
            <span className="tabular-nums text-[10px]">{folderDocCount} 篇</span>
          )}
        </span>
        <select
          aria-label="检索范围"
          value={scope}
          onChange={(e) => onScopeChange(e.target.value as ReaderQaScope)}
          className="ps-select h-8 w-full min-w-0 px-2 text-xs outline-none truncate"
        >
          {READER_QA_SCOPE_OPTIONS.map((option) => (
            <option key={option.value} value={option.value}>
              {option.value === 'folder' ? `${option.label}·${folderName}` : option.label}
            </option>
          ))}
        </select>
      </label>

      <label className="flex flex-col gap-1 min-w-0">
        <span
          className="text-[11px] font-medium h-4 flex items-center"
          style={{ color: 'var(--ps-ink-muted)' }}
        >
          回答深度
        </span>
        <select
          aria-label="问答档位"
          value={tier}
          onChange={(e) => onTierChange(e.target.value as ReaderQaTier)}
          className="ps-select h-8 w-full min-w-0 px-2 text-xs outline-none truncate"
        >
          {READER_QA_TIER_OPTIONS.map((option) => (
            <option key={option.value} value={option.value}>
              {option.value === 'auto'
                ? `自动（${RESOLVED_TIER_LABELS[recommended].replace(' RCS', '')}）`
                : option.label}
            </option>
          ))}
        </select>
      </label>
    </div>
  );
}

export function ReaderQaMetaBadges({
  resolvedTier,
  resolvedScope,
  rcsScreenedCount,
}: {
  resolvedTier?: ResolvedReaderQaTier | null;
  resolvedScope?: ReaderQaScope | null;
  rcsScreenedCount?: number;
  isDarkMode: boolean;
}) {
  if (!resolvedTier && !resolvedScope) return null;
  return (
    <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
      {resolvedScope && (
        <span
          className="ps-tag"
          style={{ backgroundColor: 'var(--ps-surface-tint)', color: 'var(--ps-ink-secondary)' }}
        >
          范围：{SCOPE_LABELS[resolvedScope]}
        </span>
      )}
      {resolvedTier && (
        <span
          className="ps-tag"
          style={{ backgroundColor: 'var(--ps-accent-soft)', color: 'var(--ps-accent)' }}
        >
          {RESOLVED_TIER_LABELS[resolvedTier]}
        </span>
      )}
      {resolvedTier === 'tier3_rcs' && typeof rcsScreenedCount === 'number' && rcsScreenedCount > 0 && (
        <span
          className="ps-tag tabular-nums"
          style={{ backgroundColor: 'var(--ps-surface-tint)', color: 'var(--ps-ink-secondary)' }}
        >
          筛选候选 {rcsScreenedCount} 条
        </span>
      )}
    </div>
  );
}
