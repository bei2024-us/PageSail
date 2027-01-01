import { ArrowRight, Check, Moon, Sun, Type } from 'lucide-react';
import {
  AESTHETIC_PRESETS,
  getArtworkPath,
  type AestheticId,
} from '../../lib/aestheticPreferences';
import { cn } from '../../lib/utils';
import { SettingsSectionCard } from './SettingsSectionCard';

export interface AppearanceSettingsTabProps {
  theme: 'light' | 'dark';
  toggleTheme: () => void;
  aesthetic: AestheticId;
  setAesthetic: (id: AestheticId) => void;
  onGoToReadingFonts: () => void;
}

export function AppearanceSettingsTab({
  theme,
  toggleTheme,
  aesthetic,
  setAesthetic,
  onGoToReadingFonts,
}: AppearanceSettingsTabProps) {
  const isDarkMode = theme === 'dark';

  const modeSwitch = (
    <div
      role="group"
      aria-label="明暗模式"
      className="flex gap-1 rounded-[var(--ps-radius-control)] bg-[var(--ps-bg-subtle)] p-1"
    >
      <button
        type="button"
        aria-pressed={!isDarkMode}
        onClick={() => isDarkMode && toggleTheme()}
        className={cn(
          'min-h-10 min-w-20 flex-1 text-xs font-medium tabular-nums focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ps-accent)]',
          !isDarkMode ? 'ps-btn-primary' : 'ps-btn-ghost',
        )}
      >
        <Sun size={15} />
        浅色
      </button>
      <button
        type="button"
        aria-pressed={isDarkMode}
        onClick={() => !isDarkMode && toggleTheme()}
        className={cn(
          'min-h-10 min-w-20 flex-1 text-xs font-medium tabular-nums focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ps-accent)]',
          isDarkMode ? 'ps-btn-primary' : 'ps-btn-ghost',
        )}
      >
        <Moon size={15} />
        深色
      </button>
    </div>
  );

  return (
    <div className="space-y-5">
      <SettingsSectionCard
        eyebrow="Appearance"
        title="外观与主题风格"
        description="内置 8 套主题均支持浅色 / 深色双模式与独立场景插画。"
        saveMode="instant"
        headerRight={modeSwitch}
      >
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {AESTHETIC_PRESETS.map(({ id, name, enName, desc, swatches }) => {
            const active = aesthetic === id;
            return (
              <button
                key={id}
                type="button"
                aria-pressed={active}
                onClick={() => setAesthetic(id)}
                className={cn(
                  'flex flex-col rounded-[var(--ps-radius-panel)] border p-3 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ps-accent)]',
                  active
                    ? 'border-[var(--ps-accent)] bg-[var(--ps-accent-soft)]'
                    : 'border-[var(--ps-border)] bg-[var(--ps-surface)] hover:border-[var(--ps-border-strong)] hover:bg-[var(--ps-surface-tint)]',
                )}
              >
                <span className="relative mb-3 block h-20 w-full overflow-hidden rounded-[var(--ps-radius-control)] border border-[var(--ps-border)]">
                  <img
                    src={getArtworkPath(id, 'heroBanner')}
                    alt=""
                    loading="lazy"
                    className="ps-artwork-adaptive size-full object-cover object-right"
                  />
                  {active && (
                    <span
                      aria-hidden="true"
                      className="absolute right-2 top-2 grid size-6 place-items-center rounded-full bg-[var(--ps-accent)] text-[color:var(--ps-accent-ink)] shadow-sm"
                    >
                      <Check size={14} />
                    </span>
                  )}
                </span>
                <span aria-hidden="true" className="mb-2 flex items-center gap-1.5">
                  {Object.entries(swatches).map(([key, color]) => (
                    <span
                      key={key}
                      className="size-4 rounded-full border border-[var(--ps-border)]"
                      style={{ backgroundColor: color }}
                    />
                  ))}
                </span>
                <span className="font-display text-sm font-semibold text-[color:var(--ps-ink)]">
                  {name}
                </span>
                <span className="mt-0.5 text-[11px] text-[color:var(--ps-ink-muted)]">
                  {enName}
                </span>
                <span className="mt-1.5 text-xs leading-5 text-[color:var(--ps-ink-secondary)]">
                  {desc}
                </span>
              </button>
            );
          })}
        </div>
      </SettingsSectionCard>

      <div className="ps-card-subtle flex flex-wrap items-center justify-between gap-3 px-4 py-3.5">
        <div className="flex min-w-0 items-center gap-3">
          <div className="grid size-9 shrink-0 place-items-center rounded-[var(--ps-radius-control)] bg-[var(--ps-accent-soft)] text-[color:var(--ps-accent)]">
            <Type className="h-4 w-4" />
          </div>
          <p className="text-xs leading-5 text-[color:var(--ps-ink-secondary)]">
            阅读正文与全站展示标题的字体搭配（含离线字体包与本机导入）已统一整合至「阅读」标签页，切换时可实时预览效果。
          </p>
        </div>
        <button
          type="button"
          onClick={onGoToReadingFonts}
          className="ps-btn-secondary min-h-10 shrink-0 px-3.5 text-xs"
        >
          前往「阅读」调整字体
          <ArrowRight className="h-3.5 w-3.5" />
        </button>
      </div>
    </div>
  );
}
