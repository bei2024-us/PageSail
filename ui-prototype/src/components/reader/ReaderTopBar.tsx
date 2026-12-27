import {
  AlertTriangle,
  ArrowLeft,
  Columns2,
  Eye,
  FileText,
  Headphones,
  ListTree,
  PanelRight,
  PenTool,
  Sparkles,
} from 'lucide-react';
import { usePrototypeStore } from '../../store/usePrototypeStore';
import type { ReaderViewMode } from '../../types/models';
import { cn } from '../../utils/cn';
import { MathText } from '../common/MathText';

export function ReaderTopBar() {
  const {
    activeDoc,
    navigate,
    readingMode,
    setReadingMode,
    readerViewMode,
    setReaderViewMode,
    structureRailOpen,
    setStructureRailOpen,
    inspectorOpen,
    setInspectorOpen,
    setInspectorTab,
    playTrack,
    tracks,
    notify,
  } = usePrototypeStore();

  const handleListen = () => {
    const matched = tracks.find((t) => t.docId === activeDoc.id) ?? tracks[0];
    playTrack(matched.id, true);
    navigate('player');
  };

  const viewOptions: { id: ReaderViewMode; label: string; icon: typeof FileText; show: boolean }[] = [
    { id: 'reading', label: '精读', icon: FileText, show: true },
    { id: 'dual-pane', label: '双栏原页', icon: Columns2, show: Boolean(activeDoc.hasPdfDualPane) },
    { id: 'handwritten', label: '手写卡', icon: PenTool, show: Boolean(activeDoc.handwrittenCard) },
  ];

  return (
    <header className="sticky top-0 z-30 h-14 px-3 sm:px-4 flex items-center justify-between gap-2 bg-[var(--ps-bg)] border-b border-[var(--ps-border)]">
      {/* Left: Back + Structure toggle + Title */}
      <div className="flex items-center gap-1.5 min-w-0 flex-1">
        <button
          type="button"
          onClick={() => navigate('home')}
          aria-label="返回书架"
          className="grid place-items-center w-9 h-9 rounded-lg text-[var(--ps-ink-secondary)] hover:bg-[var(--ps-surface-tint)] hover:text-[var(--ps-ink)] shrink-0"
        >
          <ArrowLeft className="w-[18px] h-[18px]" />
        </button>

        <button
          type="button"
          onClick={() => setStructureRailOpen(!structureRailOpen)}
          aria-label="切换目录与折叠大纲"
          aria-pressed={structureRailOpen}
          className={cn(
            'hidden md:grid place-items-center w-9 h-9 rounded-lg shrink-0 transition-colors',
            structureRailOpen
              ? 'bg-[var(--ps-accent-soft)] text-[var(--ps-accent)]'
              : 'text-[var(--ps-ink-secondary)] hover:bg-[var(--ps-surface-tint)]',
          )}
        >
          <ListTree className="w-[17px] h-[17px]" />
        </button>

        <div className="flex items-center gap-2 min-w-0 ml-1">
          <h1 className="text-[14.5px] font-medium truncate text-[var(--ps-ink)]">
            <MathText text={activeDoc.title} inline />
          </h1>
          {activeDoc.indexability !== 'green' && (
            <span
              className="hidden sm:inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-[var(--ps-warn-soft)] text-[var(--ps-warn)] shrink-0 whitespace-nowrap"
              title={activeDoc.indexabilityReason}
            >
              <AlertTriangle className="w-3 h-3" />
              低可索引
            </span>
          )}
        </div>
      </div>

      {/* Right: Unified concise mode controls */}
      <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
        {/* Reading Mode: Immersive vs Sky */}
        <div
          role="group"
          aria-label="阅读模式"
          className="flex items-center p-0.5 rounded-full bg-[var(--ps-bg-subtle)] border border-[var(--ps-border)]"
        >
          <button
            type="button"
            onClick={() => {
              setReadingMode('immersive');
              notify('已切回沉浸模式（零被动云端请求）');
            }}
            aria-pressed={readingMode === 'immersive'}
            className={cn(
              'inline-flex items-center gap-1 h-7 px-2.5 rounded-full text-[12px] font-medium transition-colors whitespace-nowrap',
              readingMode === 'immersive'
                ? 'bg-[var(--ps-surface)] text-[var(--ps-ink)] shadow-[var(--ps-shadow-sm)]'
                : 'text-[var(--ps-ink-muted)] hover:text-[var(--ps-ink)]',
            )}
          >
            <Eye className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">沉浸</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setReadingMode('sky');
              setInspectorTab('clues');
              setInspectorOpen(true);
              notify('已开启思跃模式（按需联想相关旧资料）');
            }}
            aria-pressed={readingMode === 'sky'}
            className={cn(
              'inline-flex items-center gap-1 h-7 px-2.5 rounded-full text-[12px] font-medium transition-colors whitespace-nowrap',
              readingMode === 'sky'
                ? 'bg-[var(--ps-accent)] text-[var(--ps-accent-ink)]'
                : 'text-[var(--ps-ink-muted)] hover:text-[var(--ps-ink)]',
            )}
          >
            <Sparkles className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">思跃</span>
          </button>
        </div>

        {/* View switcher (only if multiple modes apply) */}
        {viewOptions.filter((v) => v.show).length > 1 && (
          <div className="hidden md:flex items-center p-0.5 rounded-lg bg-[var(--ps-bg-subtle)] border border-[var(--ps-border)]">
            {viewOptions
              .filter((v) => v.show)
              .map((opt) => {
                const Icon = opt.icon;
                const active = readerViewMode === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setReaderViewMode(opt.id)}
                    className={cn(
                      'inline-flex items-center gap-1 h-7 px-2.5 rounded-md text-[12px] font-medium transition-colors whitespace-nowrap',
                      active
                        ? 'bg-[var(--ps-surface)] text-[var(--ps-accent)] shadow-[var(--ps-shadow-sm)]'
                        : 'text-[var(--ps-ink-muted)] hover:text-[var(--ps-ink)]',
                    )}
                  >
                    <Icon className="w-3.5 h-3.5" />
                    <span>{opt.label}</span>
                  </button>
                );
              })}
          </div>
        )}

        {/* Listen Podcast */}
        <button
          type="button"
          onClick={handleListen}
          aria-label="听伴读播客"
          title="听伴读播客"
          className="grid place-items-center w-9 h-9 rounded-lg text-[var(--ps-ink-secondary)] hover:bg-[var(--ps-surface-tint)] hover:text-[var(--ps-accent)] transition-colors"
        >
          <Headphones className="w-[17px] h-[17px]" />
        </button>

        {/* Unified Study Inspector Toggle */}
        <button
          type="button"
          onClick={() => setInspectorOpen(!inspectorOpen)}
          aria-label="打开研读辅助抽屉"
          aria-pressed={inspectorOpen}
          className={cn(
            'inline-flex items-center gap-1.5 h-9 px-2.5 rounded-lg text-[12.5px] font-medium transition-colors whitespace-nowrap',
            inspectorOpen
              ? 'bg-[var(--ps-accent-soft)] text-[var(--ps-accent)]'
              : 'text-[var(--ps-ink-secondary)] hover:bg-[var(--ps-surface-tint)]',
          )}
        >
          <PanelRight className="w-[17px] h-[17px]" />
          <span className="hidden lg:inline">研读</span>
        </button>
      </div>
    </header>
  );
}
