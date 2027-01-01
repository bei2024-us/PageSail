import { useEffect, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { motion } from 'motion/react';
import { ArrowLeft } from 'lucide-react';
import { AppearanceSettingsTab } from '../components/settings/AppearanceSettingsTab';
import { ReadingSettingsTab } from '../components/settings/ReadingSettingsTab';
import { PodcastSettingsTab } from '../components/settings/PodcastSettingsTab';
import { AiSettingsTab } from '../components/settings/AiSettingsTab';
import type { AppView } from '../lib/navigation';
import { useAppStore } from '../store/useAppStore';

export type SettingsTabId = 'appearance' | 'reading' | 'podcast' | 'ai';

const SETTINGS_TABS: readonly { id: SettingsTabId; label: string }[] = [
  { id: 'appearance', label: '外观' },
  { id: 'reading', label: '阅读' },
  { id: 'podcast', label: '播客' },
  { id: 'ai', label: 'AI 与模型' },
];

export const tabFromFocusSection = (section: 'podcast' | 'byok' | null): SettingsTabId => {
  if (section === 'podcast') return 'podcast';
  if (section === 'byok') return 'ai';
  return 'appearance';
};

export default function Settings({
  onBack,
  onNavigate,
}: {
  onBack: () => void;
  onNavigate?: (view: AppView) => void;
}) {
  const {
    theme,
    setAesthetic,
    aesthetic,
    toggleTheme,
    readingPreferences,
    updateReadingPreferences,
    resetReadingPreferences,
    readerQaPreferences,
    updateReaderQaPreferences,
    resetReaderQaPreferences,
    ttsPreferences,
    updateTtsPreferences,
    podcastPresetStore,
    updatePodcastPreset,
    setDefaultPodcastPreset,
    resetPodcastPresets,
    settingsFocusSection,
    setSettingsFocusSection,
  } = useAppStore(
    useShallow((state) => ({
      theme: state.theme,
      setAesthetic: state.setAesthetic,
      aesthetic: state.aesthetic,
      toggleTheme: state.toggleTheme,
      readingPreferences: state.readingPreferences,
      updateReadingPreferences: state.updateReadingPreferences,
      resetReadingPreferences: state.resetReadingPreferences,
      readerQaPreferences: state.readerQaPreferences,
      updateReaderQaPreferences: state.updateReaderQaPreferences,
      resetReaderQaPreferences: state.resetReaderQaPreferences,
      ttsPreferences: state.ttsPreferences,
      updateTtsPreferences: state.updateTtsPreferences,
      podcastPresetStore: state.podcastPresetStore,
      updatePodcastPreset: state.updatePodcastPreset,
      setDefaultPodcastPreset: state.setDefaultPodcastPreset,
      resetPodcastPresets: state.resetPodcastPresets,
      settingsFocusSection: state.settingsFocusSection,
      setSettingsFocusSection: state.setSettingsFocusSection,
    })),
  );

  const [activeTab, setActiveTab] = useState<SettingsTabId>(() =>
    tabFromFocusSection(settingsFocusSection),
  );
  const [expandByok, setExpandByok] = useState<boolean>(
    () => settingsFocusSection === 'byok',
  );

  useEffect(() => {
    if (!settingsFocusSection) return;
    const nextTab = tabFromFocusSection(settingsFocusSection);
    setActiveTab(nextTab);
    if (settingsFocusSection === 'byok') {
      setExpandByok(true);
    }
    const targetId =
      settingsFocusSection === 'byok' ? 'settings-section-byok' : 'settings-section-podcast';
    let innerFrame: number | null = null;
    const outerFrame = window.requestAnimationFrame(() => {
      innerFrame = window.requestAnimationFrame(() => {
        document.getElementById(targetId)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        setSettingsFocusSection(null);
      });
    });
    return () => {
      window.cancelAnimationFrame(outerFrame);
      if (innerFrame !== null) window.cancelAnimationFrame(innerFrame);
    };
  }, [settingsFocusSection, setSettingsFocusSection]);

  const selectTab = (tabId: SettingsTabId) => {
    setActiveTab(tabId);
    if (tabId !== 'ai') {
      setExpandByok(false);
    }
  };

  const handleTabKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>, index: number) => {
    let nextIndex = -1;
    if (event.key === 'ArrowRight') nextIndex = (index + 1) % SETTINGS_TABS.length;
    else if (event.key === 'ArrowLeft')
      nextIndex = (index - 1 + SETTINGS_TABS.length) % SETTINGS_TABS.length;
    else if (event.key === 'Home') nextIndex = 0;
    else if (event.key === 'End') nextIndex = SETTINGS_TABS.length - 1;
    if (nextIndex < 0) return;
    event.preventDefault();
    const nextTab = SETTINGS_TABS[nextIndex];
    selectTab(nextTab.id);
    window.requestAnimationFrame(() => {
      document.getElementById(`settings-tab-${nextTab.id}`)?.focus();
    });
  };

  const isDarkMode = theme === 'dark';

  return (
    <motion.div
      initial={{ opacity: 0.9 }}
      animate={{ opacity: 1 }}
      transition={{ duration: 0.14 }}
      className="min-h-screen bg-[var(--ps-bg)] font-sans text-[color:var(--ps-ink)]"
    >
      <header className="border-b border-[var(--ps-border)] bg-[var(--ps-bg)] px-4 pt-5 sm:px-6 lg:px-8">
        <div className="mx-auto max-w-6xl">
          <div className="flex items-start gap-3">
            <button
              type="button"
              onClick={onBack}
              aria-label="返回"
              className="ps-btn-ghost -ml-2 size-11 shrink-0 lg:hidden"
            >
              <ArrowLeft size={20} />
            </button>
            <div className="min-w-0">
              <p className="text-[11px] font-medium uppercase tracking-[0.18em] text-[color:var(--ps-ink-muted)]">
                Preferences
              </p>
              <h1 className="font-display mt-1 text-2xl font-semibold tracking-tight text-[color:var(--ps-ink)] sm:text-[26px]">
                偏好设置
              </h1>
              <p className="mt-1 text-sm text-[color:var(--ps-ink-secondary)]">
                按外观、阅读排版、播客预设与自带模型分类管理本机偏好。
              </p>
            </div>
          </div>

          <div
            role="tablist"
            aria-label="偏好设置分类"
            className="ps-tab-bar no-scrollbar mt-4 overflow-x-auto"
          >
            {SETTINGS_TABS.map((tab, index) => {
              const active = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  id={`settings-tab-${tab.id}`}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  aria-controls={`settings-panel-${tab.id}`}
                  tabIndex={active ? 0 : -1}
                  data-active={active}
                  onClick={() => selectTab(tab.id)}
                  onKeyDown={(event) => handleTabKeyDown(event, index)}
                  className="ps-tab ps-tab-animated min-h-11 shrink-0 whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--ps-accent)]"
                >
                  {tab.label}
                  {active && (
                    <motion.span
                      layoutId="settings-subnav-indicator"
                      aria-hidden="true"
                      transition={{ type: 'spring', stiffness: 460, damping: 36 }}
                      className="pointer-events-none absolute inset-x-0 bottom-0 h-[2px] rounded-t-sm"
                      style={{ backgroundColor: 'var(--ps-accent)' }}
                    />
                  )}
                </button>
              );
            })}
          </div>
        </div>
      </header>

      <div className="mx-auto max-w-6xl px-4 pb-16 pt-6 sm:px-6 lg:px-8">
        <div
          id={`settings-panel-${activeTab}`}
          role="tabpanel"
          aria-labelledby={`settings-tab-${activeTab}`}
        >
          {activeTab === 'appearance' && (
            <AppearanceSettingsTab
              theme={theme}
              toggleTheme={toggleTheme}
              aesthetic={aesthetic}
              setAesthetic={setAesthetic}
              onGoToReadingFonts={() => selectTab('reading')}
            />
          )}

          {activeTab === 'reading' && (
            <ReadingSettingsTab
              readingPreferences={readingPreferences}
              updateReadingPreferences={updateReadingPreferences}
              resetReadingPreferences={resetReadingPreferences}
              onOpenResources={onNavigate ? () => onNavigate('resources') : undefined}
            />
          )}

          {activeTab === 'podcast' && (
            <PodcastSettingsTab
              ttsPreferences={ttsPreferences}
              updateTtsPreferences={updateTtsPreferences}
              podcastPresetStore={podcastPresetStore}
              updatePodcastPreset={updatePodcastPreset}
              setDefaultPodcastPreset={setDefaultPodcastPreset}
              resetPodcastPresets={resetPodcastPresets}
            />
          )}

          {activeTab === 'ai' && (
            <AiSettingsTab
              isDarkMode={isDarkMode}
              expandByok={expandByok}
              readerQaPreferences={readerQaPreferences}
              updateReaderQaPreferences={updateReaderQaPreferences}
              resetReaderQaPreferences={resetReaderQaPreferences}
            />
          )}
        </div>

        <p className="mt-8 border-t border-[var(--ps-border)] pt-4 text-xs leading-5 text-[color:var(--ps-ink-muted)]">
          所有偏好仅保存在当前设备（localStorage），不上传云端、不跨设备同步；清除浏览器数据会重置为默认值。
        </p>
      </div>
    </motion.div>
  );
}
