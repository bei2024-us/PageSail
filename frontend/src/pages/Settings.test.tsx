import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import Settings, { tabFromFocusSection } from './Settings';
import { AiSettingsTab } from '../components/settings/AiSettingsTab';
import { PodcastSettingsTab } from '../components/settings/PodcastSettingsTab';
import { ReadingSettingsTab } from '../components/settings/ReadingSettingsTab';
import { FontPackManagerCard } from '../components/FontPackManagerCard';
import ByokSettingsCard from '../components/ByokSettingsCard';
import { DEFAULT_PODCAST_PRESET_STORE } from '../lib/podcastPresets';
import { DEFAULT_READER_QA_PREFERENCES } from '../lib/readerQaPreferences';
import { DEFAULT_READING_PREFERENCES } from '../lib/readingPreferences';
import { DEFAULT_TTS_PREFERENCES } from '../lib/ttsPreferences';

const noop = () => {};

test('Settings renders unified 4-tab bar and omits removed feedback placeholder', () => {
  const html = renderToStaticMarkup(createElement(Settings, { onBack: noop }));

  assert.match(html, /role="tablist"/);
  assert.match(html, /外观/);
  assert.match(html, /阅读/);
  assert.match(html, /播客/);
  assert.match(html, /AI 与模型/);
  assert.match(html, /偏好设置/);
  assert.match(html, /即时生效/);
  assert.match(html, /前往「阅读」调整字体/);
  assert.doesNotMatch(html, /即将开放：反馈入口偏好/);
});

test('tabFromFocusSection maps deep-link focus sections to the right tab', () => {
  assert.equal(tabFromFocusSection(null), 'appearance');
  assert.equal(tabFromFocusSection('podcast'), 'podcast');
  assert.equal(tabFromFocusSection('byok'), 'ai');
});

test('PodcastSettingsTab splits playback and 3-slot preset cards cleanly', () => {
  const html = renderToStaticMarkup(
    createElement(PodcastSettingsTab, {
      ttsPreferences: DEFAULT_TTS_PREFERENCES,
      updateTtsPreferences: noop,
      podcastPresetStore: DEFAULT_PODCAST_PRESET_STORE,
      updatePodcastPreset: noop,
      setDefaultPodcastPreset: noop,
      resetPodcastPresets: noop,
    }),
  );

  assert.match(html, /收听偏好/);
  assert.match(html, /播客生成预设（3 套方案）/);
  assert.match(html, /id="settings-section-podcast"/);
  assert.match(html, /aria-controls="podcast-preset-tabpanel"/);
  assert.match(html, /id="podcast-preset-tabpanel"[^>]*role="tabpanel"/);
  assert.match(html, /即时生效/);
});

test('AiSettingsTab shows QA helper text and expands BYOK when expandByok=true', () => {
  const html = renderToStaticMarkup(
    createElement(AiSettingsTab, {
      isDarkMode: false,
      expandByok: true,
      readerQaPreferences: DEFAULT_READER_QA_PREFERENCES,
      updateReaderQaPreferences: noop,
      resetReaderQaPreferences: noop,
    }),
  );

  assert.match(html, /AI 回答偏好/);
  assert.match(html, /说明：默认平衡/);
  assert.match(html, /说明：保留依据/);
  assert.match(html, /自带模型（BYOK）/);
  assert.match(html, /需点击保存/);
  assert.match(html, /<details[^>]*\bopen(?:\s|=|>)/);
});

test('ReadingSettingsTab uses .ps-reader-body preview and collapsible font pack details', () => {
  const html = renderToStaticMarkup(
    createElement(ReadingSettingsTab, {
      readingPreferences: DEFAULT_READING_PREFERENCES,
      updateReadingPreferences: noop,
      resetReadingPreferences: noop,
    }),
  );

  assert.match(html, /ps-reader-body/);
  assert.doesNotMatch(html, /class="[^"]*\bfont-serif\b/);
  assert.match(html, /思源宋体 \+ Inter（默认）/);
  assert.match(html, /已内置/);
  assert.match(html, /管理离线字体包与本机导入/);
  assert.match(html, /<details[\s>]/);
  assert.match(html, /lg:sticky/);
  assert.match(html, /Trace2Skill/);
});

test('ByokSettingsCard collapses details when disabled and expands when defaultExpanded=true', () => {
  const collapsedHtml = renderToStaticMarkup(
    createElement(ByokSettingsCard, { isDarkMode: false }),
  );
  assert.match(collapsedHtml, /<details\b/);
  assert.doesNotMatch(collapsedHtml, /<details[^>]*\bopen(?:\s|=|>)/);
  assert.match(collapsedHtml, /密钥保存方式/);
  assert.match(collapsedHtml, /仅本次会话/);
  assert.match(collapsedHtml, /长期保存在本机/);

  const expandedHtml = renderToStaticMarkup(
    createElement(ByokSettingsCard, { isDarkMode: false, defaultExpanded: true }),
  );
  assert.match(expandedHtml, /<details[^>]*\bopen(?:\s|=|>)/);
});

test('FontPackManagerCard keeps compact mode standalone card layout', () => {
  const html = renderToStaticMarkup(createElement(FontPackManagerCard, { compact: true }));
  assert.match(html, /ps-card/);
  assert.match(html, /阅读字体与离线字体包/);
  assert.match(html, /思源宋体 \+ Inter（默认）/);
  assert.doesNotMatch(html, /管理离线字体包与本机导入/);
});
