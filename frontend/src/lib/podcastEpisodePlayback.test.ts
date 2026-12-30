import assert from 'node:assert/strict';
import test from 'node:test';
import { episodeToTranscriptItems } from './podcastEpisodePlayback';
import type { PodcastEpisodeItem } from '../types/podcastStudio';

const makeEpisode = (overrides: Partial<PodcastEpisodeItem> = {}): PodcastEpisodeItem => ({
  episode_id: 'ep-1',
  device_uuid: 'dev-1',
  scope: 'mind_sync',
  source_doc_ids: ['doc-a'],
  legacy_document_podcast_id: null,
  legacy_mind_sync_archive_id: null,
  mode: 'overview',
  focus_topic: '',
  target_length: 'medium',
  density: 'balanced',
  host_a: 'Cherry',
  host_b: 'Ethan',
  speech_rate: 'normal',
  host_mode: 'dual',
  preset_id: 'preset-1',
  preset_name: '双人精讲',
  review_meta: {},
  script_engine: 'llm_platform_reviewed',
  fallback_reason: null,
  theme: 'Test theme',
  outline: [],
  status: 'ready',
  revision: 1,
  options_fingerprint: 'fp',
  stitched_audio_url: 'https://example.com/audio.wav',
  duration_sec: 120,
  progress_sec: 0,
  error_code: null,
  error_message: null,
  script_text: '',
  transcript: [],
  segments: [],
  cache_stats: {
    total_segments: 0,
    reused_segments: 0,
    pending_synthesis_segments: 0,
    ready_segments: 0,
    failed_segments: 0,
  },
  capabilities: [],
  created_at: '2026-12-30T00:00:00Z',
  updated_at: '2026-12-30T00:00:00Z',
  ...overrides,
});

test('episodeToTranscriptItems maps episode.transcript anchors to camelCase and falls back to evidence_refs', () => {
  const episode = makeEpisode({
    transcript: [
      {
        id: 'chunk-1',
        speaker: '主持人A',
        text: '## 第一段要点',
        voice: 'Cherry',
        startTime: 1.5,
        endTime: 8.5,
        measuredTiming: true,
        source_doc_id: 'doc-1',
        source_paragraph_id: 'p-12',
        source_paragraph_index: 12,
      },
      {
        id: 'chunk-2',
        speaker: '主持人B',
        text: '第二段补充',
        source_doc_id: '',
        source_paragraph_id: null,
        evidence_refs: [
          {
            doc_id: 'doc-2',
            source_kind: 'document',
            doc_title: 'Doc 2',
            paragraph_id: 'p-5',
            paragraph_index: 5,
            snippet: 'ref snippet',
            confidence: 0.9,
          },
        ],
      },
    ],
  });

  const items = episodeToTranscriptItems(episode, 'fallback-doc');
  assert.equal(items.length, 2);
  assert.equal(items[0].text, '第一段要点');
  assert.equal(items[0].voice, 'Cherry');
  assert.equal(items[0].measuredTiming, true);
  assert.equal(items[0].startTime, 1.5);
  assert.equal(items[0].endTime, 8.5);
  assert.equal(items[0].sourceDocId, 'doc-1');
  assert.equal(items[0].sourceParagraphId, 'p-12');
  assert.equal(items[0].sourceParagraphIndex, 12);

  assert.equal(items[1].sourceDocId, 'doc-2');
  assert.equal(items[1].sourceParagraphId, 'p-5');
  assert.equal(items[1].sourceParagraphIndex, 5);
});

test('episodeToTranscriptItems maps episode.segments fallback anchors to camelCase', () => {
  const episode = makeEpisode({
    transcript: [],
    segments: [
      {
        segment_id: 'seg-1',
        episode_id: 'ep-1',
        position: 0,
        section_title: 'Intro',
        speaker: '主持人A',
        voice: 'Ethan',
        speech_rate: 'normal',
        text: 'Hello world',
        evidence_refs: [
          {
            doc_id: 'doc-seg',
            source_kind: 'document',
            doc_title: 'Doc Seg',
            paragraph_id: 'p-7',
            paragraph_index: 7,
            snippet: 'snippet',
            confidence: 0.85,
          },
        ],
        content_fingerprint: 'fp-1',
        status: 'ready',
        audio_asset_id: null,
        cache_hit: false,
        duration_ms: 4000,
        start_ms: 2000,
        end_ms: 6000,
        error_code: null,
        error_message: null,
      },
    ],
  });

  const items = episodeToTranscriptItems(episode, 'fallback-doc');
  assert.equal(items.length, 1);
  assert.equal(items[0].voice, 'Ethan');
  assert.equal(items[0].measuredTiming, true);
  assert.equal(items[0].startTime, 2);
  assert.equal(items[0].endTime, 6);
  assert.equal(items[0].sourceDocId, 'doc-seg');
  assert.equal(items[0].sourceParagraphId, 'p-7');
  assert.equal(items[0].sourceParagraphIndex, 7);
});
