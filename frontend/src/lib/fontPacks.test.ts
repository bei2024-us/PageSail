import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ACTIVE_FONT_STORAGE_KEY,
  BUILTIN_AND_CATALOG_FONT_PACKS,
  LATIN_FONT_STORAGE_KEY,
  LOCAL_FONTS_STORAGE_KEY,
  applyFontPackToDocument,
  buildFontCssValue,
  formatFontBytes,
  getAllFontPackDefinitions,
  loadActiveFontPackId,
  loadActiveLatinFontId,
  saveActiveFontPackId,
  saveActiveLatinFontId,
  saveLocalFontPacks,
} from './fontPacks';

function createMemoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
    removeItem: (k: string) => {
      map.delete(k);
    },
    raw: map,
  };
}

test('font pack catalog exposes built-in offline default and SIL OFL downloadable packs', () => {
  assert.ok(BUILTIN_AND_CATALOG_FONT_PACKS.length >= 4);
  assert.equal(BUILTIN_AND_CATALOG_FONT_PACKS[0].id, 'builtin-default');
  assert.equal(BUILTIN_AND_CATALOG_FONT_PACKS[0].source, 'builtin');
  const remote = BUILTIN_AND_CATALOG_FONT_PACKS.filter((p) => p.source === 'remote');
  assert.ok(remote.length >= 3);
  for (const pack of remote) {
    assert.ok(pack.url?.startsWith('https://'));
    assert.ok(pack.license.includes('OFL'));
  }
});

test('active font pack id persists and falls back to builtin-default for unknown id', () => {
  const storage = createMemoryStorage();
  assert.equal(loadActiveFontPackId(storage), 'builtin-default');
  saveActiveFontPackId('lxgw-wenkai', storage);
  assert.equal(loadActiveFontPackId(storage), 'lxgw-wenkai');
  storage.raw.set(ACTIVE_FONT_STORAGE_KEY, 'missing-font');
  assert.equal(loadActiveFontPackId(storage), 'builtin-default');
});

test('local imported font packs merge into definitions and persist', () => {
  const storage = createMemoryStorage();
  saveLocalFontPacks(
    [
      {
        id: 'local-123',
        name: '我的藏书体',
        englishName: 'Local · .WOFF2',
        familyName: 'PageSail Local local-123',
        fallbackStack: 'serif',
        description: '本地导入',
        license: '本机导入',
        source: 'local',
      },
    ],
    storage,
  );
  assert.ok(storage.raw.has(LOCAL_FONTS_STORAGE_KEY));
  const all = getAllFontPackDefinitions(storage);
  assert.ok(all.some((p) => p.id === 'local-123' && p.name === '我的藏书体'));
  saveActiveFontPackId('local-123', storage);
  assert.equal(loadActiveFontPackId(storage), 'local-123');
});

test('applyFontPackToDocument guards minimal mocks and updates/clears CSS variables cleanly', () => {
  // Minimal mock (like useAppStore.test.ts) must not throw
  assert.doesNotThrow(() => applyFontPackToDocument(BUILTIN_AND_CATALOG_FONT_PACKS[1], {} as HTMLElement));

  const props = new Map<string, string>();
  const mockRoot = {
    dataset: {} as DOMStringMap,
    style: {
      setProperty: (k: string, v: string) => {
        props.set(k, v);
      },
      removeProperty: (k: string) => {
        props.delete(k);
      },
    },
  } as unknown as HTMLElement;

  const wenkai = BUILTIN_AND_CATALOG_FONT_PACKS[1];
  applyFontPackToDocument(wenkai, mockRoot);
  assert.equal(props.get('--ps-font-reading'), buildFontCssValue(wenkai));
  assert.equal(props.get('--ps-font-display-override'), buildFontCssValue(wenkai));
  assert.equal(mockRoot.dataset.fontPack, 'lxgw-wenkai');

  applyFontPackToDocument(BUILTIN_AND_CATALOG_FONT_PACKS[0], mockRoot);
  assert.equal(props.has('--ps-font-reading'), false);
  assert.equal(props.has('--ps-font-display-override'), false);
  assert.equal(mockRoot.dataset.fontPack, undefined);
});

test('formatFontBytes formats KB and MB cleanly', () => {
  assert.equal(formatFontBytes(null), '—');
  assert.equal(formatFontBytes(512 * 1024), '512 KB');
  assert.equal(formatFontBytes(1.5 * 1024 * 1024), '1.5 MB');
});

test('latin font pairing defaults to times and overrides css variable cleanly', () => {
  const storage = createMemoryStorage();
  assert.equal(loadActiveLatinFontId(storage), 'times');
  saveActiveLatinFontId('georgia', storage);
  assert.equal(loadActiveLatinFontId(storage), 'georgia');
  assert.equal(storage.raw.get(LATIN_FONT_STORAGE_KEY), 'georgia');

  const props = new Map<string, string>();
  const mockRoot = {
    dataset: {} as DOMStringMap,
    style: {
      setProperty: (k: string, v: string) => {
        props.set(k, v);
      },
      removeProperty: (k: string) => {
        props.delete(k);
      },
    },
  } as unknown as HTMLElement;

  applyFontPackToDocument(BUILTIN_AND_CATALOG_FONT_PACKS[0], mockRoot, 'georgia');
  assert.match(props.get('--ps-font-latin-override') || '', /Georgia/);
  assert.equal(mockRoot.dataset.latinFont, 'georgia');

  applyFontPackToDocument(BUILTIN_AND_CATALOG_FONT_PACKS[0], mockRoot, 'times');
  assert.equal(props.has('--ps-font-latin-override'), false);
  assert.equal(mockRoot.dataset.latinFont, 'times');
});
