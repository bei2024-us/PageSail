import assert from 'node:assert/strict';
import test from 'node:test';
import { sharedUrl } from './sharedUrl.ts';

test('ignores internal Aliyun OSS mineru-images, sources, podcasts, and voice-notes URLs', () => {
  assert.equal(
    sharedUrl('![Figure 1](https://pagesail-tts-test-123456.oss-cn-beijing.aliyuncs.com/mineru-images/20261225-fig1.jpg?x-oss-signature=abc)'),
    null,
  );
  assert.equal(
    sharedUrl('原件地址：https://pagesail-tts-test-123456.oss-cn-beijing.aliyuncs.com/sources/dev-1/doc-1.pdf'),
    null,
  );
  assert.equal(
    sharedUrl('原始语音：https://pagesail-tts-test-123456.oss-cn-beijing.aliyuncs.com/voice-notes/dev-1/note.wav'),
    null,
  );
  assert.equal(
    sharedUrl('播客音频：https://pagesail-tts-test-123456.oss-cn-beijing.aliyuncs.com/podcasts/dev-1/pod.wav'),
    null,
  );
});

test('extracts genuine external link even when internal OSS image appears earlier', () => {
  const markdown = [
    '![Figure 1](https://pagesail-tts-test-123456.oss-cn-beijing.aliyuncs.com/mineru-images/abc.jpg)',
    '来源链接：https://arxiv.org/abs/2106.09685。',
  ].join('\n');
  assert.equal(sharedUrl(markdown), 'https://arxiv.org/abs/2106.09685');
});

test('still extracts normal short shared bookmark URLs', () => {
  assert.equal(sharedUrl('推荐阅读 https://example.com/post?id=42'), 'https://example.com/post?id=42');
  assert.equal(sharedUrl('没有任何链接的笔记'), null);
});
