import assert from 'node:assert/strict';
import test from 'node:test';

import { shouldPollMindSyncArchives } from './mindSyncPolling';

test('failed and completed archives stop polling, active jobs keep it running', () => {
  assert.equal(shouldPollMindSyncArchives([{ status: 'failed' }]), false);
  assert.equal(shouldPollMindSyncArchives([{ status: 'ready' }, { status: 'failed' }]), false);
  assert.equal(shouldPollMindSyncArchives([{ status: 'ready' }, { status: 'pending' }]), true);
  assert.equal(shouldPollMindSyncArchives([{ status: 'failed' }, { status: 'processing' }]), true);
});
