import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { verifyAndroidAssetsSync } from './verify-android-sync.mjs';

function createFixtureRoot(fn: (root: string, distDir: string, androidDir: string) => void) {
  const root = mkdtempSync(join(tmpdir(), 'pagesail-android-sync-'));
  const distDir = join(root, 'dist');
  const androidDir = join(root, 'android-public');
  try {
    for (const dir of [distDir, androidDir]) {
      mkdirSync(join(dir, 'artworks'), { recursive: true });
      mkdirSync(join(dir, 'pdfjs', 'wasm'), { recursive: true });
      writeFileSync(
        join(dir, 'index.html'),
        '<!doctype html><html><head><script type="module" src="/assets/index-abc123.js"></script></head><body></body></html>',
      );
      writeFileSync(join(dir, 'artworks', 'cover-01.webp'), 'webp-data');
      writeFileSync(join(dir, 'artworks', 'cover-02.webp'), 'webp-data');
      writeFileSync(join(dir, 'pdfjs', 'wasm', 'openjpeg.wasm'), 'wasm-data');
      writeFileSync(join(dir, 'pdfjs', 'wasm', 'jbig2.wasm'), 'wasm-data');
    }
    fn(root, distDir, androidDir);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

describe('verifyAndroidAssetsSync', () => {
  it('passes when entry script, webp artworks, wasm files match and no source maps exist', () => {
    createFixtureRoot((_root, distDir, androidDir) => {
      const summary = verifyAndroidAssetsSync(distDir, androidDir);
      assert.equal(summary.entry, 'assets/index-abc123.js');
      assert.equal(summary.artworksCount, 2);
      assert.equal(summary.wasmCount, 2);
      assert.deepEqual(summary.wasmFiles, ['jbig2.wasm', 'openjpeg.wasm']);
    });
  });

  it('fails when index.html entry bundle hashes diverge', () => {
    createFixtureRoot((_root, distDir, androidDir) => {
      writeFileSync(
        join(androidDir, 'index.html'),
        '<!doctype html><html><head><script type="module" src="/assets/index-stale999.js"></script></head><body></body></html>',
      );
      assert.throws(() => verifyAndroidAssetsSync(distDir, androidDir), /Entry script mismatch/);
    });
  });

  it('fails when an artwork .webp or pdfjs .wasm file is missing in Android assets', () => {
    createFixtureRoot((_root, distDir, androidDir) => {
      rmSync(join(androidDir, 'artworks', 'cover-02.webp'));
      assert.throws(() => verifyAndroidAssetsSync(distDir, androidDir), /artworks \.webp mismatch/);
    });
    createFixtureRoot((_root, distDir, androidDir) => {
      rmSync(join(androidDir, 'pdfjs', 'wasm', 'jbig2.wasm'));
      assert.throws(() => verifyAndroidAssetsSync(distDir, androidDir), /pdfjs\/wasm \.wasm mismatch/);
    });
  });

  it('fails when a .map source map file leaks into dist or Android assets', () => {
    createFixtureRoot((_root, distDir, androidDir) => {
      mkdirSync(join(distDir, 'assets'), { recursive: true });
      writeFileSync(join(distDir, 'assets', 'index-abc123.js.map'), '{}');
      assert.throws(() => verifyAndroidAssetsSync(distDir, androidDir), /Source maps found in dist/);
    });
    createFixtureRoot((_root, distDir, androidDir) => {
      mkdirSync(join(androidDir, 'assets'), { recursive: true });
      writeFileSync(join(androidDir, 'assets', 'index-abc123.js.map'), '{}');
      assert.throws(() => verifyAndroidAssetsSync(distDir, androidDir), /Source maps found in Android assets/);
    });
  });
});
