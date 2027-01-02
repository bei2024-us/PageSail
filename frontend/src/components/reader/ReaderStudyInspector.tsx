import type { ReactNode } from 'react';
import { Moon, Sun, X } from 'lucide-react';
import { cn } from '../../lib/utils';
import type { ReadingMode } from '../../lib/readerRagLocalFirst';
import type { ParagraphSpacing, ReadingWidth } from '../../lib/readingPreferences';

export type InspectorTab = 'clues' | 'qa' | 'tools';

type ReaderStudyInspectorProps = {
  open: boolean;
  onClose: () => void;
  activeTab: InspectorTab;
  onTabChange: (tab: InspectorTab) => void;
  readingMode: ReadingMode;
  lockedImmersive: boolean;
  onChangeReadingMode: (mode: ReadingMode) => void;
  cluesContent: ReactNode;
  qaContent: ReactNode;
  translationContent: ReactNode;
  explorationContent?: ReactNode;
  isDarkMode: boolean;
  onToggleTheme: () => void;
  fontSize: number;
  fontSizeMin: number;
  fontSizeMax: number;
  onFontSizeChange: (size: number) => void;
  lineHeight: number;
  lineHeightOptions: readonly number[];
  onLineHeightChange: (lh: number) => void;
  paragraphSpacing: ParagraphSpacing;
  onParagraphSpacingChange: (spacing: ParagraphSpacing) => void;
  readingWidth: ReadingWidth;
  onReadingWidthChange: (width: ReadingWidth) => void;
  documentPurpose?: 'study' | 'record';
  purposeSaving?: boolean;
  onChangeDocumentPurpose?: (purpose: 'study' | 'record') => void;
  onOpenTerminology?: () => void;
};

export function ReaderStudyInspector({
  open,
  onClose,
  activeTab,
  onTabChange,
  readingMode,
  lockedImmersive,
  onChangeReadingMode,
  cluesContent,
  qaContent,
  translationContent,
  explorationContent,
  isDarkMode,
  onToggleTheme,
  fontSize,
  fontSizeMin,
  fontSizeMax,
  onFontSizeChange,
  lineHeight,
  lineHeightOptions,
  onLineHeightChange,
  paragraphSpacing,
  onParagraphSpacingChange,
  readingWidth,
  onReadingWidthChange,
  documentPurpose,
  purposeSaving,
  onChangeDocumentPurpose,
  onOpenTerminology,
}: ReaderStudyInspectorProps) {
  if (!open) return null;

  return (
    <>
      {/* Mobile backdrop */}
      <button
        type="button"
        aria-label="关闭研读面板"
        onClick={onClose}
        className="lg:hidden fixed inset-0 z-40 bg-black/35"
      />
      <aside
        aria-label="研读辅助抽屉"
        className="fixed inset-x-0 bottom-0 h-[76dvh] lg:static lg:h-[calc(100dvh-56px)] lg:w-[376px] lg:sticky lg:top-14 z-50 flex flex-col shrink-0 bg-[var(--ps-surface)] border-t lg:border-t-0 lg:border-l border-[var(--ps-border)] rounded-t-[20px] lg:rounded-none overflow-hidden"
      >
        {/* Header & Unified 3 Editorial Underline Tabs */}
        <div className="px-4 pt-3 border-b border-[var(--ps-border)] space-y-2 shrink-0">
          <div className="flex items-center justify-between">
            <h2 className="text-[14.5px] font-semibold text-[var(--ps-ink)]">研读辅助</h2>
            <button
              type="button"
              onClick={onClose}
              aria-label="收起研读辅助"
              className="ps-btn-ghost w-8 h-8 p-0"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
          <div className="flex items-center gap-5" role="tablist" aria-label="研读辅助视图">
            {(
              [
                ['clues', '思跃联想'],
                ['qa', '问答'],
                ['tools', '译文与工具'],
              ] as [InspectorTab, string][]
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={activeTab === id}
                data-active={activeTab === id}
                onClick={() => onTabChange(id)}
                className="ps-tab"
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 min-h-0 overflow-y-auto p-4 space-y-4 text-[13.5px] flex flex-col">
          {activeTab === 'clues' && (
            <div className="space-y-4">
              <div className="flex items-center justify-between gap-2 px-3 py-2.5 rounded-[10px] bg-[var(--ps-bg-subtle)] text-[12.5px]">
                <span className="text-[var(--ps-ink-secondary)]">
                  {readingMode === 'sky' ? '思跃模式 · 随读随现相关笔记与文章' : '沉浸模式 · 专注阅读，不主动打扰'}
                </span>
                {!lockedImmersive && (
                  <button
                    type="button"
                    onClick={() => onChangeReadingMode(readingMode === 'sky' ? 'immersive' : 'sky')}
                    className="text-[var(--ps-accent)] font-medium shrink-0"
                  >
                    {readingMode === 'sky' ? '切回沉浸' : '开启思跃'}
                  </button>
                )}
              </div>
              {cluesContent}
              {explorationContent}
            </div>
          )}

          {activeTab === 'qa' && (
            <div className="flex-1 min-h-0 flex flex-col gap-3">
              {qaContent}
            </div>
          )}

          {activeTab === 'tools' && (
            <div className="space-y-5">
              {/* Progressive Translation Bar */}
              {translationContent}

              {/* Document Purpose */}
              {documentPurpose && onChangeDocumentPurpose && (
                <div className="space-y-2 pt-3 border-t border-[var(--ps-border)]">
                  <span className="text-[12px] font-medium text-[var(--ps-ink-muted)]">资料用途</span>
                  <div className="grid grid-cols-2 gap-1.5 rounded-[10px] bg-[var(--ps-bg-subtle)] p-1">
                    {(['study', 'record'] as const).map((purpose) => {
                      const active = documentPurpose === purpose;
                      return (
                        <button
                          key={purpose}
                          type="button"
                          disabled={purposeSaving}
                          aria-pressed={active}
                          onClick={() => {
                            if (!active) onChangeDocumentPurpose(purpose);
                          }}
                          className={cn(
                            'rounded-[7px] py-1.5 text-[12.5px] font-medium transition-colors disabled:opacity-50',
                            active
                              ? 'bg-[var(--ps-surface)] text-[var(--ps-ink)] shadow-[var(--ps-shadow-sm)]'
                              : 'text-[var(--ps-ink-secondary)] hover:text-[var(--ps-ink)]',
                          )}
                        >
                          {purpose === 'study' ? '学习主材料' : '参考记录'}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Typography & Appearance */}
              <div className="space-y-4 pt-3 border-t border-[var(--ps-border)]">
                <div className="flex items-center justify-between">
                  <span className="text-[12.5px] font-medium text-[var(--ps-ink-secondary)]">外观主题</span>
                  <button
                    type="button"
                    onClick={onToggleTheme}
                    className="ps-btn-secondary h-7.5 px-3 text-[12px]"
                  >
                    {isDarkMode ? <Moon className="w-3.5 h-3.5" /> : <Sun className="w-3.5 h-3.5" />}
                    <span>{isDarkMode ? '深色' : '浅色'}</span>
                  </button>
                </div>

                <div className="space-y-2">
                  <div className="flex justify-between items-center">
                    <span className="text-[12.5px] font-medium text-[var(--ps-ink-secondary)]">正文字号</span>
                    <span className="text-[12px] tabular-nums text-[var(--ps-ink-muted)]">{fontSize}px</span>
                  </div>
                  <div className="flex items-center gap-3">
                    <span className="text-xs text-[var(--ps-ink-muted)]">A</span>
                    <input
                      type="range"
                      min={fontSizeMin}
                      max={fontSizeMax}
                      value={fontSize}
                      onChange={(e) => onFontSizeChange(Number(e.target.value))}
                      className="flex-1 h-1.5 rounded-lg appearance-none cursor-pointer accent-[var(--ps-accent)] bg-[var(--ps-border-strong)]"
                    />
                    <span className="text-base text-[var(--ps-ink-muted)]">A</span>
                  </div>
                </div>

                <div className="space-y-1.5">
                  <span className="text-[12.5px] font-medium text-[var(--ps-ink-secondary)]">行距</span>
                  <div className="grid grid-cols-3 gap-0.5 rounded-lg border border-[var(--ps-border)] bg-[var(--ps-bg-subtle)] p-0.5">
                    {lineHeightOptions.map((option, index) => (
                      <button
                        key={option}
                        type="button"
                        onClick={() => onLineHeightChange(option)}
                        className={cn(
                          'rounded-[6px] py-1.5 text-[12px] font-medium transition-colors',
                          lineHeight === option
                            ? 'bg-[var(--ps-surface)] text-[var(--ps-accent)] shadow-[var(--ps-shadow-sm)]'
                            : 'text-[var(--ps-ink-muted)]',
                        )}
                      >
                        {['紧凑', '标准', '宽松'][index]}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="space-y-1.5">
                  <span className="text-[12.5px] font-medium text-[var(--ps-ink-secondary)]">段落密度</span>
                  <div className="grid grid-cols-3 gap-0.5 rounded-lg border border-[var(--ps-border)] bg-[var(--ps-bg-subtle)] p-0.5">
                    {(['compact', 'standard', 'relaxed'] as ParagraphSpacing[]).map((option, index) => (
                      <button
                        key={option}
                        type="button"
                        onClick={() => onParagraphSpacingChange(option)}
                        className={cn(
                          'rounded-[6px] py-1.5 text-[12px] font-medium transition-colors',
                          paragraphSpacing === option
                            ? 'bg-[var(--ps-surface)] text-[var(--ps-accent)] shadow-[var(--ps-shadow-sm)]'
                            : 'text-[var(--ps-ink-muted)]',
                        )}
                      >
                        {['紧凑', '标准', '宽松'][index]}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="space-y-1.5">
                  <span className="text-[12.5px] font-medium text-[var(--ps-ink-secondary)]">栏宽</span>
                  <div className="grid grid-cols-3 gap-0.5 rounded-lg border border-[var(--ps-border)] bg-[var(--ps-bg-subtle)] p-0.5">
                    {(['narrow', 'medium', 'wide'] as ReadingWidth[]).map((option, index) => (
                      <button
                        key={option}
                        type="button"
                        onClick={() => onReadingWidthChange(option)}
                        className={cn(
                          'rounded-[6px] py-1.5 text-[12px] font-medium transition-colors',
                          readingWidth === option
                            ? 'bg-[var(--ps-surface)] text-[var(--ps-accent)] shadow-[var(--ps-shadow-sm)]'
                            : 'text-[var(--ps-ink-muted)]',
                        )}
                      >
                        {['窄栏', '标准', '宽栏'][index]}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              {onOpenTerminology && (
                <div className="pt-3 border-t border-[var(--ps-border)]">
                  <button
                    type="button"
                    onClick={onOpenTerminology}
                    className="ps-btn-secondary w-full h-9 text-[13px]"
                  >
                    管理本机术语库
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      </aside>
    </>
  );
}
