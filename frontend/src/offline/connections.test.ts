import test from 'node:test';
import assert from 'node:assert/strict';
import { samples } from '../lib/experience.mjs';
import { buildConnections } from './connections';

const docs = samples.map((doc, i) => ({ ...doc, id: String(i), device_uuid: 'me', created_at: null }));

test('中文选文通过自己的词条指向纯英文材料，删除词条后不臆造翻译', () => {
  const query = '向世界介绍中国传统文化';
  const [hit] = buildConnections(docs, 'me', '3')(query);
  assert.equal(hit.via?.docId, '5');
  assert.equal(hit.docId, '4');
  assert.match(hit.excerpt, /Short films/);
  assert.equal(buildConnections(docs.slice(0, 5), 'me', '3')(query).length, 0);
});

test('设备不匹配、降级或仅有预览的词条不能充当桥梁', () => {
  for (const override of [{device_uuid:'other'}, {parse_status:'degraded'}, {content_is_preview:true}]) {
    const subset = [...docs.slice(0, 5), { ...docs[5], ...override }];
    assert.equal(buildConnections(subset, 'me', '3')('传统文化').length, 0);
  }
});

test('缓存案例关联到另一篇的具体段落，排除本文', () => {
  const result = buildConnections(docs, 'me', '0')(samples[0].raw_content.split('\n\n')[2]);
  assert.equal(result[0].docId, '1');
  assert.match(result[0].excerpt, /请求 A/);
  assert.ok(result.every(item => item.docId !== '0'));
});
