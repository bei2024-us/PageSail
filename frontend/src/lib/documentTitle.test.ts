import assert from 'node:assert/strict';
import test from 'node:test';

import {
  formatCompactDocumentId,
  formatReadableDocumentTitle,
} from './documentTitle';

test('cleans markdown images, empty links and navigation noise from titles', () => {
  assert.equal(
    formatReadableDocumentTitle(
      '![Image 1](https://example.com/logo.png) [跳至主要内容](#main) SQLite Language',
      'https://sqlite.org/lang.html',
    ),
    'SQLite Language',
  );
  assert.equal(
    formatReadableDocumentTitle('[](javascript:void(0))', 'https://developer.android.com/develop/ui'),
    'Android Developers · develop',
  );
});

test('formats long document ids without losing their distinguishing suffix', () => {
  assert.equal(formatCompactDocumentId('06f8aad1-1234-5678-9012-abcdef005100'), '06f8aad1...5100');
});

test('preserves math interiors while cleaning and capping document titles', () => {
  assert.equal(formatReadableDocumentTitle('推导 $W_0$ 的 LoRA 讲义'), '推导 $W_0$ 的 LoRA 讲义');
  assert.equal(formatReadableDocumentTitle('$a_i * b_j > c$ 结论'), '$a_i * b_j > c$ 结论');
});
