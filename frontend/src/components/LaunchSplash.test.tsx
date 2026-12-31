import assert from 'node:assert/strict';
import test from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  LAUNCH_SPLASH_SESSION_KEY,
  LaunchSplash,
  markLaunchSplashShown,
  shouldShowLaunchSplash,
} from './LaunchSplash';

test('LaunchSplash renders brand copy and accessible skip button when open', () => {
  const html = renderToStaticMarkup(<LaunchSplash open onComplete={() => {}} />);
  assert.match(html, /data-testid="launch-splash"/);
  assert.match(html, /aria-label="页航启动动画"/);
  assert.match(html, /页航/);
  assert.match(html, /PageSail/);
  assert.match(html, /在长文深处，与旧知重逢/);
  assert.match(html, /aria-label="跳过启动动画"/);
  assert.match(html, /min-h-\[44px\]/);
});

test('LaunchSplash renders empty markup when closed', () => {
  const html = renderToStaticMarkup(<LaunchSplash open={false} onComplete={() => {}} />);
  assert.equal(html, '');
});

test('shouldShowLaunchSplash respects sessionStorage and ?splash=1 override', () => {
  const store = new Map<string, string>();
  const prevWindow = (globalThis as Record<string, unknown>).window;
  try {
    (globalThis as Record<string, unknown>).window = {
      location: { search: '' },
      sessionStorage: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => store.set(k, v),
      },
    };
    assert.equal(shouldShowLaunchSplash(), true);
    markLaunchSplashShown();
    assert.equal(store.get(LAUNCH_SPLASH_SESSION_KEY), '1');
    assert.equal(shouldShowLaunchSplash(), false);

    ((globalThis as Record<string, unknown>).window as { location: { search: string } }).location.search = '?splash=1';
    assert.equal(shouldShowLaunchSplash(), true);

    // Restricted WebView where sessionStorage throws must degrade safely without throwing.
    ((globalThis as Record<string, unknown>).window as { location: { search: string }; sessionStorage: unknown }).location.search = '';
    ((globalThis as Record<string, unknown>).window as { sessionStorage: unknown }).sessionStorage = {
      getItem: () => { throw new Error('SecurityError'); },
      setItem: () => { throw new Error('SecurityError'); },
    };
    assert.equal(shouldShowLaunchSplash(), false);
    markLaunchSplashShown();
  } finally {
    if (prevWindow === undefined) {
      delete (globalThis as Record<string, unknown>).window;
    } else {
      (globalThis as Record<string, unknown>).window = prevWindow;
    }
  }
});
