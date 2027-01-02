import {
  AlertTriangle,
  ChevronLeft,
  Compass,
  Eye,
  FileText,
  Headphones,
  PanelLeft,
  PanelRight,
  Columns2,
  BookOpen,
} from 'lucide-react';
import { MathRichText } from '../MathRichText';
import { cn } from '../../lib/utils';
import type { ReaderLayoutMode } from '../../lib/dualPaneMapping';
import type { ReadingMode } from '../../lib/readerRagLocalFirst';

type ReaderTopBarProps = {
  title: string;
  onBack: () => void;
  structureRailOpen: boolean;
  onToggleStructureRail: () => void;
  hasOutlineOrFold: boolean;
  lowIndexable: boolean;
  lowIndexableLabel?: string;
  readingMode: ReadingMode;
  lockedImmersive: boolean;
  onChangeReadingMode: (mode: ReadingMode) => void;
  hasPdfDualPane: boolean;
  layoutMode: ReaderLayoutMode;
  onChangeLayoutMode: (mode: ReaderLayoutMode) => void;
  onOpenPodcast: () => void;
  inspectorOpen: boolean;
  onToggleInspector: () => void;
};

export function ReaderTopBar({
  title,
  onBack,
  structureRailOpen,
  onToggleStructureRail,
  hasOutlineOrFold,
  lowIndexable,
  lowIndexableLabel = '暂不参与搜索',
  readingMode,
  lockedImmersive,
  onChangeReadingMode,
  hasPdfDualPane,
  layoutMode,
  onChangeLayoutMode,
  onOpenPodcast,
  inspectorOpen,
  onToggleInspector,
}: ReaderTopBarProps) {
  const viewOptions: { id: ReaderLayoutMode; label: string; icon: typeof BookOpen }[] = [
    { id: 'markdown', label: '精读', icon: BookOpen },
    { id: 'split', label: '双栏', icon: Columns2 },
    { id: 'original_pdf', label: '原页', icon: FileText },
  ];

  return (
    <header className="sticky top-0 z-40 h-14 px-2.5 sm:px-4 flex items-center justify-between gap-2 bg-[var(--ps-surface)]/95 backdrop-blur-sm border-b border-[var(--ps-border)] pt-[env(safe-area-inset-top)]">
      {/* Left: Back + Structure Rail toggle + Title */}
      <div className="flex items-center gap-1.5 sm:gap-2 min-w-0">
        <button
          type="button"
          onClick={onBack}
          aria-label="返回"
          className="ps-btn-ghost h-9 px-2 text-[13.5px] font-medium shrink-0"
        >
          <ChevronLeft className="w-4 h-4" />
          <span className="hidden sm:inline">返回</span>
        </button>

        {hasOutlineOrFold && (
          <button
            type="button"
            onClick={onToggleStructureRail}
            aria-label="切换结构大纲栏"
            aria-pressed={structureRailOpen}
            className={cn(
              'grid place-items-center w-9 h-9 rounded-[7px] shrink-0 transition-colors',
              structureRailOpen
                ? 'bg-[var(--ps-surface-tint)] text-[var(--ps-ink)]'
                : 'text-[var(--ps-ink-muted)] hover:bg-[var(--ps-surface-tint)] hover:text-[var(--ps-ink)]',
            )}
          >
            <PanelLeft className="w-[17px] h-[17px]" />
          </button>
        )}

        <div className="flex items-center gap-2 min-w-0 pl-1">
          <span
            className="text-[14px] font-medium text-[var(--ps-ink)] truncate max-w-[140px] sm:max-w-[260px] lg:max-w-[320px]"
            title={title}
          >
            <MathRichText text={title} inline compact />
          </span>
          {lowIndexable && (
            <span className="hidden sm:inline-flex items-center gap-1 ps-tag bg-[var(--ps-warn-soft)] text-[var(--ps-warn)] shrink-0">
              <AlertTriangle className="w-3 h-3" />
              {lowIndexableLabel}
            </span>
          )}
        </div>
      </div>

      {/* Right: Unified flat editorial toolbar controls */}
      <div className="flex items-center gap-1 sm:gap-1.5 shrink-0">
        {/* Reading Mode: Immersive vs Sky */}
        <div role="group" aria-label="阅读模式" className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => onChangeReadingMode('immersive')}
            aria-pressed={readingMode === 'immersive'}
            className={cn(
              'h-8 px-2.5 rounded-[7px] text-[12.5px] font-medium whitespace-nowrap transition-colors inline-flex items-center gap-1.5',
              readingMode === 'immersive'
                ? 'bg-[var(--ps-surface)] border border-[var(--ps-border-strong)] text-[var(--ps-ink)] shadow-[0_1px_1px_rgba(28,33,36,0.05)]'
                : 'text-[var(--ps-ink-muted)] hover:bg-[var(--ps-surface-tint)] hover:text-[var(--ps-ink)]',
            )}
          >
            <Eye className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">沉浸</span>
          </button>
          <button
            type="button"
            disabled={lockedImmersive}
            title={lockedImmersive ? '当前以沉浸模式打开' : '开启思跃模式，随读随现相关笔记与文章'}
            onClick={() => onChangeReadingMode('sky')}
            aria-pressed={readingMode === 'sky'}
            className={cn(
              'h-8 px-2.5 rounded-[7px] text-[12.5px] font-medium whitespace-nowrap transition-colors inline-flex items-center gap-1.5 disabled:opacity-40',
              readingMode === 'sky'
                ? 'bg-[var(--ps-accent)] text-[var(--ps-accent-ink)] shadow-[inset_0_1px_0_rgba(255,255,255,0.16)]'
                : 'text-[var(--ps-ink-muted)] hover:bg-[var(--ps-surface-tint)] hover:text-[var(--ps-ink)]',
            )}
          >
            <Compass className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">思跃</span>
          </button>
        </div>

        {/* Dual-Pane view switcher when PDF source is available */}
        {hasPdfDualPane && (
          <>
            <span className="hidden md:block h-4 w-px bg-[var(--ps-border-strong)] mx-1" aria-hidden="true" />
            <div className="hidden md:flex items-center gap-1" role="group" aria-label="原页对照模式">
              {viewOptions.map((opt) => {
                const Icon = opt.icon;
                const active = layoutMode === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => onChangeLayoutMode(opt.id)}
                    className={cn(
                      'inline-flex items-center gap-1.5 h-8 px-2.5 rounded-[7px] text-[12.5px] font-medium transition-colors whitespace-nowrap',
                      active
                        ? 'bg-[var(--ps-surface)] border border-[var(--ps-border-strong)] text-[var(--ps-ink)] shadow-[0_1px_1px_rgba(28,33,36,0.05)]'
                        : 'text-[var(--ps-ink-muted)] hover:bg-[var(--ps-surface-tint)] hover:text-[var(--ps-ink)]',
                    )}
                  >
                    <Icon className="w-3.5 h-3.5" />
                    <span>{opt.label}</span>
                  </button>
                );
              })}
            </div>
          </>
        )}

        <span className="h-4 w-px bg-[var(--ps-border-strong)] mx-1" aria-hidden="true" />

        {/* Listen Podcast */}
        <button
          type="button"
          onClick={onOpenPodcast}
          aria-label="听文章"
          title="听伴读播客"
          className="ps-btn-ghost w-8.5 h-8.5 p-0"
        >
          <Headphones className="w-[17px] h-[17px]" />
        </button>

        {/* Unified Study Inspector Toggle */}
        <button
          type="button"
          onClick={onToggleInspector}
          aria-label="打开研读辅助抽屉"
          aria-pressed={inspectorOpen}
          className={cn(
            'inline-flex items-center gap-1.5 h-8 px-2.5 rounded-[7px] text-[12.5px] font-medium transition-colors whitespace-nowrap',
            inspectorOpen
              ? 'bg-[var(--ps-surface)] border border-[var(--ps-border-strong)] text-[var(--ps-accent)] shadow-[0_1px_1px_rgba(28,33,36,0.05)]'
              : 'ps-btn-ghost',
          )}
        >
          <PanelRight className="w-[17px] h-[17px]" />
          <span className="hidden lg:inline">研读</span>
        </button>
      </div>
    </header>
  );
}
