import type { TranscriptItem } from '../store/audioSlice';
import type { PodcastEpisodeItem } from '../types/podcastStudio';

/** Clean residual Markdown heading prefixes from transcript display lines. */
export function sanitizeTranscriptDisplayText(text: string): string {
  if (!text) return '';
  return text
    .replace(/([：:]\s*)#{1,6}\s+/g, '$1')
    .replace(/(^|\n)\s*#{1,6}\s+/g, '$1')
    .replace(/([；;]\s*)#{1,6}\s+/g, '$1')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

export function episodeToTranscriptItems(
  episode: PodcastEpisodeItem,
  fallbackDocId?: string,
): TranscriptItem[] {
  if (Array.isArray(episode.transcript) && episode.transcript.length > 0) {
    return episode.transcript.map((item, idx) => {
      const primaryRef = item.evidence_refs?.[0];
      return {
        id: item.id || `chunk-${idx + 1}`,
        speaker: item.speaker || '主持人A',
        text: sanitizeTranscriptDisplayText(item.text || ''),
        voice: item.voice || undefined,
        startTime: typeof item.startTime === 'number' ? item.startTime : idx * 6,
        endTime: typeof item.endTime === 'number' ? item.endTime : (idx + 1) * 6,
        measuredTiming: typeof item.measuredTiming === 'boolean' ? item.measuredTiming : undefined,
        sourceDocId: item.source_doc_id || primaryRef?.doc_id || fallbackDocId || null,
        sourceParagraphId: item.source_paragraph_id ?? primaryRef?.paragraph_id ?? null,
        sourceParagraphIndex:
          typeof item.source_paragraph_index === 'number'
            ? item.source_paragraph_index
            : typeof primaryRef?.paragraph_index === 'number'
              ? primaryRef.paragraph_index
              : null,
      };
    });
  }

  return (episode.segments || []).map((seg, idx) => {
    const primaryRef = seg.evidence_refs?.[0];
    return {
      id: seg.segment_id || `chunk-${idx + 1}`,
      speaker: seg.speaker || '主持人A',
      text: sanitizeTranscriptDisplayText(seg.text || ''),
      voice: seg.voice || undefined,
      startTime: typeof seg.start_ms === 'number' ? seg.start_ms / 1000 : idx * 6,
      endTime: typeof seg.end_ms === 'number' ? seg.end_ms / 1000 : (idx + 1) * 6,
      measuredTiming: typeof seg.start_ms === 'number' && typeof seg.end_ms === 'number',
      sourceDocId: primaryRef?.doc_id || fallbackDocId || null,
      sourceParagraphId: primaryRef?.paragraph_id ?? null,
      sourceParagraphIndex: typeof primaryRef?.paragraph_index === 'number' ? primaryRef.paragraph_index : null,
    };
  });
}

export function shouldPollPodcastEpisodes(episodes: PodcastEpisodeItem[]): boolean {
  return episodes.some((ep) => ep.status === 'planning' || ep.status === 'synthesizing');
}

export function isByokOrQuotaError(error: unknown): 'byok_required' | 'free_quota_exceeded' | null {
  const code =
    error && typeof error === 'object' && 'code' in error && typeof (error as { code?: unknown }).code === 'string'
      ? (error as { code: string }).code.trim()
      : '';
  if (code) {
    if (code === 'free_quota_exceeded') {
      return 'free_quota_exceeded';
    }
    if (code === 'byok_required' || code === 'llm_unavailable') {
      return 'byok_required';
    }
    return null;
  }

  const message = error instanceof Error ? error.message : String(error || '');
  if (
    message.includes('free_quota_exceeded') ||
    message.includes('默认额度已用完') ||
    message.includes('免费体验额度已用完')
  ) {
    return 'free_quota_exceeded';
  }
  if (
    message.includes('byok_required') ||
    message.includes('请先配置自定义模型') ||
    message.includes('配置自定义模型后再试') ||
    message.includes('自带模型（BYOK）')
  ) {
    return 'byok_required';
  }
  return null;
}
