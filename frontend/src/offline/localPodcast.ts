import { registerPlugin } from '@capacitor/core';
import type { TtsSpeechRate } from '../lib/ttsPreferences';
import { saveLocalPodcast } from './audioCache';

import { buildPodcastScript, type PodcastBlock } from '../lib/documentPodcastScript';
import { podcastOwner } from '../lib/podcastBackend';

const plugin = registerPlugin<{
  synthesize(options: { lines: string[]; rate: TtsSpeechRate }): Promise<{ files: string[] }>;
}>('LocalPodcast');



function readWave(encoded: string) {
  const bytes = Uint8Array.from(atob(encoded), c => c.charCodeAt(0));
  const view = new DataView(bytes.buffer);
  const tag = (offset: number) => String.fromCharCode(...bytes.subarray(offset, offset + 4));
  if (tag(0) !== 'RIFF' || tag(8) !== 'WAVE') throw new Error('系统返回的音频格式无法播放。');
  let rate = 0;
  let channels = 0;
  for (let p = 12; p + 8 <= bytes.length;) {
    const length = view.getUint32(p + 4, true);
    const start = p + 8;
    if (start + length > bytes.length) break;
    if (tag(p) === 'fmt ' && length >= 16 && view.getUint16(start, true) === 1 && view.getUint16(start + 14, true) === 16) {
      channels = view.getUint16(start + 2, true);
      rate = view.getUint32(start + 4, true);
    }
    if (tag(p) === 'data' && rate && channels && length > 0 && length % (channels * 2) === 0) {
      return { rate, channels, data: bytes.slice(start, start + length), duration: length / (rate * channels * 2) };
    }
    p = start + length + length % 2;
  }
  throw new Error('系统未返回完整的 PCM 音频，请检查中文离线语音包。');
}

export async function generateLocalPodcast(docId: string, title: string, raw: string, blocks: PodcastBlock[], rate: TtsSpeechRate, signal: AbortSignal, hostA: string, hostB: string) {
  const { theme, transcript } = buildPodcastScript(docId, title, raw, blocks, hostA, hostB);
  const { blob, duration } = await synthesizePodcast(transcript, rate, signal);
  await saveLocalPodcast(blob, { ownerId: podcastOwner(docId), title, theme, transcript, durationSec: duration,
      scriptText: transcript.map(t => `${t.speaker}：${t.text}`).join('\n') });
}

export async function synthesizePodcast(transcript: { text: string; voice: string; startTime: number; endTime: number }[], rate: TtsSpeechRate, signal: AbortSignal) {
  signal.throwIfAborted();
  const { files } = await plugin.synthesize({ lines: transcript.map(chunk => chunk.text), rate });
  signal.throwIfAborted();
  if (files.length !== transcript.length) throw new Error('部分台词缺少音频，请重试。');
  const waves = files.map(readWave);
  const { channels, rate: sampleRate } = waves[0];
  let duration = 0;
  let size = 0;
  waves.forEach((wave, index) => {
    if (wave.channels !== channels || wave.rate !== sampleRate) throw new Error('语音引擎返回的采样格式不一致。');
    transcript[index].startTime = duration;
    duration += wave.duration;
    transcript[index].endTime = duration;
    size += wave.data.length;
  });
  const header = new ArrayBuffer(44);
  const view = new DataView(header);
  const tag = (offset: number, value: string) => new Uint8Array(header).set(new TextEncoder().encode(value), offset);
  tag(0, 'RIFF');
  view.setUint32(4, size + 36, true);
  tag(8, 'WAVEfmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, channels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * channels * 2, true);
  view.setUint16(32, channels * 2, true);
  view.setUint16(34, 16, true);
  tag(36, 'data');
  view.setUint32(40, size, true);
  const blob = new Blob([header, ...waves.map(w => w.data)], { type: 'audio/wav' });
  return { blob, duration };
}
