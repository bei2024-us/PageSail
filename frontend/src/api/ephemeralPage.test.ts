import assert from 'node:assert/strict';
import test from 'node:test';
import { processEphemeralPages } from './ephemeralPage';

test('processEphemeralPages 未经用户确认外发披露时直接拒绝且不调用 fetch', async () => {
  const originalFetch = globalThis.fetch;
  let called = false;
  globalThis.fetch = (async () => {
    called = true;
    throw new Error('fetch should not be called');
  }) as typeof fetch;

  try {
    await assert.rejects(
      processEphemeralPages(
        {
          mode: 'summary',
          pages: [{ page_number: 1, text: 'sample text' }],
        },
        { userConfirmedDisclosure: false },
      ),
      /确认外发范围/,
    );
    assert.equal(called, false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
