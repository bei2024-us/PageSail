import assert from 'node:assert/strict';
import test from 'node:test';

import {
  extractDegradedMetaFromContent,
  isDegradedDocument,
  resolveDegradedNotice,
  resolveDegradedReasonLabel,
} from './degradedDocument';

const degradedPlaceholderContent = [
  '# 网页导入需手动处理',
  '',
  '网页导入已降级保存。',
  '',
  '- 来源：https://example.com/article',
  '- 站点：example.com',
  '- 原因：正文内容过短，可能不是有效文章正文，已降级保存。',
  '- 原因码：too_short',
  '- 正文长度：42',
  '- 样板信息分数：0.10',
  '- 重复行比例：0.00',
  '',
  '请打开原网页确认内容后，再尝试重新导入或手动保存正文。',
].join('\n');

test('isDegradedDocument 命中 parse_status 或 quality_status 任一 degraded', () => {
  assert.equal(isDegradedDocument({ parse_status: 'degraded' }), true);
  assert.equal(isDegradedDocument({ parse_status: 'ready', quality_status: 'degraded' }), true);
  assert.equal(isDegradedDocument({ parse_status: ' Degraded ' }), true);
});

test('isDegradedDocument 对 ready/error/空文档不误报', () => {
  assert.equal(isDegradedDocument({ parse_status: 'ready', quality_status: 'ready' }), false);
  assert.equal(isDegradedDocument({ parse_status: 'error' }), false);
  assert.equal(isDegradedDocument(null), false);
  assert.equal(isDegradedDocument({}), false);
});

test('extractDegradedMetaFromContent 能从降级占位正文回读原因与原因码', () => {
  const meta = extractDegradedMetaFromContent(degradedPlaceholderContent);
  assert.equal(meta.reasonCode, 'too_short');
  assert.equal(meta.reason, '正文内容过短，可能不是有效文章正文，已降级保存。');
});

test('extractDegradedMetaFromContent 对普通正文与 unknown 原因码返回空', () => {
  assert.deepEqual(extractDegradedMetaFromContent('普通文章正文，没有元信息。'), {
    reason: null,
    reasonCode: null,
  });
  assert.equal(
    extractDegradedMetaFromContent('- 原因码：unknown').reasonCode,
    null,
  );
  assert.deepEqual(extractDegradedMetaFromContent(null), { reason: null, reasonCode: null });
});

test('resolveDegradedReasonLabel 映射已知原因码并对未知码给默认说明', () => {
  assert.match(resolveDegradedReasonLabel('too_short'), /正文过短/);
  assert.match(resolveDegradedReasonLabel('LOGIN_REQUIRED'), /登录/);
  assert.match(resolveDegradedReasonLabel('mystery_code'), /未能完整抓取网页正文/);
  assert.match(resolveDegradedReasonLabel(null), /未能完整抓取网页正文/);
});

test('resolveDegradedNotice 只对降级文档给出提示', () => {
  const notice = resolveDegradedNotice({
    parse_status: 'degraded',
    raw_content: degradedPlaceholderContent,
  });
  assert.ok(notice);
  assert.equal(notice.reasonCode, 'too_short');
  assert.match(notice.friendlyLabel, /正文过短/);
  assert.match(notice.reasonText || '', /已降级保存/);

  assert.equal(
    resolveDegradedNotice({ parse_status: 'ready', raw_content: '正常正文' }),
    null,
  );
});

test('resolveDegradedNotice 优先使用文档字段中的 quality_reason_code', () => {
  const notice = resolveDegradedNotice({
    parse_status: 'degraded',
    quality_reason_code: 'anti_bot',
    raw_content: degradedPlaceholderContent,
  });
  assert.ok(notice);
  assert.equal(notice.reasonCode, 'anti_bot');
  assert.match(notice.friendlyLabel, /反爬/);
});
