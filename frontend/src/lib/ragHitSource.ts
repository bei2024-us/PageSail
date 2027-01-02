import type { RagHitSource, RagHitSourceValue } from '../types/rag';

export const normalizeRagHitSource = (
  source: RagHitSourceValue | null | undefined,
): RagHitSource | null => {
  if (source === 'local') {
    return 'bm25_local';
  }
  return source ?? null;
};

export const isLocalRagHitSource = (source: RagHitSourceValue | null | undefined): boolean => {
  const normalized = normalizeRagHitSource(source);
  return normalized === 'bm25_local' || normalized === 'on_device_vector';
};

export const formatRagHitSourceLabel = (source: RagHitSourceValue | null | undefined): string => {
  const normalized = normalizeRagHitSource(source);
  if (normalized === 'bm25_local') {
    return '本机线索';
  }
  if (normalized === 'on_device_vector') {
    return '本机线索';
  }
  if (normalized === 'cloud') {
    return '更多线索';
  }
  return '相关线索';
};

export const formatRagHitSourceBadge = (source: RagHitSourceValue | null | undefined): string => {
  const normalized = normalizeRagHitSource(source);
  if (normalized === 'bm25_local') {
    return 'bm25';
  }
  if (normalized === 'on_device_vector') {
    return 'device';
  }
  if (normalized === 'cloud') {
    return 'cloud';
  }
  return 'rag';
};
