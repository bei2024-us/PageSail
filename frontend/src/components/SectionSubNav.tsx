import type { ReactNode } from 'react';
import { motion } from 'motion/react';
import type { AppView } from '../lib/navigation';

export interface SectionTabItem {
  view: AppView;
  label: string;
}

export function SectionSubNav({
  eyebrow,
  title,
  description,
  tabs,
  activeView,
  onNavigate,
  actions,
}: {
  eyebrow: string;
  title: string;
  description?: string;
  tabs: SectionTabItem[];
  activeView: AppView;
  onNavigate: (view: AppView) => void;
  actions?: ReactNode;
}) {
  return (
    <header
      className="border-b px-4 pt-5 sm:px-6 lg:px-8"
      style={{
        backgroundColor: 'var(--ps-bg)',
        borderColor: 'var(--ps-border)',
      }}
    >
      <div className="mx-auto max-w-6xl">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div className="min-w-0">
            <p
              className="text-[11px] font-medium uppercase tracking-[0.18em]"
              style={{ color: 'var(--ps-ink-muted)' }}
            >
              {eyebrow}
            </p>
            <h1
              className="font-display mt-1 text-2xl font-semibold tracking-tight sm:text-[26px]"
              style={{ color: 'var(--ps-ink)' }}
            >
              {title}
            </h1>
            {description && (
              <p
                className="mt-1 text-sm"
                style={{ color: 'var(--ps-ink-secondary)' }}
              >
                {description}
              </p>
            )}
          </div>
          {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
        </div>
        {tabs.length > 0 && (
          <nav className="ps-tab-bar no-scrollbar mt-4 overflow-x-auto" aria-label={title}>
            {tabs.map((tab) => {
              const active = activeView === tab.view;
              return (
                <button
                  key={tab.view}
                  type="button"
                  data-active={active}
                  aria-current={active ? 'page' : undefined}
                  onClick={() => onNavigate(tab.view)}
                  className="ps-tab ps-tab-animated"
                >
                  {tab.label}
                  {active && (
                    <motion.span
                      layoutId="section-subnav-indicator"
                      aria-hidden="true"
                      transition={{ type: 'spring', stiffness: 460, damping: 36 }}
                      className="pointer-events-none absolute inset-x-0 -bottom-px h-[2px] rounded-t-sm"
                      style={{ backgroundColor: 'var(--ps-accent)' }}
                    />
                  )}
                </button>
              );
            })}
          </nav>
        )}
      </div>
    </header>
  );
}

export const EXPLORE_TABS: SectionTabItem[] = [
  { view: 'tree', label: '知识图谱' },
  { view: 'archive', label: '思想织锦' },
];

export const RESOURCE_TABS: SectionTabItem[] = [
  { view: 'resources', label: '存储与本地模型' },
  { view: 'restore', label: '向量恢复中心' },
  { view: 'audio-resources', label: '音频缓存' },
];
