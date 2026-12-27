import type { ReactNode } from 'react';
import {
  BookOpen,
  Compass,
  HardDrive,
  Headphones,
  Inbox,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Pause,
  Play,
  Plus,
  Search,
  Settings,
  Sun,
  X,
} from 'lucide-react';
import { usePrototypeStore } from '../../store/usePrototypeStore';
import type { AppRoute } from '../../types/models';
import { cn } from '../../utils/cn';
import { BrandMark } from '../common/BrandMark';

const DESKTOP_NAV: { route: AppRoute; label: string; icon: typeof BookOpen; badge?: 'inbox' | 'unread' }[] = [
  { route: 'home', label: '书架与资料库', icon: BookOpen },
  { route: 'temp', label: '收件箱与临时阅览', icon: Inbox, badge: 'inbox' },
  { route: 'explore', label: '知识探索', icon: Compass, badge: 'unread' },
  { route: 'player', label: '伴读与织锦音频', icon: Headphones },
  { route: 'resources', label: '设备与资源', icon: HardDrive },
  { route: 'settings', label: '偏好设置', icon: Settings },
];

const MOBILE_TABS: { route: AppRoute; label: string; icon: typeof BookOpen }[] = [
  { route: 'home', label: '书架', icon: BookOpen },
  { route: 'explore', label: '探索', icon: Compass },
  { route: 'player', label: '音频', icon: Headphones },
  { route: 'resources', label: '管理', icon: HardDrive },
];

export function AppShell({ children }: { children: ReactNode }) {
  const {
    route,
    navigate,
    sidebarCollapsed,
    setSidebarCollapsed,
    theme,
    toggleTheme,
    setOverlay,
    readLaterFiles,
    archives,
    tracks,
    activeTrackId,
    isPlaying,
    togglePlayPause,
    currentTimeSec,
    resolveArtwork,
    toast,
  } = usePrototypeStore();

  const unreadCount = archives.filter((a) => a.unread).length;
  const activeTrack = tracks.find((t) => t.id === activeTrackId);
  const isReaderImmersive = route === 'reader';
  const showMiniPlayer = !!activeTrack && route !== 'player' && isPlaying;

  const formatTime = (s: number) => {
    const mins = Math.floor(s / 60);
    const secs = Math.floor(s % 60);
    return `${mins}:${String(secs).padStart(2, '0')}`;
  };

  return (
    <div className="min-h-dvh flex flex-col lg:flex-row bg-[var(--ps-bg)] text-[var(--ps-ink)]">
      {/* Desktop / Landscape Tablet Unified Left Rail */}
      {!isReaderImmersive && (
        <aside
          aria-label="主导航"
          className={cn(
            'hidden lg:flex flex-col shrink-0 sticky top-0 h-dvh border-r border-[var(--ps-border)] bg-[var(--ps-bg-subtle)] transition-[width] duration-200 ease-out select-none',
            sidebarCollapsed ? 'w-[72px] px-2.5 py-4' : 'w-[244px] px-3.5 py-4',
          )}
        >
          {/* Brand row */}
          <div className={cn('flex items-center mb-4', sidebarCollapsed ? 'justify-center' : 'justify-between px-1.5')}>
            <button
              type="button"
              onClick={() => navigate('home')}
              className="flex items-center gap-2.5 rounded-lg py-1 text-left"
              aria-label="返回页航书架首页"
            >
              <BrandMark size={24} />
              {!sidebarCollapsed && (
                <span className="font-display text-[17px] font-semibold tracking-tight text-[var(--ps-ink)]">
                  页航
                </span>
              )}
            </button>
            {!sidebarCollapsed && (
              <button
                type="button"
                onClick={() => setSidebarCollapsed(true)}
                aria-label="收起侧栏"
                className="grid place-items-center w-8 h-8 rounded-lg text-[var(--ps-ink-muted)] hover:bg-[var(--ps-surface-tint)] hover:text-[var(--ps-ink)] transition-colors"
              >
                <PanelLeftClose className="w-4 h-4" />
              </button>
            )}
          </div>

          {sidebarCollapsed && (
            <button
              type="button"
              onClick={() => setSidebarCollapsed(false)}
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
              onClick={() => setOverlay('searchOpen', true)}
              className={cn(
                'w-full flex items-center gap-2 rounded-[var(--ps-radius-control)] border border-[var(--ps-border)] bg-[var(--ps-surface)] text-[var(--ps-ink-muted)] hover:border-[var(--ps-border-strong)] hover:text-[var(--ps-ink)] transition-colors',
                sidebarCollapsed ? 'justify-center h-9 px-0' : 'h-9 px-3 text-[13px]',
              )}
              title="全库语义检索 (⌘K)"
            >
              <Search className="w-4 h-4 shrink-0" />
              {!sidebarCollapsed && (
                <>
                  <span className="flex-1 text-left truncate">检索资料与术语</span>
                  <kbd className="font-mono-data text-[11px] px-1.5 py-0.5 rounded bg-[var(--ps-bg-subtle)] text-[var(--ps-ink-muted)]">
                    ⌘K
                  </kbd>
                </>
              )}
            </button>
            <button
              type="button"
              onClick={() => {
                setOverlay('captureTab', 'paste');
                setOverlay('captureOpen', true);
              }}
              className={cn(
                'w-full flex items-center justify-center gap-1.5 rounded-[var(--ps-radius-control)] bg-[var(--ps-accent)] text-[var(--ps-accent-ink)] hover:bg-[var(--ps-accent-hover)] font-medium transition-colors',
                sidebarCollapsed ? 'h-9' : 'h-9 px-3 text-[13px]',
              )}
              title="采集新资料"
            >
              <Plus className="w-4 h-4 shrink-0" />
              {!sidebarCollapsed && <span>采集资料</span>}
            </button>
          </div>

          {/* Nav items */}
          <nav className="flex-1 space-y-1">
            {DESKTOP_NAV.map((item) => {
              const Icon = item.icon;
              const active = route === item.route;
              const badgeCount =
                item.badge === 'inbox'
                  ? readLaterFiles.length
                  : item.badge === 'unread'
                    ? unreadCount
                    : 0;
              return (
                <button
                  key={item.route}
                  type="button"
                  onClick={() => navigate(item.route)}
                  aria-current={active ? 'page' : undefined}
                  title={sidebarCollapsed ? item.label : undefined}
                  className={cn(
                    'w-full flex items-center gap-2.5 rounded-[var(--ps-radius-control)] transition-colors text-[13.5px]',
                    sidebarCollapsed ? 'justify-center h-10 px-0' : 'h-9.5 px-2.5',
                    active
                      ? 'bg-[var(--ps-accent-soft)] text-[var(--ps-accent)] font-medium'
                      : 'text-[var(--ps-ink-secondary)] hover:bg-[var(--ps-surface-tint)] hover:text-[var(--ps-ink)]',
                  )}
                >
                  <Icon className="w-[17px] h-[17px] shrink-0" strokeWidth={active ? 2 : 1.75} />
                  {!sidebarCollapsed && (
                    <>
                      <span className="flex-1 text-left truncate">{item.label}</span>
                      {badgeCount > 0 && (
                        <span
                          className={cn(
                            'tabular-nums text-[11px] font-medium min-w-[18px] h-[18px] px-1 rounded-full grid place-items-center',
                            active
                              ? 'bg-[var(--ps-accent)] text-[var(--ps-accent-ink)]'
                              : 'bg-[var(--ps-surface)] text-[var(--ps-ink-muted)]',
                          )}
                        >
                          {badgeCount}
                        </span>
                      )}
                    </>
                  )}
                </button>
              );
            })}
          </nav>

          {/* Bottom utilities */}
          <div className="pt-3 mt-3 pb-12 border-t border-[var(--ps-border)] space-y-1.5">
            <button
              type="button"
              onClick={toggleTheme}
              className={cn(
                'w-full flex items-center gap-2.5 rounded-[var(--ps-radius-control)] text-[13px] text-[var(--ps-ink-secondary)] hover:bg-[var(--ps-surface-tint)] hover:text-[var(--ps-ink)] transition-colors',
                sidebarCollapsed ? 'justify-center h-9' : 'h-9 px-2.5',
              )}
              title={theme === 'dark' ? '切换浅色模式' : '切换深色模式'}
            >
              {theme === 'dark' ? <Sun className="w-4 h-4 shrink-0" /> : <Moon className="w-4 h-4 shrink-0" />}
              {!sidebarCollapsed && <span>{theme === 'dark' ? '浅色书页' : '深色墨夜'}</span>}
            </button>
          </div>
        </aside>
      )}

      {/* Main Content Area */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Mobile & Portrait Tablet Top Header */}
        {!isReaderImmersive && (
          <header className="lg:hidden sticky top-0 z-30 flex items-center justify-between gap-2 px-4 h-14 bg-[var(--ps-bg)] border-b border-[var(--ps-border)]">
            <button
              type="button"
              onClick={() => navigate('home')}
              className="flex items-center gap-2 shrink-0 min-h-[44px]"
              aria-label="页航首页"
            >
              <BrandMark size={22} />
              <span className="font-display text-[17px] font-semibold">页航</span>
            </button>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => navigate('temp')}
                aria-label="收件箱与临时阅览"
                className={cn(
                  'relative grid place-items-center w-10 h-10 rounded-full',
                  route === 'temp' ? 'bg-[var(--ps-accent-soft)] text-[var(--ps-accent)]' : 'text-[var(--ps-ink-secondary)]',
                )}
              >
                <Inbox className="w-[18px] h-[18px]" />
                {readLaterFiles.length > 0 && (
                  <span className="absolute top-1.5 right-1.5 w-2 h-2 rounded-full bg-[var(--ps-warm)]" />
                )}
              </button>
              <button
                type="button"
                onClick={() => setOverlay('searchOpen', true)}
                aria-label="全库检索"
                className="grid place-items-center w-10 h-10 rounded-full text-[var(--ps-ink-secondary)]"
              >
                <Search className="w-[18px] h-[18px]" />
              </button>
              <button
                type="button"
                onClick={() => navigate('settings')}
                aria-label="偏好设置"
                className={cn(
                  'grid place-items-center w-10 h-10 rounded-full',
                  route === 'settings' ? 'bg-[var(--ps-accent-soft)] text-[var(--ps-accent)]' : 'text-[var(--ps-ink-secondary)]',
                )}
              >
                <Settings className="w-[18px] h-[18px]" />
              </button>
              <button
                type="button"
                onClick={() => {
                  setOverlay('captureTab', 'paste');
                  setOverlay('captureOpen', true);
                }}
                aria-label="采集资料"
                className="flex items-center gap-1 h-9 px-3 rounded-full bg-[var(--ps-accent)] text-[var(--ps-accent-ink)] text-[13px] font-medium"
              >
                <Plus className="w-4 h-4" />
                <span>采集</span>
              </button>
            </div>
          </header>
        )}

        <main
          className={cn(
            'flex-1 min-w-0',
            !isReaderImmersive && 'pb-24 lg:pb-8',
            showMiniPlayer && 'pb-36 lg:pb-20',
          )}
        >
          {children}
        </main>

        {/* Active Mini Audio Bar */}
        {showMiniPlayer && activeTrack && (
          <div className="fixed bottom-16 lg:bottom-5 left-3 right-3 lg:left-auto lg:right-6 lg:w-[340px] z-30 flex items-center gap-3 p-2.5 rounded-[14px] bg-[var(--ps-surface-raised)] border border-[var(--ps-border)] shadow-[var(--ps-shadow-md)]">
            <button
              type="button"
              onClick={() => navigate('player')}
              className="flex items-center gap-2.5 min-w-0 flex-1 text-left"
            >
              <img
                src={resolveArtwork(activeTrack.kind === 'mind_sync' ? 'mindsyncCover' : 'audioCover')}
                alt=""
                className="w-10 h-10 rounded-lg object-cover shrink-0"
              />
              <div className="min-w-0">
                <p className="text-[13px] font-medium truncate">{activeTrack.title}</p>
                <p className="text-[11.5px] text-[var(--ps-ink-muted)] tabular-nums">
                  {formatTime(currentTimeSec)} / {formatTime(activeTrack.durationSec)}
                </p>
              </div>
            </button>
            <button
              type="button"
              onClick={togglePlayPause}
              aria-label={isPlaying ? '暂停播放' : '继续播放'}
              className="grid place-items-center w-9 h-9 rounded-full bg-[var(--ps-accent)] text-[var(--ps-accent-ink)] shrink-0"
            >
              {isPlaying ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4 ml-0.5" />}
            </button>
          </div>
        )}

        {/* Mobile Bottom 4-Tab Bar */}
        {!isReaderImmersive && (
          <nav
            aria-label="底部导航"
            className="lg:hidden fixed bottom-0 inset-x-0 z-30 flex items-stretch justify-around bg-[var(--ps-surface)] border-t border-[var(--ps-border)] pb-[env(safe-area-inset-bottom)]"
          >
            {MOBILE_TABS.map((tab) => {
              const Icon = tab.icon;
              const active = route === tab.route || (tab.route === 'resources' && route === 'settings');
              return (
                <button
                  key={tab.route}
                  type="button"
                  onClick={() => navigate(tab.route)}
                  aria-current={active ? 'page' : undefined}
                  className={cn(
                    'flex-1 flex flex-col items-center justify-center gap-0.5 min-h-[56px] text-[11px] font-medium transition-colors',
                    active ? 'text-[var(--ps-accent)]' : 'text-[var(--ps-ink-muted)]',
                  )}
                >
                  <Icon className="w-5 h-5" strokeWidth={active ? 2.1 : 1.7} />
                  <span>{tab.label}</span>
                </button>
              );
            })}
          </nav>
        )}
      </div>

      {/* Toast Feedback — positioned below sticky top bar so controls are never obscured */}
      {toast && (
        <div
          role="status"
          aria-live="polite"
          className="fixed top-[68px] left-1/2 -translate-x-1/2 z-[90] flex items-center gap-2 px-4 py-2 rounded-full bg-[var(--ps-ink)] text-[var(--ps-bg)] text-[13px] font-medium shadow-[var(--ps-shadow-lg)] max-w-[90vw] pointer-events-none"
        >
          <span className="truncate">{toast}</span>
          <button
            type="button"
            onClick={() => {}}
            aria-hidden="true"
            className="opacity-60 hidden"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}
    </div>
  );
}
