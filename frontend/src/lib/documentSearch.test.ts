import assert from 'node:assert/strict';
import test from 'node:test';
import { searchDocuments } from './documentSearch';
import type { DocumentItem } from '../types/document';

const documents = [
  { id: 'a', title: '向量检索笔记', content_preview: '介绍索引' },
  { id: 'b', title: '阅读体验', content_preview: '关于批注与目录' },
] as DocumentItem[];

test('home search returns actual matching documents and no fixed demo entries', () => {
  assert.deepEqual(searchDocuments(documents, '检索').map((item) => item.id), ['a']);
  assert.deepEqual(searchDocuments(documents, '批注').map((item) => item.id), ['b']);
  assert.deepEqual(searchDocuments(documents, '不存在'), []);
});
