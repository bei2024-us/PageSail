import assert from 'node:assert/strict';
import test from 'node:test';

import {
  __resetRagUserFeedbackForTests,
  appendRagUserEvent,
  exportRagUserEventsJson,
  getRagUserEventSummary,
  readRagUserEvents,
  summarizeRagHitsForUserEvent,
} from './userRagFeedback';
import { DEFAULT_BYOK_CONFIG, saveByokConfig } from '../lib/byokPreferences';

const createLocalStorageMock = () => {
  const store = new Map<string, string>();
  return {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, value);
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
    clear: () => {
      store.clear();
    },
  };
};

test.beforeEach(() => {
  const localStorage = createLocalStorageMock();
  localStorage.setItem('readverse_device_uuid', 'device-user-loop');
  (globalThis as { window?: unknown }).window = { localStorage };
  __resetRagUserFeedbackForTests();
});

test.afterEach(() => {
  __resetRagUserFeedbackForTests();
});

test('appendRagUserEvent persists offline RAG exposure events with compact hit previews', () => {
  const hits = summarizeRagHitsForUserEvent([
    {
      doc_id: 'doc-1',
      chunk_id: 'chunk-1',
      content: `${'端侧语义检索 '.repeat(80)}尾部内容`,
      score: 0.42,
      embedding_score: 0.51,
      rerank_score: null,
      rag_hit_source: 'on_device_vector',
      section_title: '端侧 RAG',
      content_type: 'paragraph',
    },
  ]);

  const event = appendRagUserEvent({
    kind: 'rag_exposure',
    documentId: 'current-doc',
    documentTitle: '真实用户阅读文章',
    paragraphId: 'p3',
    paragraphPreview: '当前段落正文',
    hitSource: 'on_device_vector',
    hitCount: 1,
    hits,
    stage: 'cloud-done',
  });
  const events = readRagUserEvents();

  assert.equal(event.deviceUuid, 'device-user-loop');
  assert.equal(events.length, 1);
  assert.equal(events[0]?.kind, 'rag_exposure');
  assert.equal(events[0]?.hits[0]?.docId, 'doc-1');
  assert.equal(events[0]?.hits[0]?.source, 'on_device_vector');
  assert.ok((events[0]?.hits[0]?.contentPreview.length ?? 0) <= 500);
});

test('offline RAG previews redact credential patterns and the active BYOK key', () => {
  const localStorage = (globalThis as { window: { localStorage: ReturnType<typeof createLocalStorageMock> } }).window.localStorage;
  saveByokConfig({
    ...DEFAULT_BYOK_CONFIG,
    enabled: true,
    apiKey: 'custom-byok-secret',
  }, localStorage, 'device-user-loop');
  appendRagUserEvent({
    kind: 'reader_qa_answer',
    documentId: 'doc-1',
    documentTitle: 'title custom-byok-secret',
    paragraphId: 'p1',
    paragraphPreview: 'task-20261226-reading-guide mask-regularization-parameter',
    hitSource: 'cloud',
    hitCount: 1,
    hits: [{
      docId: 'doc-1',
      chunkId: null,
      source: 'cloud',
      score: null,
      embeddingScore: null,
      rerankScore: null,
      sectionTitle: 'section custom-byok-secret',
      contentType: 'paragraph',
      contentPreview: 'sk-abcdefghijklmnopqrstuvwx AKIA1234567890ABCDEF ghp_abcdefghijklmnopqrstuvwxyz1234567890',
    }],
    question: 'Bearer abcdefghijklmnopqrst',
    answerPreview: 'eyJ' + 'a'.repeat(20) + '.' + 'b'.repeat(20) + '.' + 'c'.repeat(20),
  });

  const stored = JSON.stringify(readRagUserEvents());
  assert.doesNotMatch(stored, /custom-byok-secret|sk-abcdefghijklmnopqrstuvwx|AKIA1234567890ABCDEF|ghp_/);
  assert.match(stored, /task-20261226-reading-guide|mask-regularization-parameter/);
  assert.match(stored, /\[REDACTED\]/);
});

test('feedback summary counts useful and not useful signals separately', () => {
  appendRagUserEvent({
    kind: 'rag_feedback',
    documentId: 'doc-1',
    documentTitle: '文章',
    paragraphId: 'p1',
    paragraphPreview: '段落',
    hitSource: 'cloud',
    hitCount: 2,
    hits: [],
    feedback: 'helpful',
  });
  appendRagUserEvent({
    kind: 'reader_qa_feedback',
    documentId: 'doc-1',
    documentTitle: '文章',
    paragraphId: 'p1',
    paragraphPreview: '段落',
    hitSource: 'cloud',
    hitCount: 2,
    hits: [],
    feedback: 'not_helpful',
    qaItemId: 'qa-1',
    question: '这段讲什么？',
  });
  appendRagUserEvent({
    kind: 'web_import_feedback',
    documentId: 'doc-link',
    documentTitle: '网页文章',
    paragraphId: null,
    paragraphPreview: '',
    hitSource: null,
    hitCount: 0,
    hits: [],
    feedback: 'helpful',
    sourceUrl: 'https://example.com/article',
    qualityStatus: 'ready',
    stage: 'web-import',
  });

  const events = readRagUserEvents();
  const summary = getRagUserEventSummary();

  assert.equal(summary.total, 3);
  assert.equal(summary.byKind.rag_feedback, 1);
  assert.equal(summary.byKind.reader_qa_feedback, 1);
  assert.equal(summary.byKind.web_import_feedback, 1);
  assert.equal(summary.feedback.helpful, 2);
  assert.equal(summary.feedback.notHelpful, 1);
  assert.equal(events[2]?.sourceUrl, 'https://example.com/article');
  assert.equal(events[2]?.qualityStatus, 'ready');
  assert.ok(summary.latestAt);
});

test('event store keeps only the latest 500 user events', () => {
  for (let index = 0; index < 505; index += 1) {
    appendRagUserEvent({
      id: `evt-${index}`,
      kind: 'rag_exposure',
      createdAt: `2026-06-07T00:00:${String(index).padStart(2, '0')}.000Z`,
      deviceUuid: 'device-user-loop',
      documentId: 'doc-1',
      documentTitle: '文章',
      paragraphId: `p${index}`,
      paragraphPreview: '段落',
      hitSource: 'bm25_local',
      hitCount: 0,
      hits: [],
    });
  }

  const events = readRagUserEvents();

  assert.equal(events.length, 500);
  assert.equal(events[0]?.id, 'evt-5');
  assert.equal(events.at(-1)?.id, 'evt-504');
});

test('exportRagUserEventsJson returns parseable payload for manual blind-set curation', () => {
  appendRagUserEvent({
    kind: 'reader_qa_answer',
    documentId: 'doc-1',
    documentTitle: '文章',
    paragraphId: 'p2',
    paragraphPreview: '段落',
    hitSource: 'on_device_vector',
    hitCount: 1,
    hits: [],
    qaItemId: 'qa-1',
    question: '端侧 RAG 什么时候有用？',
    answerPreview: '离线和隐私场景。',
    usedRag: true,
  });

  const payload = JSON.parse(exportRagUserEventsJson());

  assert.equal(payload.summary.total, 1);
  assert.equal(payload.events[0].kind, 'reader_qa_answer');
  assert.equal(payload.events[0].usedRag, true);
});
