import assert from 'node:assert/strict';
import test from 'node:test';
import { isRetryableUploadReplayError } from './uploadRetryClassifier';

for (const error of ['502 Bad Gateway', '503 Service Unavailable', '504 Gateway Timeout', '429 Too Many Requests', 'API request timed out']) {
  test(`${error} is retryable for file and link`, () => {
    assert.equal(isRetryableUploadReplayError(error, 'file'), true);
    assert.equal(isRetryableUploadReplayError(error, 'link'), true);
  });
}
for (const error of ['400 Bad Request', '413 Payload Too Large', '422 Unprocessable Entity', '401 Unauthorized', '404 Not Found']) {
  test(`${error} is permanent for every upload kind`, () => {
    for (const kind of ['file', 'link', 'text', 'voice'] as const) assert.equal(isRetryableUploadReplayError(error, kind), false);
  });
}
