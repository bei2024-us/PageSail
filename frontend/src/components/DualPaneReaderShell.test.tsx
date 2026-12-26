import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

test('split mode toggle stays hidden below lg after tailwind merge', () => {
  const source = readFileSync(new URL('./DualPaneReaderShell.tsx', import.meta.url), 'utf8');
  assert.match(
    source,
    /className=\{cn\(buttonClass\(layoutMode === 'split'\), 'hidden lg:inline-flex'\)\}/,
  );
  assert.doesNotMatch(
    source,
    /className=\{cn\('hidden lg:inline-flex', buttonClass\(layoutMode === 'split'\)\)\}/,
  );
});
