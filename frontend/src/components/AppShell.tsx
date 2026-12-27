import { useMemo, useState, type ReactNode } from 'react';
import { useShallow } from 'zustand/react/shallow';
import {
  BookOpen,
  Compass,
  FileText,
  Files,
  HardDrive,
  Headphones,
  Inbox,
  Info,
  Link2,
  Moon,
  PanelLeft,
  PanelLeftOpen,
  Pause,
  Play,
  Plus,
  Search,
  SlidersHorizontal,
  Sun,
} from 'lucide-react';
import { BrandMark } from './BrandMark';
import { cn } from '../lib/utils';
import type { AppView } from '../lib/navigation';
import { filterDocumentsByActiveCategory } from '../lib/document-category';
import { readHiddenDocumentIds } from '../offline/hiddenDocuments';
import { useAppStore } from '../store/useAppStore';

interface AppShellProps {
  currentView: AppView;
  onNavigate: (view: AppView) => void;
  onOpenSearch: () => void;
  onOpenCapture: () => void;
  onOpenAbout: () => void;
  onOpenReadLater: () => void;
  children: ReactNode;
}

const CATEGORIES = [
  { key: '全部', label: '全部文档', icon: BookOpen },
  { key: '文本类', label: '文本笔记', icon: FileText },
  { key: '链接类', label: '网页链接', icon: Link2 },
  { key: '文件类', label: '文件资料', icon: Files },
] as const;

const isExploreView = (view: AppView) => view === 'tree' || view === 'archive';
const isResourceView = (view: AppView) =>
  view === 'resources' || view === 'restore' || view === 'audio-resources';

export function AppShell({
  currentView,
  onNavigate,
  onOpenSearch,
  onOpenCapture,
  onOpenAbout,
  onOpenReadLater,
  children,
}: AppShellProps) {
  const [collapsed, setCollapsed] = useState(false);

  const {
    documents,
    activeCategory,
    setCategory,
    theme,
    toggleTheme,
    audioUrl,
    isPlaying,
    togglePlay,
    currentAudioKind,
    currentReadingDocument,
    currentMindSyncTheme,
    pendingUploadCount,
  } = useAppStore(
    useShallow((state) => ({
      documents: state.documents,
      activeCategory: state.activeCategory,
      setCategory: state.setCategory,
      theme: state.theme,
      toggleTheme: state.toggleTheme,
      audioUrl: state.audioUrl,
      isPlaying: state.isPlaying,
      togglePlay: state.togglePlay,
      currentAudioKind: state.currentAudioKind,
      currentReadingDocument: state.currentReadingDocument,
      currentMindSyncTheme: state.currentMindSyncTheme,
      pendingUploadCount: state.pendingUploadCount,
    })),
  );

  const categoryCounts = useMemo(() => {
    const hidden = new Set(readHiddenDocumentIds());
    const visible = documents.filter((doc) => !hidden.has(doc.id));
    const map: Record<string, number> = {};
    for (const cat of CATEGORIES) {
      map[cat.key] = filterDocumentsByActiveCategory(visible, cat.key).length;
    }
    return map;
  }, [documents]);

  // Fullscreen distraction-free views omit navigation chrome.
  if (currentView === 'reader' || currentView === 'player') {
    return <>{children}</>;
  }

  const showMiniPlayer = Boolean(audioUrl);
  const miniTitle =
    currentAudioKind === 'mind_sync'
      ? currentMindSyncTheme || '思想织锦音频'
      : currentReadingDocument?.title || '伴读播客';

  const navItems: {
    id: string;
    label: string;
    shortLabel: string;
    target: AppView;
    active: boolean;
    icon: typeof BookOpen;
  }[] = [
    {
      id: 'home',
      label: '书架',
      shortLabel: '书架',
      target: 'home',
      active: currentView === 'home',
      icon: BookOpen,
    },
    {
      id: 'explore',
      label: '知识探索',
      shortLabel: '探索',
      target: isExploreView(currentView) ? currentView : 'tree',
      active: isExploreView(currentView),
      icon: Compass,
    },
    {
      id: 'resources',
      label: '资源与模型',
      shortLabel: '资源',
      target: isResourceView(currentView) ? currentView : 'resources',
      active: isResourceView(currentView),
      icon: HardDrive,
    },
    {
      id: 'settings',
      label: '偏好设置',
      shortLabel: '设置',
      target: 'settings',
      active: currentView === 'settings',
      icon: SlidersHorizontal,
    },
  ];

  return (
    <div
      className="flex min-h-dvh w-full"
      style={{ backgroundColor: 'var(--ps-bg)', color: 'var(--ps-ink)' }}
    >
      {/* Desktop / Tablet Landscape Collapsible Rail */}
      <aside
        aria-label="主导航"
        className={cn(
          'hidden md:flex md:flex-col md:sticky md:top-0 md:h-dvh md:shrink-0 border-r transition-[width] duration-200 ease-out z-30',
          collapsed ? 'w-[68px]' : 'w-[244px]',
        )}
        style={{
          backgroundColor: 'var(--ps-surface)',
          borderColor: 'var(--ps-border)',
        }}
      >
        {/* Brand Row */}
        <div
          className={cn(
            'flex items-center h-14 border-b shrink-0',
            collapsed ? 'justify-center px-2' : 'justify-between px-4',
          )}
          style={{ borderColor: 'var(--ps-border)' }}
        >
          <button
            type="button"
            onClick={() => onNavigate('home')}
            className="flex items-center gap-2.5 min-w-0 text-left"
            title="返回书架首页"
          >
            <BrandMark size={26} />
            {!collapsed && (
              <span className="min-w-0">
                <span
                  className="font-display block text-[15px] font-semibold leading-tight tracking-tight"
                  style={{ color: 'var(--ps-ink)' }}
                >
                  页航
                </span>
                <span
                  className="block text-[10px] tracking-[0.16em] uppercase leading-tight"
                  style={{ color: 'var(--ps-ink-muted)' }}
                >
                  PageSail
                </span>
              </span>
            )}
          </button>
          {!collapsed && (
            <button
              type="button"
              onClick={() => setCollapsed(true)}
              aria-label="收起侧边栏"
              className="ps-btn-ghost p-1.5"
              title="收起侧边栏"
            >
              <PanelLeft size={16} />
            </button>
          )}
        </div>

        {/* Scrollable Rail Content */}
        <div className={cn('flex-1 overflow-y-auto py-3 space-y-4', collapsed ? 'px-2' : 'px-3')}>
          {collapsed && (
            <button
              type="button"
              onClick={() => setCollapsed(false)}
              aria-label="展开侧边栏"
              className="ps-btn-ghost w-full h-9"
              title="展开侧边栏"
            >
              <PanelLeftOpen size={17} />
            </button>
          )}

          {/* Primary Actions: Search + Capture (secondary so main hero owns primary accent) */}
          <div className="space-y-1.5">
            <button
              type="button"
              onClick={onOpenCapture}
              className={cn(
                'ps-btn-secondary w-full text-[13px]',
                collapsed ? 'h-9 px-0' : 'h-9 px-3 justify-start',
              )}
              title="采集资料"
              aria-label="采集资料"
            >
              <Plus size={15} />
              {!collapsed && <span>采集资料</span>}
              {!collapsed && pendingUploadCount > 0 && (
                <span
                  className="ps-tag ml-auto tabular-nums"
                  style={{ backgroundColor: 'var(--ps-warn-soft)', color: 'var(--ps-warn)' }}
                >
                  {pendingUploadCount}
                </span>
              )}
            </button>

            <button
              type="button"
              onClick={onOpenSearch}
              className={cn(
                'w-full flex items-center gap-2 rounded-lg border text-[13px] transition-colors',
                collapsed ? 'h-9 justify-center px-0' : 'h-9 px-3',
              )}
              style={{
                backgroundColor: 'var(--ps-bg-subtle)',
                borderColor: 'var(--ps-border)',
                color: 'var(--ps-ink-muted)',
              }}
              title="搜索资料与联想记录 (⌘K)"
              aria-label="搜索资料与联想记录"
            >
              <Search size={14} className="shrink-0" />
              {!collapsed && (
                <>
                  <span className="truncate">搜索资料</span>
                  <kbd
                    className="ml-auto font-mono-data text-[10px] px-1.5 py-0.5 rounded border"
                    style={{
                      borderColor: 'var(--ps-border-strong)',
                      backgroundColor: 'var(--ps-surface)',
                      color: 'var(--ps-ink-muted)',
                    }}
                  >
                    ⌘K
                  </kbd>
                </>
              )}
            </button>
          </div>

          {/* Primary Navigation */}
          <nav aria-label="核心视图" className="space-y-0.5">
            {!collapsed && (
              <p
                className="px-2.5 pb-1 text-[10px] font-medium uppercase tracking-[0.14em]"
                style={{ color: 'var(--ps-ink-muted)' }}
              >
                工作台
              </p>
            )}
            {navItems.map((item) => {
              const Icon = item.icon;
              return (
                <button
                  key={item.id}
                  type="button"
                  aria-current={item.active ? 'page' : undefined}
                  onClick={() => onNavigate(item.target)}
                  title={item.label}
                  className={cn(
                    'relative w-full flex items-center gap-2.5 rounded-lg text-[13px] font-medium transition-colors',
                    collapsed ? 'h-9 justify-center px-0' : 'h-9 px-2.5',
                  )}
                  style={{
                    backgroundColor: item.active ? 'var(--ps-accent-soft)' : 'transparent',
                    color: item.active ? 'var(--ps-accent)' : 'var(--ps-ink-secondary)',
                  }}
                >
                  <Icon size={16} className="shrink-0" />
                  {!collapsed && <span className="truncate">{item.label}</span>}
                </button>
              );
            })}
          </nav>

          {/* Library Category Filter */}
          {!collapsed && (
            <div className="space-y-0.5 pt-2 border-t" style={{ borderColor: 'var(--ps-border)' }}>
              <p
                className="px-2.5 pb-1 text-[10px] font-medium uppercase tracking-[0.14em]"
                style={{ color: 'var(--ps-ink-muted)' }}
              >
                资料分类
              </p>
              {CATEGORIES.map(({ key, label, icon: Icon }) => {
                const active = currentView === 'home' && activeCategory === key;
                return (
                  <button
                    key={key}
                    type="button"
                    aria-pressed={active}
                    onClick={() => {
                      setCategory(key);
                      if (currentView !== 'home') onNavigate('home');
                    }}
                    className="w-full flex items-center gap-2.5 h-8 px-2.5 rounded-lg text-[13px] transition-colors"
                    style={{
                      backgroundColor: active ? 'var(--ps-surface-tint)' : 'transparent',
                      color: active ? 'var(--ps-ink)' : 'var(--ps-ink-secondary)',
                      fontWeight: active ? 500 : 400,
                    }}
                  >
                    <Icon size={14} className="shrink-0 opacity-80" />
                    <span className="truncate">{label}</span>
                    <span
                      className="ml-auto text-[11px] tabular-nums"
                      style={{ color: 'var(--ps-ink-muted)' }}
                    >
                      {categoryCounts[key] ?? 0}
                    </span>
                  </button>
                );
              })}
            </div>
          )}

          {/* Quick Inbox Utility */}
          <div className={cn('space-y-0.5 pt-2 border-t')} style={{ borderColor: 'var(--ps-border)' }}>
            <button
              type="button"
              onClick={onOpenReadLater}
              title="本机收件箱"
              className={cn(
                'ps-btn-ghost w-full text-[13px]',
                collapsed ? 'h-9 px-0' : 'h-8 px-2.5 justify-start',
              )}
            >
              <Inbox size={15} className="shrink-0" />
              {!collapsed && <span className="truncate">本机收件箱</span>}
            </button>
            <button
              type="button"
              onClick={onOpenAbout}
              title="关于页航"
              className={cn(
                'ps-btn-ghost w-full text-[13px]',
                collapsed ? 'h-9 px-0' : 'h-8 px-2.5 justify-start',
              )}
            >
              <Info size={15} className="shrink-0" />
              {!collapsed && <span className="truncate">关于页航</span>}
            </button>
          </div>
        </div>

        {/* Footer Theme Toggle */}
        <div
          className={cn('border-t p-2.5 shrink-0', collapsed ? 'flex justify-center' : '')}
          style={{ borderColor: 'var(--ps-border)' }}
        >
          <button
            type="button"
            onClick={toggleTheme}
            aria-pressed={theme === 'dark'}
            aria-label={theme === 'dark' ? '切换浅色模式' : '切换深色模式'}
            title={theme === 'dark' ? '切换浅色模式' : '切换深色模式'}
            className={cn(
              'ps-btn-ghost text-[13px]',
              collapsed ? 'h-9 w-9 p-0' : 'h-9 w-full px-2.5 justify-between',
            )}
          >
            <span className="flex items-center gap-2">
              {theme === 'dark' ? <Moon size={15} /> : <Sun size={15} />}
              {!collapsed && <span>{theme === 'dark' ? '深色模式' : '浅色模式'}</span>}
            </span>
            {!collapsed && (
              <span
                className="text-[11px]"
                style={{ color: 'var(--ps-ink-muted)' }}
              >
                切换
              </span>
            )}
          </button>
        </div>
      </aside>

      {/* Main Content Region */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Mobile Compact Top Header */}
        <header
          className="md:hidden sticky top-0 z-30 flex items-center justify-between gap-2 px-4 h-13 border-b"
          style={{
            backgroundColor: 'var(--ps-surface)',
            borderColor: 'var(--ps-border)',
            paddingTop: 'env(safe-area-inset-top)',
          }}
        >
          <button
            type="button"
            onClick={() => onNavigate('home')}
            className="flex items-center gap-2 min-w-0"
            aria-label="页航首页"
          >
            <BrandMark size={24} />
            <span
              className="font-display text-[15px] font-semibold tracking-tight"
              style={{ color: 'var(--ps-ink)' }}
            >
              页航
            </span>
          </button>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={onOpenSearch}
              aria-label="搜索资料"
              className="ps-btn-ghost h-9 w-9 p-0"
            >
              <Search size={17} />
            </button>
            <button
              type="button"
              onClick={onOpenReadLater}
              aria-label="本机收件箱"
              className="ps-btn-ghost h-9 w-9 p-0"
            >
              <Inbox size={17} />
            </button>
            <button
              type="button"
              onClick={toggleTheme}
              aria-label={theme === 'dark' ? '切换浅色模式' : '切换深色模式'}
              className="ps-btn-ghost h-9 w-9 p-0"
            >
              {theme === 'dark' ? <Moon size={16} /> : <Sun size={16} />}
            </button>
            <button
              type="button"
              onClick={onOpenCapture}
              aria-label="采集资料"
              className="ps-btn-secondary h-8 px-2.5 text-xs ml-0.5"
            >
              <Plus size={14} />
              <span>采集</span>
            </button>
          </div>
        </header>

        {/* Scrollable Route Content */}
        <main
          className={cn(
            'flex-1 min-w-0',
            showMiniPlayer ? 'pb-32 md:pb-16' : 'pb-20 md:pb-0',
          )}
        >
          {children}
        </main>

        {/* Global Mini Audio Bar */}
        {showMiniPlayer && (
          <div
            className="fixed left-0 right-0 bottom-[calc(56px+env(safe-area-inset-bottom))] md:bottom-0 md:left-auto z-30 border-t px-4 py-2.5 flex items-center gap-3 md:right-4 md:bottom-4 md:max-w-sm md:rounded-xl md:border md:shadow-md"
            style={{
              backgroundColor: 'var(--ps-surface-raised)',
              borderColor: 'var(--ps-border-strong)',
            }}
          >
            <button
              type="button"
              onClick={() => onNavigate('player')}
              className="flex items-center gap-2.5 min-w-0 flex-1 text-left"
              aria-label="打开伴读播放器"
            >
              <span
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg"
                style={{ backgroundColor: 'var(--ps-accent-soft)', color: 'var(--ps-accent)' }}
              >
                <Headphones size={15} />
              </span>
              <span className="min-w-0">
                <span
                  className="block truncate text-[13px] font-medium"
                  style={{ color: 'var(--ps-ink)' }}
                >
                  {miniTitle}
                </span>
                <span
                  className="block text-[11px]"
                  style={{ color: 'var(--ps-ink-muted)' }}
                >
                  {isPlaying ? '正在播放 · 点击打开播放器' : '已暂停 · 点击继续'}
                </span>
              </span>
            </button>
            <button
              type="button"
              onClick={togglePlay}
              aria-label={isPlaying ? '暂停播放' : '继续播放'}
              className="ps-btn-secondary h-8 w-8 p-0 shrink-0"
            >
              {isPlaying ? <Pause size={14} /> : <Play size={14} className="ml-0.5" />}
            </button>
          </div>
        )}

        {/* Mobile Bottom 4-Tab Bar */}
        <nav
          aria-label="底部导航"
          className="md:hidden fixed bottom-0 inset-x-0 z-30 grid grid-cols-4 border-t"
          style={{
            backgroundColor: 'var(--ps-surface)',
            borderColor: 'var(--ps-border)',
            paddingBottom: 'env(safe-area-inset-bottom)',
          }}
        >
          {navItems.map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.id}
                type="button"
                aria-current={item.active ? 'page' : undefined}
                onClick={() => onNavigate(item.target)}
                className="flex flex-col items-center justify-center gap-0.5 h-14 text-[11px] font-medium transition-colors"
                style={{
                  color: item.active ? 'var(--ps-accent)' : 'var(--ps-ink-muted)',
                }}
              >
                <Icon size={18} strokeWidth={item.active ? 2.2 : 1.75} />
                <span>{item.shortLabel}</span>
              </button>
            );
          })}
        </nav>
      </div>
    </div>
  );
}
