import type { ReactNode } from 'react';
import { cn } from '../../lib/utils';

export type SettingsSaveMode = 'instant' | 'manual';

export interface SettingsSectionCardProps {
  id?: string;
  eyebrow: string;
  title: string;
  description?: string;
  icon?: ReactNode;
  saveMode?: SettingsSaveMode;
  headerRight?: ReactNode;
  className?: string;
  children: ReactNode;
}

export function SettingsSectionCard({
  id,
  eyebrow,
  title,
  description,
  icon,
  saveMode,
  headerRight,
  className,
  children,
}: SettingsSectionCardProps) {
  return (
    <section id={id} className={cn('ps-card min-w-0 p-4 sm:p-6', className)}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <p className="text-[11px] font-medium uppercase tracking-[0.16em] text-[color:var(--ps-ink-muted)]">
            {eyebrow}
          </p>
          <div className="mt-1 flex flex-wrap items-center gap-2">
            <h2 className="font-display text-lg font-semibold text-[color:var(--ps-ink)]">
              {title}
            </h2>
            {saveMode === 'instant' && (
              <span className="ps-tag bg-[var(--ps-bg-subtle)] text-[color:var(--ps-ink-secondary)]">
                即时生效
              </span>
            )}
            {saveMode === 'manual' && (
              <span className="ps-tag bg-[var(--ps-warm-soft)] text-[color:var(--ps-warm-ink)]">
                需点击保存
              </span>
            )}
          </div>
          {description && (
            <p className="mt-1 text-sm leading-6 text-[color:var(--ps-ink-secondary)]">
              {description}
            </p>
          )}
        </div>

        {(headerRight || icon) && (
          <div className="flex shrink-0 items-center gap-2.5">
            {headerRight}
            {icon && (
              <div className="grid size-10 shrink-0 place-items-center rounded-[var(--ps-radius-control)] bg-[var(--ps-accent-soft)] text-[color:var(--ps-accent)]">
                {icon}
              </div>
            )}
          </div>
        )}
      </div>

      <div className="mt-5">{children}</div>
    </section>
  );
}
