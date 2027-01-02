import assert from 'node:assert/strict';
import test from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { ReaderTranslationBar, type ReaderTranslationStatus } from './ReaderTranslationBar';
import type { TranslationViewMode } from '../lib/progressiveTranslation';

const noop = () => {};
const render = (viewMode: TranslationViewMode, status: ReaderTranslationStatus = 'idle') =>
  renderToStaticMarkup(
    <ReaderTranslationBar
      viewMode={viewMode}
      targetLang="zh-CN"
      status={status}
      translatedCount={2}
      totalTranslatable={19}
      error={status === 'error' ? '翻译失败' : null}
      isDarkMode={false}
      onViewModeChange={noop}
      onTargetLangChange={noop}
      onTogglePause={noop}
      onRetry={noop}
      onClearTranslations={noop}
    />,
  );

test('translation switch exposes one pressed mode without expanding controls', () => {
  for (const [mode, label] of [['original', '原文'], ['translated', '译文'], ['bilingual', '双语']] as const) {
    const html = render(mode);
    assert.match(html, /data-testid="reader-translation-bar"/);
    assert.match(html, /role="group" aria-label="原文译文视图切换"/);
    const buttons = [...html.matchAll(/<button[^>]+aria-pressed="(true|false)"[^>]*>([^<]+)<\/button>/g)];
    assert.deepEqual(buttons.map(match => match[2]), ['原文', '译文', '双语']);
    assert.deepEqual(buttons.filter(match => match[1] === 'true').map(match => match[2]), [label]);
    assert.doesNotMatch(html, /<select|role="alert"/);
    if (mode === 'original') {
      assert.doesNotMatch(html, /语言与进度/);
    } else {
      assert.match(html, /aria-label="语言与进度：简体中文，已译 2\/19" aria-expanded="false"/);
      assert.match(html, /class="[^"]*tabular-nums[^"]*">简体中文 · 2\/19/);
    }
  }
});

test('translation errors reveal the language and recovery controls in an anchored panel', () => {
  const html = render('bilingual', 'error');
  const panelId = html.match(/aria-expanded="true" aria-controls="([^"]+)"/)?.[1];
  assert.ok(panelId);
  const panel = html.slice(html.indexOf(`<div id="${panelId}"`));
  assert.match(panel, /^<div [^>]*class="[^"]*absolute top-full right-0 z-20/);
  assert.match(panel, /<select aria-label="目标语言"/);
  assert.match(panel, /tabular-nums[^"]*">翻译出错 2\/19/);
  assert.match(panel, /role="alert"[^>]*>翻译失败/);
  assert.match(panel, /重试/);
  assert.match(panel, /aria-label="清除当前语言译文"/);
  assert.match(panel, /原文会完整保留/);
  assert.doesNotMatch(render('original', 'error'), /<select|role="alert"/);
});

test('same-language confirmation auto-opens details with switch and force actions', () => {
  const html = renderToStaticMarkup(
    <ReaderTranslationBar
      viewMode="translated"
      targetLang="zh-CN"
      status="confirm_same_lang"
      translatedCount={0}
      totalTranslatable={0}
      error={null}
      isDarkMode={false}
      detectedSourceLang="zh-CN"
      suggestedTargetLang="en"
      onViewModeChange={noop}
      onTargetLangChange={noop}
      onConfirmSameLanguage={noop}
      onTogglePause={noop}
      onRetry={noop}
      onClearTranslations={noop}
    />,
  );
  assert.match(html, /aria-expanded="true"/);
  assert.match(html, /同语种提示/);
  assert.match(html, /role="status"/);
  assert.match(html, /检测到本文主体已是简体中文/);
  assert.match(html, /改译为 English/);
  assert.match(html, /仍要翻译（仅译其他语种段落）/);
  assert.match(html, /原文会完整保留/);
});
