export type UploadReplayKind = 'file' | 'link' | 'text' | 'voice';

export function isRetryableUploadReplayError(rawError: string, _kind: UploadReplayKind): boolean {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return true;
  const text = rawError.toLowerCase();
  if (/\b(408|429|500|502|503|504)\b/.test(text)) return true;
  return /failed to fetch|load failed|network|connection|transport|connecterror|ssl|unexpected[_ ]eof|eof occurred|supabase|timeout|timed out|request timed out|aborted|aborterror/.test(text);
}
