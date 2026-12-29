import assert from 'node:assert/strict';
import test from 'node:test';

import {
  buildGeneratePayloadFromPreset,
  createDefaultPodcastPresetStore,
  formatPodcastPresetSummary,
  getDefaultPodcastPreset,
  normalizePodcastPresetStore,
  updatePresetInStore,
} from './podcastPresets';

test('factory default preset store uses solo single-voice medium overview as default', () => {
  const store = createDefaultPodcastPresetStore();
  assert.equal(store.presets.length, 3);
  assert.equal(store.defaultPresetId, 'preset-1');

  const def = getDefaultPodcastPreset(store);
  assert.equal(def.id, 'preset-1');
  assert.equal(def.hostMode, 'solo');
  assert.equal(def.targetLength, 'medium');
  assert.equal(def.mode, 'overview');
  assert.equal(def.density, 'balanced');
  assert.equal(def.speechRate, 'normal');

  assert.equal(store.presets[1].hostMode, 'dual');
  assert.equal(store.presets[2].hostMode, 'dual');
});

test('normalizePodcastPresetStore recovers safely from corrupted payloads', () => {
  const store = normalizePodcastPresetStore({
    defaultPresetId: 'invalid-slot',
    presets: [
      { id: 'preset-1', name: '   ', hostMode: 'trio', hostA: 'UnknownVoice', targetLength: 'huge' },
    ],
  });
  assert.equal(store.defaultPresetId, 'preset-1');
  assert.equal(store.presets[0].name, '单人领读');
  assert.equal(store.presets[0].hostMode, 'solo');
  assert.equal(store.presets[0].hostA, 'Cherry');
  assert.equal(store.presets[0].targetLength, 'medium');
  assert.equal(store.presets[1].id, 'preset-2');
  assert.equal(store.presets[2].id, 'preset-3');
});

test('updatePresetInStore updates only target slot without mutating siblings', () => {
  const initial = createDefaultPodcastPresetStore();
  const updated = updatePresetInStore(initial, 'preset-2', {
    name: '通勤精讲',
    hostMode: 'solo',
    hostA: 'Serena',
    targetLength: 'short',
  });
  assert.equal(updated.presets[1].name, '通勤精讲');
  assert.equal(updated.presets[1].hostMode, 'solo');
  assert.equal(updated.presets[1].hostA, 'Serena');
  assert.equal(updated.presets[0].name, '单人领读');
  assert.equal(initial.presets[1].name, '双人精讲');
});

test('buildGeneratePayloadFromPreset sends single voice for solo and respects overrides', () => {
  const store = createDefaultPodcastPresetStore();
  const soloPayload = buildGeneratePayloadFromPreset(store.presets[0], {
    scope: 'single_doc',
    sourceDocIds: ['doc-1'],
    focusTopic: '核心结论',
    forceRegenerate: true,
  });
  assert.equal(soloPayload.host_mode, 'solo');
  assert.equal(soloPayload.host_a, 'Cherry');
  assert.equal(soloPayload.host_b, 'Cherry');
  assert.equal(soloPayload.focus_topic, '核心结论');
  assert.equal(soloPayload.preset_id, 'preset-1');
  assert.equal(soloPayload.force_regenerate, true);
  assert.match(formatPodcastPresetSummary(store.presets[0]), /单主持人/);
  assert.match(formatPodcastPresetSummary(store.presets[1]), /双人对谈/);
});
