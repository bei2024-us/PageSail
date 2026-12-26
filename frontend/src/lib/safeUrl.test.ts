import assert from 'node:assert/strict';
import test from 'node:test';

import { sanitizeExternalHref } from './safeUrl';

Object.defineProperty(globalThis, 'window', {
  configurable: true,
  value: {
    location: {
      href: 'https://readverse.example/reader/doc-1',
    },
  },
});

test('sanitizeExternalHref allows safe absolute and same-origin relative links', () => {
  assert.equal(sanitizeExternalHref('https://example.com/article'), 'https://example.com/article');
  assert.equal(sanitizeExternalHref('/notes/1#p2'), '/notes/1#p2');
  assert.equal(sanitizeExternalHref('#p2'), '#p2');
  assert.equal(sanitizeExternalHref('mailto:hello@example.com'), 'mailto:hello@example.com');
});

test('sanitizeExternalHref rejects active or unsupported schemes', () => {
  assert.equal(sanitizeExternalHref('javascript:alert(1)'), undefined);
  assert.equal(sanitizeExternalHref('data:text/html,<script>alert(1)</script>'), undefined);
  assert.equal(sanitizeExternalHref('file:///etc/passwd'), undefined);
  assert.equal(sanitizeExternalHref('//evil.example/path'), undefined);
  assert.equal(sanitizeExternalHref('/.//evil.example/path'), undefined);
});
