import assert from 'node:assert/strict';
import test from 'node:test';
import { searchRecall } from './recall';

const doc = {
  id: 'writing', title: '英语', device_uuid: 'a', created_at: null,
  raw_content: '传统文化的表达\n\nFilms bring traditional culture to more people. 传统文化。',
};

test('补充关键词提高双语原句排名，只返回当前设备的其他完整文档', () => {
  const hits = searchRecall([
    doc, { ...doc, id: 'current' }, { ...doc, id: 'preview', content_is_preview: true },
    { ...doc, id: 'private', device_uuid: 'b' },
  ], 'current', 'a', '传统文化', 'TRADITIONAL CULTURE');
  assert.equal(hits.length, 2);
  assert.ok(hits.every(hit => hit.docId === 'writing'));
  assert.match(hits[0].excerpt, /^Films/);
});

test('允许英文关键词单独召回，找不到时不补造答案', () => {
  const english = { ...doc, raw_content: 'Preserve cultural heritage.' };
  assert.equal(searchRecall([english], 'other', 'a', '文化遗产', 'heritage').length, 1);
  assert.deepEqual(searchRecall([english], 'other', 'a', '文化遗产', ''), []);
});
