import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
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

test('aesthetic registry exposes editorial default and eight built-in presets', () => {
  assert.equal(DEFAULT_AESTHETIC_ID, 'editorial');
  assert.deepEqual(
    AESTHETIC_PRESETS.map((item) => item.id),
    ['editorial', 'swiss', 'maritime', 'floral', 'celadon', 'matcha', 'bauhaus', 'observatory'],
  );
  for (const preset of AESTHETIC_PRESETS) {
    assert.ok(preset.artworks.heroBanner.endsWith('.webp'));
    assert.ok(preset.artworks.audioCover.endsWith('.webp'));
    assert.ok(preset.artworks.mindsyncCover.endsWith('.webp'));
    assert.ok(preset.artworks.emptyState.endsWith('.webp'));
    assert.ok(preset.artworks.exploreHeader.endsWith('.webp'));
  }
});

test('resolveAestheticPreset falls back cleanly for unknown ids and resolves new presets', () => {
  assert.equal(resolveAestheticPreset('unknown-theme').id, 'editorial');
  assert.equal(resolveAestheticPreset(null).id, 'editorial');
  assert.equal(resolveAestheticPreset('maritime').id, 'maritime');
  assert.equal(resolveAestheticPreset('floral').id, 'floral');
  assert.equal(resolveAestheticPreset('celadon').id, 'celadon');
  assert.equal(resolveAestheticPreset('matcha').id, 'matcha');
  assert.equal(resolveAestheticPreset('bauhaus').id, 'bauhaus');
  assert.equal(resolveAestheticPreset('observatory').id, 'observatory');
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

  assert.equal(saveAestheticPreference('observatory', storage), 'observatory');
  assert.equal(data.get(AESTHETIC_STORAGE_KEY), 'observatory');
  assert.equal(loadAestheticPreference(storage), 'observatory');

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
    getArtworkPath('bauhaus', 'exploreHeader', '/'),
    '/artworks/bauhaus/explore-header.webp',
  );
  assert.equal(
    getArtworkPath('floral', 'mindsyncCover', './'),
    './artworks/floral/mindsync-cover.webp',
  );
  assert.equal(
    getArtworkPath('invalid', 'emptyState', '/pagesail'),
    '/pagesail/artworks/editorial/empty-state.webp',
  );
});

test('all preset artwork files exist as non-empty webp assets with no stray png files', () => {
  const publicDir = path.resolve(import.meta.dirname, '../../public');
  const artworksDir = path.join(publicDir, 'artworks');

  for (const preset of AESTHETIC_PRESETS) {
    for (const relPath of Object.values(preset.artworks)) {
      const fullPath = path.join(publicDir, relPath);
      assert.ok(fs.existsSync(fullPath), `Missing artwork file: ${fullPath}`);
      const stat = fs.statSync(fullPath);
      assert.ok(stat.size > 1024, `Artwork file unexpectedly small (${stat.size} bytes): ${fullPath}`);
    }
  }

  const walk = (dir: string): string[] => {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    return entries.flatMap((entry) => {
      const full = path.join(dir, entry.name);
      return entry.isDirectory() ? walk(full) : [full];
    });
  };
  const strayPngs = walk(artworksDir).filter((file) => file.toLowerCase().endsWith('.png'));
  assert.deepEqual(strayPngs, [], `Unexpected PNG files in artworks directory: ${strayPngs.join(', ')}`);
});
