import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildFallbackTranscript,
  buildTranscriptFromAnchors,
  buildTranscriptFromScript,
  isHttpSourceUrl,
} from './readerHelpers';

test('isHttpSourceUrl accepts http(s) URLs only', () => {
  assert.equal(isHttpSourceUrl('https://example.com/a'), true);
  assert.equal(isHttpSourceUrl(' http://example.com '), true);
  assert.equal(isHttpSourceUrl('javascript:alert(1)'), false);
  assert.equal(isHttpSourceUrl(null), false);
});

test('buildTranscriptFromScript splits host segments and falls back cleanly', () => {
  const items = buildTranscriptFromScript('主持人A：你好。主持人B：今天聊聊。', '测试主题', 'doc-1');
  assert.equal(items.length, 2);
  assert.equal(items[0].speaker, '主持人A');
  assert.equal(items[0].sourceDocId, 'doc-1');
  assert.equal(items[1].startTime, 8);
  assert.equal(buildTranscriptFromScript('', '空主题').length, buildFallbackTranscript('空主题').length);
});

test('buildTranscriptFromAnchors preserves measured timings and anchor IDs', () => {
  const items = buildTranscriptFromAnchors(
    [
      {
        id: 't-1',
        speaker: '主持人A',
        text: '锚点正文',
        startTime: 1.5,
        endTime: 4.5,
        source_doc_id: 'doc-9',
        source_paragraph_id: 'rvp-1',
        source_paragraph_index: 3,
      },
    ],
    '',
    '主题',
    'doc-fallback',
  );
  assert.equal(items.length, 1);
  assert.equal(items[0].measuredTiming, true);
  assert.equal(items[0].sourceParagraphId, 'rvp-1');
  assert.equal(items[0].sourceParagraphIndex, 3);
});
