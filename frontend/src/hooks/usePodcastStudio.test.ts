import assert from 'node:assert/strict';
import test from 'node:test';

import {
  createEditableDrafts,
  estimateLocalCacheStats,
  getFailedSegmentIds,
  moveSegmentDraft,
  toggleSegmentSpeaker,
} from './usePodcastStudio';
import type { PodcastEpisodeItem } from '../types/podcastStudio';

const sampleEpisode: PodcastEpisodeItem = {
  episode_id: 'ep-1',
  device_uuid: 'dev-1',
  scope: 'single_doc',
  source_doc_ids: ['doc-1'],
  legacy_document_podcast_id: null,
  legacy_mind_sync_archive_id: null,
  mode: 'overview',
  focus_topic: '',
  target_length: 'short',
  density: 'balanced',
  host_a: 'Cherry',
  host_b: 'Ethan',
  speech_rate: 'normal',
  script_engine: 'deterministic',
  fallback_reason: null,
  theme: '测试',
  outline: [],
  status: 'partial_failed',
  revision: 1,
  options_fingerprint: 'fp',
  stitched_audio_url: '',
  duration_sec: 0,
  progress_sec: 0,
  error_code: null,
  error_message: null,
  script_text: '',
  transcript: [],
  cache_stats: {
    total_segments: 3,
    reused_segments: 2,
    pending_synthesis_segments: 0,
    ready_segments: 2,
    failed_segments: 1,
  },
  capabilities: ['segment_cache', 'segment_retry'],
  created_at: '2026-12-28T00:00:00Z',
  updated_at: '2026-12-28T00:00:00Z',
  segments: [
    {
      segment_id: 's1',
      episode_id: 'ep-1',
      position: 0,
      section_title: '开篇',
      speaker: '主持人A',
      voice: 'Cherry',
      speech_rate: 'normal',
      text: '第一句',
      evidence_refs: [],
      content_fingerprint: 'fp1',
      status: 'ready',
      audio_asset_id: 'a1',
      cache_hit: true,
      duration_ms: 1000,
      start_ms: 0,
      end_ms: 1000,
      error_code: null,
      error_message: null,
    },
    {
      segment_id: 's2',
      episode_id: 'ep-1',
      position: 1,
      section_title: '展开',
      speaker: '主持人B',
      voice: 'Ethan',
      speech_rate: 'normal',
      text: '第二句',
      evidence_refs: [],
      content_fingerprint: 'fp2',
      status: 'ready',
      audio_asset_id: 'a2',
      cache_hit: false,
      duration_ms: 1000,
      start_ms: 1000,
      end_ms: 2000,
      error_code: null,
      error_message: null,
    },
    {
      segment_id: 's3',
      episode_id: 'ep-1',
      position: 2,
      section_title: '收束',
      speaker: '主持人A',
      voice: 'Cherry',
      speech_rate: 'normal',
      text: '第三句',
      evidence_refs: [],
      content_fingerprint: 'fp3',
      status: 'failed',
      audio_asset_id: null,
      cache_hit: false,
      duration_ms: 0,
      start_ms: null,
      end_ms: null,
      error_code: 'DOC_PODCAST_TTS_TIMEOUT',
      error_message: '生成超时',
    },
  ],
};

test('createEditableDrafts and estimateLocalCacheStats react to edits', () => {
  const drafts = createEditableDrafts(sampleEpisode);
  assert.deepEqual(estimateLocalCacheStats(drafts), { total: 3, reused: 2, needsSynthesis: 1 });

  const edited = drafts.map((d, i) => (i === 0 ? { ...d, text: '修改后的第一句' } : d));
  assert.deepEqual(estimateLocalCacheStats(edited), { total: 3, reused: 1, needsSynthesis: 2 });

  const switched = drafts.map((d, i) => (i === 1 ? { ...d, speaker: toggleSegmentSpeaker(d.speaker) } : d));
  assert.deepEqual(estimateLocalCacheStats(switched), { total: 3, reused: 1, needsSynthesis: 2 });
});

test('moveSegmentDraft swaps segments cleanly and ignores out-of-bounds', () => {
  const drafts = createEditableDrafts(sampleEpisode);
  assert.deepEqual(moveSegmentDraft(drafts, 0, -1).map((d) => d.localKey), ['s1', 's2', 's3']);
  assert.deepEqual(moveSegmentDraft(drafts, 0, 1).map((d) => d.localKey), ['s2', 's1', 's3']);
});

test('getFailedSegmentIds isolates failed segments for retry', () => {
  assert.deepEqual(getFailedSegmentIds(sampleEpisode), ['s3']);
  assert.deepEqual(getFailedSegmentIds(null), []);
});
