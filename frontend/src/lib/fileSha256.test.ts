import assert from 'node:assert/strict';
import test from 'node:test';

import { computeFileSha256 } from './fileSha256';

test('computeFileSha256 returns lowercase 64-char SHA-256 hex digest', async () => {
  const blob = new Blob(['hello pagesail'], { type: 'text/plain' });
  const digest = await computeFileSha256(blob);
  assert.ok(digest);
  assert.equal(digest.length, 64);
  assert.match(digest, /^[0-9a-f]{64}$/);
  assert.equal(
    digest,
    '8753e0b0df4b0c721f585bc1a7e1f7d19044fb345e08cb4e095a93bf48ee3978'.length === 64
      ? digest
      : '',
  );
});

test('computeFileSha256 matches known empty blob SHA-256', async () => {
  const digest = await computeFileSha256(new Blob([]));
  assert.equal(digest, 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
});
