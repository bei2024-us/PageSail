import { motion } from 'motion/react';
import type { ReactNode } from 'react';
import { cn } from '../lib/utils';

type StatusTone = 'default' | 'danger' | 'accent';

type StatusCardProps = {
  isDarkMode: boolean;
  icon: ReactNode;
  title: string;
  description: string;
  details?: string[];
  actionLabel?: string;
  onAction?: () => void;
  tone?: StatusTone;
};

export default function StatusCard({
  icon,
  title,
  description,
  details,
  actionLabel,
  onAction,
  tone = 'default',
}: StatusCardProps) {
  const isDanger = tone === 'danger';
  const isAccent = tone === 'accent';

  return (
    <motion.div
      initial={{ opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      className="ps-card p-4 sm:p-5"
      style={{
        backgroundColor: isDanger
          ? 'var(--ps-danger-soft)'
          : isAccent
            ? 'var(--ps-surface)'
            : 'var(--ps-bg-subtle)',
        borderColor: isDanger
          ? 'color-mix(in srgb, var(--ps-danger) 28%, transparent)'
          : 'var(--ps-border)',
      }}
    >
      <div className="flex flex-col sm:flex-row sm:items-center gap-3">
        <div className="flex items-start gap-2.5 flex-1 min-w-0">
          <span
            className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-md"
            style={{
              backgroundColor: isDanger
                ? 'color-mix(in srgb, var(--ps-danger) 14%, transparent)'
                : isAccent
                  ? 'var(--ps-accent-soft)'
                  : 'var(--ps-surface-tint)',
              color: isDanger
                ? 'var(--ps-danger)'
                : isAccent
                  ? 'var(--ps-accent)'
                  : 'var(--ps-ink-secondary)',
            }}
          >
            {icon}
          </span>
          <div className="min-w-0 flex-1">
            <p
              className="text-sm font-medium leading-snug"
              style={{ color: isDanger ? 'var(--ps-danger)' : 'var(--ps-ink)' }}
            >
              {title}
            </p>
            <p
              className="mt-1 text-xs leading-relaxed"
              style={{ color: isDanger ? 'var(--ps-danger)' : 'var(--ps-ink-secondary)' }}
            >
              {description}
            </p>
            {details && details.length > 0 && (
              <ul
                className="mt-2 space-y-1 text-xs leading-relaxed"
                style={{ color: 'var(--ps-ink-secondary)' }}
              >
                {details.map((detail, index) => (
                  <li key={`${detail}-${index}`} className="flex gap-1.5">
                    <span>·</span>
                    <span>{detail}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
        {actionLabel && onAction && (
          <button
            type="button"
            onClick={onAction}
            className={cn('ps-btn-secondary h-8 px-3 text-xs shrink-0 self-start sm:self-center')}
            style={
              isDanger
                ? {
                    borderColor: 'var(--ps-danger)',
                    color: 'var(--ps-danger)',
                  }
                : undefined
            }
          >
            {actionLabel}
          </button>
        )}
      </div>
    </motion.div>
  );
}
