import assert from 'node:assert/strict';
import test from 'node:test';
import { sharedUrl } from './sharedUrl';
import { articleSample, scheduleExploration, splitDirections, takeExploration } from './exploration';

test('识别分享文案和短链，拒绝非公开网址及带凭据的网址', () => {
  assert.equal(sharedUrl('【数据库课程】 https://b23.tv/demo?a=1&b=2。来自哔哩哔哩'), 'https://b23.tv/demo?a=1&b=2');
  for (const value of ['只有一段文字', 'http://localhost/a', 'https://user:pw@example.com', 'file:///a']) {
    assert.equal(sharedUrl(value), null);
  }
});

test('摘录保留首中尾，卡片剥离来源行', () => {
  const excerpt = articleSample('开头' + '中'.repeat(900) + '结尾');
  assert.ok(excerpt.length <= 420 && excerpt.startsWith('开头') && excerpt.endsWith('结尾'));
  assert.deepEqual(splitDirections('建议如下\n1. 前提\n2. 反例\n3. 应用\n来源：文章'), ['前提','反例','应用']);
  assert.throws(() => splitDirections('  '));
});

test('仅对用户选择的文档触发一次自动探索', () => {
  scheduleExploration('target');
  assert.equal(takeExploration('other'), false);
  assert.equal(takeExploration('target'), true);
  assert.equal(takeExploration('target'), false);
});
