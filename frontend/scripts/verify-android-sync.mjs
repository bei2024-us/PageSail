import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ENTRY_SCRIPT_RE = /assets\/index-[^"'\s]+\.js/;

function readEntryScript(indexPath, label) {
  if (!existsSync(indexPath)) {
    throw new Error(`${label} index.html is missing: ${indexPath}`);
  }
  const html = readFileSync(indexPath, 'utf8');
  const match = html.match(ENTRY_SCRIPT_RE);
  if (!match) {
    throw new Error(`${label} index.html does not reference an assets/index-*.js entry script: ${indexPath}`);
  }
  return match[0];
}

function listMatchingFilesRecursive(rootDir, predicate, prefix = '') {
  if (!existsSync(rootDir)) {
    return [];
  }
  const entries = readdirSync(rootDir, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name),
  );
  const results = [];
  for (const entry of entries) {
    const relPath = prefix ? `${prefix}/${entry.name}` : entry.name;
    const fullPath = join(rootDir, entry.name);
    if (entry.isDirectory()) {
      results.push(...listMatchingFilesRecursive(fullPath, predicate, relPath));
    } else if (entry.isFile() && predicate(relPath)) {
      results.push(relPath);
    }
  }
  return results;
}

function assertSortedListsEqual(distFiles, androidFiles, label) {
  if (distFiles.length === 0) {
    throw new Error(`Expected non-empty ${label} list in dist/`);
  }
  if (androidFiles.length === 0) {
    throw new Error(`Expected non-empty ${label} list in Android assets`);
  }
  const distSet = new Set(distFiles);
  const androidSet = new Set(androidFiles);
  const missingInAndroid = distFiles.filter((file) => !androidSet.has(file));
  const extraInAndroid = androidFiles.filter((file) => !distSet.has(file));
  if (missingInAndroid.length > 0 || extraInAndroid.length > 0) {
    const parts = [];
    if (missingInAndroid.length > 0) {
      parts.push(`missing in Android: ${missingInAndroid.slice(0, 10).join(', ')}`);
    }
    if (extraInAndroid.length > 0) {
      parts.push(`extra in Android: ${extraInAndroid.slice(0, 10).join(', ')}`);
    }
    throw new Error(`${label} mismatch (${parts.join('; ')})`);
  }
}

export function verifyAndroidAssetsSync(distDir, androidPublicDir) {
  const distEntry = readEntryScript(join(distDir, 'index.html'), 'dist');
  const androidEntry = readEntryScript(join(androidPublicDir, 'index.html'), 'Android assets');
  if (distEntry !== androidEntry) {
    throw new Error(
      `Entry script mismatch between dist (${distEntry}) and Android assets (${androidEntry})`,
    );
  }

  const distArtworksDir = join(distDir, 'artworks');
  const androidArtworksDir = join(androidPublicDir, 'artworks');
  if (!existsSync(distArtworksDir) || !existsSync(androidArtworksDir)) {
    throw new Error(
      `artworks directory missing (dist: ${existsSync(distArtworksDir)}, android: ${existsSync(androidArtworksDir)})`,
    );
  }
  const distWebps = listMatchingFilesRecursive(distArtworksDir, (file) => file.endsWith('.webp'));
  const androidWebps = listMatchingFilesRecursive(androidArtworksDir, (file) => file.endsWith('.webp'));
  assertSortedListsEqual(distWebps, androidWebps, 'artworks .webp');

  const distWasmDir = join(distDir, 'pdfjs', 'wasm');
  const androidWasmDir = join(androidPublicDir, 'pdfjs', 'wasm');
  if (!existsSync(distWasmDir) || !existsSync(androidWasmDir)) {
    throw new Error(
      `pdfjs/wasm directory missing (dist: ${existsSync(distWasmDir)}, android: ${existsSync(androidWasmDir)})`,
    );
  }
  const distWasms = listMatchingFilesRecursive(distWasmDir, (file) => file.endsWith('.wasm'));
  const androidWasms = listMatchingFilesRecursive(androidWasmDir, (file) => file.endsWith('.wasm'));
  assertSortedListsEqual(distWasms, androidWasms, 'pdfjs/wasm .wasm');

  const distMaps = listMatchingFilesRecursive(distDir, (file) => file.endsWith('.map'));
  if (distMaps.length > 0) {
    throw new Error(`Source maps found in dist/: ${distMaps.slice(0, 10).join(', ')}`);
  }
  const androidMaps = listMatchingFilesRecursive(androidPublicDir, (file) => file.endsWith('.map'));
  if (androidMaps.length > 0) {
    throw new Error(`Source maps found in Android assets: ${androidMaps.slice(0, 10).join(', ')}`);
  }

  return {
    entry: distEntry,
    artworksCount: distWebps.length,
    wasmCount: distWasms.length,
    wasmFiles: distWasms,
  };
}

const isDirectExecution =
  process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;

if (isDirectExecution) {
  const frontendDir = fileURLToPath(new URL('../', import.meta.url));
  const distDir = process.argv[2] ? resolve(process.argv[2]) : join(frontendDir, 'dist');
  const androidPublicDir = process.argv[3]
    ? resolve(process.argv[3])
    : join(frontendDir, 'android', 'app', 'src', 'main', 'assets', 'public');

  try {
    const summary = verifyAndroidAssetsSync(distDir, androidPublicDir);
    console.log(
      `[Android Sync OK] entry=${summary.entry} artworks=${summary.artworksCount} wasm=${summary.wasmCount} (${summary.wasmFiles.join(', ')}) maps=0`,
    );
  } catch (error) {
    console.error(`[Android Sync FAILED] ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}
