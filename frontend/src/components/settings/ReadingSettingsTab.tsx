import { useCallback, useMemo, useState } from 'react';
import { BookOpen, RotateCcw, Type } from 'lucide-react';
import { FontPackManagerCard } from '../FontPackManagerCard';
import {
  LATIN_FONT_OPTIONS,
  getAllFontPackDefinitions,
  loadActiveFontPackId,
  loadActiveLatinFontId,
} from '../../lib/fontPacks';
import {
  FONT_SIZE_MAX,
  FONT_SIZE_MIN,
  LINE_HEIGHT_OPTIONS,
  resolveParagraphSpacingClass,
  resolveReadingWidthClass,
  type ParagraphSpacing,
  type ReadingPreferences,
  type ReadingWidth,
} from '../../lib/readingPreferences';
import { cn } from '../../lib/utils';
import { SettingsSectionCard } from './SettingsSectionCard';

export interface ReadingSettingsTabProps {
  readingPreferences: ReadingPreferences;
  updateReadingPreferences: (patch: Partial<ReadingPreferences>) => void;
  resetReadingPreferences: () => void;
  onOpenResources?: () => void;
}

export function ReadingSettingsTab({
  readingPreferences,
  updateReadingPreferences,
  resetReadingPreferences,
  onOpenResources,
}: ReadingSettingsTabProps) {
  const [fontVersion, setFontVersion] = useState(0);

  const handleFontChange = useCallback(() => {
    setFontVersion((v) => v + 1);
  }, []);

  const activeFonts = useMemo(() => {
    // Re-read active font choices whenever FontPackManagerCard reports a change.
    void fontVersion;
    const activePackId = loadActiveFontPackId();
    const activePack = getAllFontPackDefinitions().find((p) => p.id === activePackId);
    const activeLatinId = loadActiveLatinFontId();
    const activeLatin = LATIN_FONT_OPTIONS.find((opt) => opt.id === activeLatinId);
    return {
      packName: activePack?.name ?? '思源宋体 + Inter（默认）',
      latinLabel: activeLatin?.label ?? 'Times New Roman / Tinos',
    };
  }, [fontVersion]);

  const segmentClass = (active: boolean) =>
    cn(
      'min-h-10 flex-1 px-2 text-xs font-medium tabular-nums focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ps-accent)]',
      active ? 'ps-btn-primary' : 'ps-btn-ghost',
    );
  const segmentGroupClass =
    'flex gap-1 rounded-[var(--ps-radius-control)] bg-[var(--ps-bg-subtle)] p-1';

  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(340px,420px)] lg:items-start">
      <div className="order-last min-w-0 space-y-6 lg:order-first">
        <SettingsSectionCard
          eyebrow="Typography"
          title="阅读与展示字体"
          description="作用于阅读页正文；部分楷书与本机导入字体也会同步应用于全站展示标题。"
          saveMode="instant"
          icon={<Type className="h-5 w-5" />}
        >
          <FontPackManagerCard
            mode="settings"
            onFontChange={handleFontChange}
            onOpenResources={onOpenResources}
          />
        </SettingsSectionCard>

        <SettingsSectionCard
          eyebrow="Reading Layout"
          title="版面与排版参数"
          description="字号、行距、段落密度与阅读宽度仅保存在本机并对所有文章生效。"
          saveMode="instant"
          icon={<BookOpen className="h-5 w-5" />}
        >
          <div className="reading-controls space-y-5">
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <label
                  htmlFor="reading-font-size-slider"
                  className="text-sm font-medium text-[color:var(--ps-ink-secondary)]"
                >
                  字号
                </label>
                <span className="text-xs font-medium tabular-nums text-[color:var(--ps-ink-muted)]">
                  {readingPreferences.fontSize}px
                </span>
              </div>
              <div className="flex items-center gap-3">
                <span className="text-sm text-[color:var(--ps-ink-muted)]" aria-hidden="true">
                  A
                </span>
                <input
                  id="reading-font-size-slider"
                  type="range"
                  min={FONT_SIZE_MIN}
                  max={FONT_SIZE_MAX}
                  value={readingPreferences.fontSize}
                  onChange={(event) =>
                    updateReadingPreferences({ fontSize: Number(event.target.value) })
                  }
                  aria-valuetext={`${readingPreferences.fontSize}px`}
                  className="min-h-10 min-w-0 flex-1 cursor-pointer accent-[var(--ps-accent)]"
                />
                <span className="text-lg text-[color:var(--ps-ink-muted)]" aria-hidden="true">
                  A
                </span>
              </div>
            </div>

            <div className="space-y-2">
              <span className="text-sm font-medium text-[color:var(--ps-ink-secondary)]">
                行距
              </span>
              <div role="group" aria-label="行距" className={segmentGroupClass}>
                {LINE_HEIGHT_OPTIONS.map((option, index) => (
                  <button
                    key={option}
                    type="button"
                    onClick={() => updateReadingPreferences({ lineHeight: option })}
                    aria-pressed={readingPreferences.lineHeight === option}
                    className={segmentClass(readingPreferences.lineHeight === option)}
                  >
                    {['紧凑', '标准', '宽松'][index]}（{option}）
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-2">
              <span className="text-sm font-medium text-[color:var(--ps-ink-secondary)]">
                段落密度
              </span>
              <div role="group" aria-label="段落密度" className={segmentGroupClass}>
                {(['compact', 'standard', 'relaxed'] as ParagraphSpacing[]).map((option, index) => (
                  <button
                    key={option}
                    type="button"
                    onClick={() => updateReadingPreferences({ paragraphSpacing: option })}
                    aria-pressed={readingPreferences.paragraphSpacing === option}
                    className={segmentClass(readingPreferences.paragraphSpacing === option)}
                  >
                    {['紧凑', '标准', '宽松'][index]}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-2">
              <span className="text-sm font-medium text-[color:var(--ps-ink-secondary)]">
                阅读宽度
              </span>
              <div role="group" aria-label="阅读宽度" className={segmentGroupClass}>
                {(['standard', 'wide'] as ReadingWidth[]).map((option, index) => (
                  <button
                    key={option}
                    type="button"
                    onClick={() => updateReadingPreferences({ readingWidth: option })}
                    aria-pressed={readingPreferences.readingWidth === option}
                    className={segmentClass(readingPreferences.readingWidth === option)}
                  >
                    {['标准', '加宽'][index]}
                  </button>
                ))}
              </div>
            </div>

            <div className="pt-1">
              <button
                type="button"
                onClick={resetReadingPreferences}
                className="ps-btn-secondary min-h-10 px-4 py-2 text-xs"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                恢复默认排版
              </button>
            </div>
          </div>
        </SettingsSectionCard>
      </div>

      <aside
        aria-label="排版实时预览"
        className="order-first min-w-0 lg:order-last lg:sticky lg:top-6"
      >
        <section className="ps-card overflow-hidden p-4 sm:p-5">
          <div className="flex flex-wrap items-start justify-between gap-2 border-b border-[var(--ps-border)] pb-3">
            <div className="min-w-0">
              <p className="text-[11px] font-medium uppercase tracking-[0.16em] text-[color:var(--ps-ink-muted)]">
                Live Preview
              </p>
              <h2 className="mt-0.5 font-display text-base font-semibold text-[color:var(--ps-ink)]">
                实时排版预览
              </h2>
            </div>
            <span className="ps-tag bg-[var(--ps-bg-subtle)] text-[color:var(--ps-ink-secondary)] tabular-nums">
              {readingPreferences.fontSize}px · 行距 {readingPreferences.lineHeight} ·{' '}
              {readingPreferences.readingWidth === 'wide' ? '加宽' : '标准'}
            </span>
          </div>

          <div className="mt-3 flex flex-wrap gap-x-3 gap-y-1 text-[11.5px] text-[color:var(--ps-ink-muted)]">
            <span className="truncate">中文字体：{activeFonts.packName}</span>
            <span className="truncate">英文：{activeFonts.latinLabel}</span>
          </div>

          <div className="mt-3 overflow-x-auto rounded-[var(--ps-radius-panel)] border border-[var(--ps-border)] bg-[var(--ps-bg)] px-4 py-5">
            <div
              className={cn(
                'mx-auto transition-[max-width,width] duration-200',
                resolveReadingWidthClass(readingPreferences.readingWidth),
                readingPreferences.readingWidth === 'standard' ? 'w-[88%]' : 'w-full',
              )}
            >
              <h3 className="font-display mb-3 text-lg font-semibold leading-snug text-[color:var(--ps-ink)]">
                页航精读 · Trace2Skill
              </h3>
              <div
                className={cn(
                  'ps-reader-body tracking-[0.02em] text-[color:var(--ps-ink-secondary)] transition-all',
                  resolveParagraphSpacingClass(readingPreferences.paragraphSpacing),
                )}
                style={{
                  fontSize: `${readingPreferences.fontSize}px`,
                  lineHeight: readingPreferences.lineHeight,
                }}
              >
                <p>阅读像沿着一条安静的小径前行，合适的留白让思绪有停驻的地方。</p>
                <p>
                  Efficient memory systems like Agentic Memory preserve context across long
                  sessions without losing clarity.
                </p>
                <p className="hidden lg:block">
                  切换字体包、段落密度或阅读宽度，这里会实时按阅读页的同一规则呈现。
                </p>
              </div>
            </div>
          </div>
        </section>
      </aside>
    </div>
  );
}
