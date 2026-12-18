import { apiFetch } from './client';

export async function requireMeasuredPodcast() {
  const health = await apiFetch<{podcast_protocol?: string}>('/api/health');
  if (health.podcast_protocol !== 'measured-v1') {
    throw new Error('业务服务器尚未启用双主持人和逐句字幕，请联系部署同学更新后再生成。');
  }
}
