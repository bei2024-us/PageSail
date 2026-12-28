import assert from 'node:assert/strict';
import test from 'node:test';

import type { DocumentItem } from '../types/document';
import {
  buildOfflineNodeEvidence,
  compactEvidenceSnippet,
  countVariantHits,
  buildSearchVariants,
} from './insightEvidence';

const makeDoc = (id: string, title: string, raw_content: string): DocumentItem => ({
  id,
  device_uuid: '11111111-1111-4111-8111-111111111111',
  title,
  raw_content,
  created_at: '2026-12-28T00:00:00Z',
});

test('offline evidence enforces ASCII word boundaries and deduplicates case variants', () => {
  const variants = buildSearchVariants('RAG');
  assert.equal(countVariantHits('This paragraph explains nothing.', variants), 0);
  assert.equal(countVariantHits('We combine RAG with BM25.', variants), 1);
  assert.equal(countVariantHits('rag helps search', variants), 1);
});

test('offline evidence rejects zero-hit documents instead of fabricating evidence', () => {
  const evidence = buildOfflineNodeEvidence('RAG', [
    makeDoc('d1', 'Unrelated paragraph', 'This paragraph discusses cooking recipes only.'),
    makeDoc('d2', 'Hybrid Search Note', 'Using RAG with lexical fallback improves recall.'),
  ]);
  assert.equal(evidence.length, 1);
  assert.equal(evidence[0]?.docId, 'd2');
  assert.equal(evidence[0]?.relevance, '正文命中');
});

test('compactEvidenceSnippet centers around late matches', () => {
  const longText = `${'前文'.repeat(90)}关键概念RAG出现在这里${'后文'.repeat(30)}`;
  const idx = longText.indexOf('RAG');
  const snippet = compactEvidenceSnippet(longText, 80, [idx, idx + 3]);
  assert.ok(snippet.includes('RAG'));
  assert.ok(snippet.startsWith('...'));
});
