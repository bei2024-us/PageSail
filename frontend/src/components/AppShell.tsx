import { useState, type ReactNode } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { AnimatePresence, motion } from 'motion/react';
import {
  BookOpen,
  Compass,
  HardDrive,
  Headphones,
  Inbox,
  Info,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Pause,
  Play,
  Plus,
  Search,
  Settings,
  Sun,
} from 'lucide-react';
import { BrandMark } from './BrandMark';
import { getArtworkPath } from '../lib/aestheticPreferences';
import { cn } from '../lib/utils';
import type { AppView } from '../lib/navigation';
import { useAppStore } from '../store/useAppStore';

interface AppShellProps {
  currentView: AppView;
  onNavigate: (view: AppView) => void;
  onOpenSearch: () => void;
  onOpenCapture: () => void;
  onOpenAbout: () => void;
  children: ReactNode;
}

const isExploreView = (view: AppView) => view === 'tree' || view === 'archive';
const isResourceView = (view: AppView) =>
  view === 'resources' || view === 'restore' || view === 'audio-resources';

const formatTime = (s: number) => {
  if (!Number.isFinite(s) || s < 0) return '0:00';
  const mins = Math.floor(s / 60);
  const secs = Math.floor(s % 60);
  return `${mins}:${String(secs).padStart(2, '0')}`;
};

export function AppShell({
  currentView,
  onNavigate,
  onOpenSearch,
  onOpenCapture,
  onOpenAbout,
  children,
}: AppShellProps) {
  const [collapsed, setCollapsed] = useState(false);

  const {
    aesthetic,
    theme,
    toggleTheme,
    audioUrl,
    isPlaying,
    togglePlay,
    currentTime,
    duration,
    currentAudioKind,
    currentReadingDocument,
    currentMindSyncTheme,
    pendingUploadCount,
  } = useAppStore(
    useShallow((state) => ({
      aesthetic: state.aesthetic,
      theme: state.theme,
      toggleTheme: state.toggleTheme,
      audioUrl: state.audioUrl,
      isPlaying: state.isPlaying,
      togglePlay: state.togglePlay,
      currentTime: state.currentTime,
      duration: state.duration,
      currentAudioKind: state.currentAudioKind,
      currentReadingDocument: state.currentReadingDocument,
      currentMindSyncTheme: state.currentMindSyncTheme,
      pendingUploadCount: state.pendingUploadCount,
    })),
  );

  // Only Reader enters distraction-free fullscreen; Player stays inside AppShell per prototype.
  const isReaderImmersive = currentView === 'reader';
  if (isReaderImmersive) {
    return <>{children}</>;
  }

  const showMiniPlayer = Boolean(audioUrl) && currentView !== 'player';
  const miniTitle =
    currentAudioKind === 'mind_sync'
      ? currentMindSyncTheme || '思想织锦音频'
      : currentReadingDocument?.title || '伴读播客';
  const miniCover = getArtworkPath(
    aesthetic,
    currentAudioKind === 'mind_sync' ? 'mindsyncCover' : 'audioCover',
  );

  const desktopNav: {
    id: string;
    label: string;
    icon: typeof BookOpen;
    active: boolean;
    onClick: () => void;
    badge?: number;
  }[] = [
    {
      id: 'home',
      label: '书架与资料库',
      icon: BookOpen,
      active: currentView === 'home',
      onClick: () => onNavigate('home'),
    },
    {
      id: 'inbox',
      label: '收件箱与临时阅览',
      icon: Inbox,
      active: currentView === 'inbox',
      onClick: () => onNavigate('inbox'),
      badge: pendingUploadCount > 0 ? pendingUploadCount : undefined,
    },
    {
      id: 'explore',
      label: '知识探索',
      icon: Compass,
      active: isExploreView(currentView),
      onClick: () => onNavigate(isExploreView(currentView) ? currentView : 'tree'),
    },
    {
      id: 'player',
      label: '伴读与织锦音频',
      icon: Headphones,
      active: currentView === 'player',
      onClick: () => onNavigate('player'),
    },
    {
      id: 'resources',
      label: '设备与资源',
      icon: HardDrive,
      active: isResourceView(currentView),
      onClick: () => onNavigate(isResourceView(currentView) ? currentView : 'resources'),
    },
    {
      id: 'settings',
      label: '偏好设置',
      icon: Settings,
      active: currentView === 'settings',
      onClick: () => onNavigate('settings'),
    },
  ];

  const mobileTabs: {
    id: string;
    label: string;
    icon: typeof BookOpen;
    active: boolean;
    target: AppView;
  }[] = [
    {
      id: 'home',
      label: '书架',
      icon: BookOpen,
      active: currentView === 'home',
      target: 'home',
    },
    {
      id: 'explore',
      label: '探索',
      icon: Compass,
      active: isExploreView(currentView),
      target: isExploreView(currentView) ? currentView : 'tree',
    },
    {
      id: 'player',
      label: '音频',
      icon: Headphones,
      active: currentView === 'player',
      target: 'player',
    },
    {
      id: 'resources',
      label: '管理',
      icon: HardDrive,
      active: isResourceView(currentView) || currentView === 'settings',
      target: isResourceView(currentView) ? currentView : 'resources',
    },
  ];

  return (
    <div className="min-h-dvh flex flex-col lg:flex-row bg-[var(--ps-bg)] text-[var(--ps-ink)]">
      {/* Desktop / Landscape Tablet Unified Left Rail */}
      <aside
        aria-label="主导航"
        className={cn(
          'hidden lg:flex flex-col shrink-0 sticky top-0 h-dvh border-r border-[var(--ps-border)] bg-[var(--ps-bg-subtle)] transition-[width] duration-200 ease-out select-none z-30',
          collapsed ? 'w-[72px] px-2.5 py-4' : 'w-[244px] px-3.5 py-4',
        )}
      >
        {/* Brand row */}
        <div
          className={cn(
            'flex items-center mb-4',
            collapsed ? 'justify-center' : 'justify-between px-1.5',
          )}
        >
          <button
            type="button"
            onClick={() => onNavigate('home')}
            className="flex items-center gap-2.5 rounded-lg py-1 text-left"
            aria-label="返回页航书架首页"
          >
            <BrandMark size={24} />
            {!collapsed && (
              <span className="font-display text-[17px] font-semibold tracking-tight text-[var(--ps-ink)]">
                页航
              </span>
            )}
          </button>
          {!collapsed && (
            <button
              type="button"
              onClick={() => setCollapsed(true)}
              aria-label="收起侧栏"
              className="grid place-items-center w-8 h-8 rounded-lg text-[var(--ps-ink-muted)] hover:bg-[var(--ps-surface-tint)] hover:text-[var(--ps-ink)] transition-colors"
            >
              <PanelLeftClose className="w-4 h-4" />
            </button>
          )}
        </div>

        {collapsed && (
          <button
            type="button"
            onClick={() => setCollapsed(false)}
            aria-label="展开侧栏"
            className="mx-auto mb-3 grid place-items-center w-9 h-9 rounded-lg text-[var(--ps-ink-muted)] hover:bg-[var(--ps-surface-tint)] hover:text-[var(--ps-ink)]"
          >
            <PanelLeftOpen className="w-4 h-4" />
          </button>
        )}

        {/* Primary Search & Capture */}
        <div className="space-y-2 mb-5">
          <button
            type="button"
            onClick={onOpenSearch}
            className={cn(
              'w-full flex items-center gap-2 rounded-[var(--ps-radius-control)] border border-[var(--ps-border)] bg-[var(--ps-surface)] text-[var(--ps-ink-muted)] hover:border-[var(--ps-border-strong)] hover:text-[var(--ps-ink)] transition-colors',
              collapsed ? 'justify-center h-9' : 'h-9 px-3 text-[13px]',
            )}
            title="搜索资料与联想记录"
            aria-label="搜索资料与联想记录"
          >
            <Search className="w-4 h-4 shrink-0" />
            {!collapsed && <span className="truncate">搜索资料</span>}
          </button>

          <button
            type="button"
            onClick={onOpenCapture}
            className={cn(
              'ps-btn-primary w-full h-9 text-[13.5px]',
              collapsed ? 'px-0' : 'px-3',
            )}
            title="采集资料"
            aria-label="采集资料"
          >
            <Plus className="w-4 h-4 shrink-0" />
            {!collapsed && <span>采集资料</span>}
          </button>
        </div>

        {/* Clean 6-item primary nav */}
        <nav aria-label="核心视图" className="flex-1 space-y-1 overflow-y-auto">
          {desktopNav.map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.id}
                type="button"
                onClick={item.onClick}
                aria-current={item.active ? 'page' : undefined}
                title={collapsed ? item.label : undefined}
                className={cn(
                  'relative w-full flex items-center rounded-[10px] text-[13.5px] font-medium transition-colors',
                  collapsed ? 'justify-center h-10 px-0' : 'gap-2.5 h-10 px-3',
                  item.active
                    ? 'text-[var(--ps-ink)]'
                    : 'text-[var(--ps-ink-secondary)] hover:bg-[var(--ps-surface-tint)] hover:text-[var(--ps-ink)]',
                )}
              >
                {item.active && (
                  <motion.span
                    layoutId="sidebar-active-pill"
                    aria-hidden="true"
                    transition={{ type: 'spring', stiffness: 460, damping: 36 }}
                    className="pointer-events-none absolute inset-0 rounded-[10px] bg-[var(--ps-surface)] border border-[var(--ps-border)] shadow-[var(--ps-shadow-sm)]"
                  />
                )}
                <Icon
                  className={cn(
                    'relative z-10 w-[17px] h-[17px] shrink-0',
                    item.active ? 'text-[var(--ps-accent)]' : 'text-[var(--ps-ink-muted)]',
                  )}
                />
                {!collapsed && <span className="relative z-10 truncate flex-1 text-left">{item.label}</span>}
                {!collapsed && item.badge !== undefined && (
                  <span className="relative z-10 ps-tag bg-[var(--ps-warn-soft)] text-[var(--ps-warn)] tabular-nums">
                    {item.badge}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        {/* Footer controls */}
        <div className="pt-3 mt-3 border-t border-[var(--ps-border)] space-y-1">
          <button
            type="button"
            onClick={onOpenAbout}
            title={collapsed ? '关于页航' : undefined}
            className={cn(
              'w-full flex items-center rounded-[9px] text-[13px] text-[var(--ps-ink-secondary)] hover:bg-[var(--ps-surface-tint)] hover:text-[var(--ps-ink)] transition-colors',
              collapsed ? 'justify-center h-9 px-0' : 'gap-2.5 h-9 px-3',
            )}
          >
            <Info className="w-4 h-4 shrink-0 text-[var(--ps-ink-muted)]" />
            {!collapsed && <span>关于页航</span>}
          </button>

          <button
            type="button"
            onClick={toggleTheme}
            title={theme === 'dark' ? '切换浅色模式' : '切换深色模式'}
            className={cn(
              'w-full flex items-center rounded-[9px] text-[13px] text-[var(--ps-ink-secondary)] hover:bg-[var(--ps-surface-tint)] hover:text-[var(--ps-ink)] transition-colors',
              collapsed ? 'justify-center h-9 px-0' : 'justify-between h-9 px-3',
            )}
          >
            <span className="flex items-center gap-2.5 min-w-0">
              {theme === 'dark' ? (
                <Moon className="w-4 h-4 shrink-0 text-[var(--ps-accent)]" />
              ) : (
                <Sun className="w-4 h-4 shrink-0 text-[var(--ps-warm)]" />
              )}
              {!collapsed && <span>{theme === 'dark' ? '深色模式' : '浅色模式'}</span>}
            </span>
            {!collapsed && (
              <span className="text-[11.5px] text-[var(--ps-ink-muted)]">切换</span>
            )}
          </button>
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Mobile / Portrait Tablet Sticky Header */}
        <header className="lg:hidden sticky top-0 z-30 h-14 px-4 flex items-center justify-between gap-2 bg-[var(--ps-surface)]/95 backdrop-blur-sm border-b border-[var(--ps-border)] pt-[env(safe-area-inset-top)]">
          <button
            type="button"
            onClick={() => onNavigate('home')}
            className="flex items-center gap-2 min-w-0 min-h-[44px]"
            aria-label="返回页航书架首页"
          >
            <BrandMark size={22} />
            <span className="font-display text-[17px] font-semibold tracking-tight truncate">
              页航
            </span>
          </button>

          <div className="flex items-center gap-0.5 shrink-0">
            <button
              type="button"
              onClick={onOpenSearch}
              aria-label="搜索资料"
              className="grid place-items-center w-11 h-11 rounded-full text-[var(--ps-ink-secondary)] hover:bg-[var(--ps-surface-tint)]"
            >
              <Search className="w-[18px] h-[18px]" />
            </button>
            <button
              type="button"
              onClick={() => onNavigate('inbox')}
              aria-label="收件箱与临时阅览"
              className={cn(
                'relative grid place-items-center w-11 h-11 rounded-full',
                currentView === 'inbox'
                  ? 'bg-[var(--ps-accent-soft)] text-[var(--ps-accent)]'
                  : 'text-[var(--ps-ink-secondary)] hover:bg-[var(--ps-surface-tint)]',
              )}
            >
              <Inbox className="w-[18px] h-[18px]" />
              {pendingUploadCount > 0 && (
                <span className="absolute top-2 right-2 w-2 h-2 rounded-full bg-[var(--ps-warn)]" />
              )}
            </button>
            <button
              type="button"
              onClick={() => onNavigate('settings')}
              aria-label="偏好设置"
              className={cn(
                'grid place-items-center w-11 h-11 rounded-full',
                currentView === 'settings'
                  ? 'bg-[var(--ps-accent-soft)] text-[var(--ps-accent)]'
                  : 'text-[var(--ps-ink-secondary)] hover:bg-[var(--ps-surface-tint)]',
              )}
            >
              <Settings className="w-[18px] h-[18px]" />
            </button>
            <button
              type="button"
              onClick={onOpenCapture}
              aria-label="采集资料"
              className="ps-btn-primary min-h-[44px] px-3 text-[13px] ml-0.5"
            >
              <Plus className="w-4 h-4" />
              <span>采集</span>
            </button>
          </div>
        </header>

        <main
          className={cn(
            'flex-1 min-w-0 pb-24 lg:pb-8',
            showMiniPlayer && 'pb-36 lg:pb-20',
          )}
        >
          {children}
        </main>

        {/* Active Mini Audio Bar */}
        <AnimatePresence>
          {showMiniPlayer && (
            <motion.div
              key="global-mini-player"
              initial={{ opacity: 0, y: 16 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: 16 }}
              transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
              className="fixed bottom-16 lg:bottom-5 left-3 right-3 lg:left-auto lg:right-6 lg:w-[340px] z-30 flex items-center gap-3 p-2.5 rounded-[14px] bg-[var(--ps-surface-raised)] border border-[var(--ps-border)] shadow-[var(--ps-shadow-md)]"
            >
              <button
                type="button"
                onClick={() => onNavigate('player')}
                className="flex items-center gap-2.5 min-w-0 flex-1 text-left"
              >
                <img
                  src={miniCover}
                  alt=""
                  className="w-10 h-10 rounded-lg object-cover shrink-0 ps-artwork-adaptive"
                />
                <div className="min-w-0">
                  <p className="text-[13px] font-medium truncate text-[var(--ps-ink)]">
                    {miniTitle}
                  </p>
                  <p className="text-[11.5px] text-[var(--ps-ink-muted)] tabular-nums">
                    {formatTime(currentTime)} / {formatTime(duration)}
                  </p>
                </div>
              </button>
              <button
                type="button"
                onClick={togglePlay}
                aria-label={isPlaying ? '暂停播放' : '继续播放'}
                className="grid place-items-center w-9 h-9 rounded-full bg-[var(--ps-accent)] text-[var(--ps-accent-ink)] shrink-0 motion-safe:transition-transform motion-safe:active:scale-95"
              >
                {isPlaying ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4 ml-0.5" />}
              </button>
            </motion.div>
          )}
        </AnimatePresence>

        {/* Mobile Bottom 4-Tab Bar */}
        <nav
          aria-label="底部导航"
          className="lg:hidden fixed bottom-0 inset-x-0 z-30 flex items-stretch justify-around bg-[var(--ps-surface)] border-t border-[var(--ps-border)] pb-[env(safe-area-inset-bottom)]"
        >
          {mobileTabs.map((tab) => {
            const Icon = tab.icon;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => onNavigate(tab.target)}
                aria-current={tab.active ? 'page' : undefined}
                className={cn(
                  'flex-1 flex flex-col items-center justify-center gap-0.5 min-h-[56px] text-[11px] font-medium transition-colors',
                  tab.active ? 'text-[var(--ps-accent)]' : 'text-[var(--ps-ink-muted)]',
                )}
              >
                <Icon className="w-5 h-5" strokeWidth={tab.active ? 2.1 : 1.7} />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </nav>
      </div>
    </div>
  );
}
