import assert from 'node:assert/strict';
import test from 'node:test';
import {
  AESTHETIC_PRESETS,
  AESTHETIC_STORAGE_KEY,
  DEFAULT_AESTHETIC_ID,
  getArtworkPath,
  loadAestheticPreference,
  resolveAestheticPreset,
  saveAestheticPreference,
} from './aestheticPreferences';

test('aesthetic registry exposes editorial default and three built-in presets', () => {
  assert.equal(DEFAULT_AESTHETIC_ID, 'editorial');
  assert.deepEqual(
    AESTHETIC_PRESETS.map((item) => item.id),
    ['editorial', 'swiss', 'maritime'],
  );
  for (const preset of AESTHETIC_PRESETS) {
    assert.ok(preset.artworks.heroBanner.endsWith('.webp'));
    assert.ok(preset.artworks.audioCover.endsWith('.webp'));
    assert.ok(preset.artworks.mindsyncCover.endsWith('.webp'));
    assert.ok(preset.artworks.emptyState.endsWith('.webp'));
    assert.ok(preset.artworks.exploreHeader.endsWith('.webp'));
  }
});

test('resolveAestheticPreset falls back cleanly for unknown ids', () => {
  assert.equal(resolveAestheticPreset('unknown-theme').id, 'editorial');
  assert.equal(resolveAestheticPreset(null).id, 'editorial');
  assert.equal(resolveAestheticPreset('maritime').id, 'maritime');
});

test('load/save aesthetic preference round-trips and ignores invalid values', () => {
  const data = new Map<string, string>();
  const storage = {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => {
      data.set(key, value);
    },
  };

  assert.equal(loadAestheticPreference(storage), 'editorial');
  assert.equal(saveAestheticPreference('swiss', storage), 'swiss');
  assert.equal(data.get(AESTHETIC_STORAGE_KEY), 'swiss');
  assert.equal(loadAestheticPreference(storage), 'swiss');

  data.set(AESTHETIC_STORAGE_KEY, 'not-a-preset');
  assert.equal(loadAestheticPreference(storage), 'editorial');
});

test('getArtworkPath resolves relative to baseUrl for web and Capacitor', () => {
  assert.equal(
    getArtworkPath('editorial', 'heroBanner', '/'),
    '/artworks/editorial/hero-banner.webp',
  );
  assert.equal(
    getArtworkPath('maritime', 'audioCover', './'),
    './artworks/maritime/audio-cover.webp',
  );
  assert.equal(
    getArtworkPath('invalid', 'emptyState', '/pagesail'),
    '/pagesail/artworks/editorial/empty-state.webp',
  );
});
