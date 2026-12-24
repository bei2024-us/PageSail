import { normalizeRagHitSource } from './ragHitSource';
import type { RagHitSourceValue, RagInlineHit, RagInlineResponse, RagRetrievalTrace } from '../types/rag';

export type OpenMode = 'library' | 'temp_view' | 'read_later';
export type ReadingMode = 'immersive' | 'sky';
export type StartLocalFirstRagOptions = {
  openMode?: OpenMode;
  readingMode?: ReadingMode;
  explicitRequest?: boolean;
  localConfidenceSufficient?: boolean;
  allowCloudOverride?: boolean;
};

export type ReaderRagHitSource = RagHitSourceValue | null;
export type ReaderRagCloudTimeoutStage = 'soft' | 'hard';

export type ReaderRagDisplayState = {
  hits: RagInlineHit[];
  trace: RagRetrievalTrace | null;
  error: string | null;
  loading: boolean;
  source: ReaderRagHitSource;
  shouldRequestCloud: boolean;
};

type ApplyCloudRagResponseOptions = {
  preserveCurrentHits?: boolean;
  maxMergedHits?: number;
};

const DEFAULT_MAX_MERGED_HITS = 5;

const ragHitIdentity = (hit: RagInlineHit): string => {
  const chunkId = hit.chunk_id?.trim();
  if (chunkId) {
    return `chunk:${chunkId}`;
  }
  return `doc:${hit.doc_id}`;
};

const mergeVisibleRagHits = (
  currentHits: RagInlineHit[],
  cloudHits: RagInlineHit[],
  maxHits = DEFAULT_MAX_MERGED_HITS,
): RagInlineHit[] => {
  const merged: RagInlineHit[] = [];
  const seen = new Set<string>();
  const append = (hit: RagInlineHit) => {
    const key = ragHitIdentity(hit);
    if (seen.has(key)) {
      return;
    }
    seen.add(key);
    merged.push(hit);
  };

  currentHits.forEach(append);
  cloudHits.forEach(append);
  return merged.slice(0, maxHits);
};

export const resolveLocalRagHitSource = (localHits: RagInlineHit[]): ReaderRagHitSource => {
  if (localHits.some((hit) => normalizeRagHitSource(hit.rag_hit_source) === 'on_device_vector')) {
    return 'on_device_vector';
  }
  return 'bm25_local';
};

export const isLocalRagConfidenceSufficient = (localHits: RagInlineHit[]): boolean => {
  if (localHits.length === 0) {
    return false;
  }
  const hasStrongVectorHit = localHits.some(
    (hit) =>
      normalizeRagHitSource(hit.rag_hit_source) === 'on_device_vector' &&
      (hit.embedding_score ?? 0) >= 0.65,
  );
  if (hasStrongVectorHit) {
    return true;
  }
  return localHits.length >= 2 && (localHits[0]?.score ?? 0) >= 0.03;
};

export const startLocalFirstRag = (
  localHits: RagInlineHit[],
  isOnline: boolean,
  options?: StartLocalFirstRagOptions,
): ReaderRagDisplayState => {
  const shouldRequestCloud = (() => {
    if (!isOnline) {
      return false;
    }
    if (options === undefined) {
      return true;
    }
    if (options.openMode && options.openMode !== 'library') {
      return Boolean(options.explicitRequest && options.allowCloudOverride);
    }
    if (
      options.readingMode === 'immersive' &&
      !options.explicitRequest &&
      !options.allowCloudOverride
    ) {
      return false;
    }
    const localSufficient =
      options.localConfidenceSufficient !== undefined
        ? options.localConfidenceSufficient
        : isLocalRagConfidenceSufficient(localHits);
    if (localSufficient && !options.allowCloudOverride) {
      return false;
    }
    return true;
  })();

  if (localHits.length > 0) {
    return {
      hits: localHits,
      trace: null,
      error: null,
      loading: false,
      source: resolveLocalRagHitSource(localHits),
      shouldRequestCloud,
    };
  }

  return {
    hits: [],
    trace: null,
    error: null,
    loading: shouldRequestCloud,
    source: null,
    shouldRequestCloud,
  };
};

export const applyLocalSemanticUpgrade = (
  current: ReaderRagDisplayState,
  semanticHits: RagInlineHit[],
  options?: { preserveCloudDecision?: boolean },
): ReaderRagDisplayState => {
  if (semanticHits.length === 0) {
    return current;
  }
  const maxMerged = Math.min(
    DEFAULT_MAX_MERGED_HITS,
    Math.max(semanticHits.length, current.hits.length, 3),
  );
  const merged = mergeVisibleRagHits(semanticHits, current.hits, maxMerged);
  return {
    ...current,
    hits: merged,
    error: null,
    loading: false,
    source: resolveLocalRagHitSource(merged),
    shouldRequestCloud: options?.preserveCloudDecision ? current.shouldRequestCloud : false,
  };
};

export const applyCloudRagResponse = (
  current: ReaderRagDisplayState,
  response: RagInlineResponse,
  options?: ApplyCloudRagResponseOptions,
): ReaderRagDisplayState => {
  const cloudHits = (response.hits || []).map((hit) => ({
    ...hit,
    rag_hit_source: hit.rag_hit_source ?? 'cloud',
  }));
  if (cloudHits.length > 0) {
    if (current.hits.length > 0) {
      const mergedHits = mergeVisibleRagHits(
        current.hits,
        cloudHits,
        options?.maxMergedHits ?? DEFAULT_MAX_MERGED_HITS,
      );
      return {
        ...current,
        hits: mergedHits,
        trace: response.trace ?? current.trace,
        error: null,
        loading: false,
        source: current.source ?? resolveLocalRagHitSource(current.hits),
        shouldRequestCloud: false,
      };
    }

    return {
      hits: cloudHits,
      trace: response.trace ?? null,
      error: null,
      loading: false,
      source: 'cloud',
      shouldRequestCloud: false,
    };
  }

  if (current.hits.length > 0) {
    return {
      ...current,
      trace: response.trace ?? current.trace,
      error: null,
      loading: false,
      shouldRequestCloud: false,
    };
  }

  return {
    hits: [],
    trace: response.trace ?? null,
    error: null,
    loading: false,
    source: null,
    shouldRequestCloud: false,
  };
};

export const applyCloudRagError = (
  current: ReaderRagDisplayState,
  errorMessage: string,
): ReaderRagDisplayState => {
  if (current.hits.length > 0) {
    return {
      ...current,
      trace: null,
      error: null,
      loading: false,
      shouldRequestCloud: false,
    };
  }

  return {
    hits: [],
    trace: null,
    error: errorMessage,
    loading: false,
    source: null,
    shouldRequestCloud: false,
  };
};

export const applyCloudRagTimeout = (
  current: ReaderRagDisplayState,
  _stage: ReaderRagCloudTimeoutStage,
): ReaderRagDisplayState => ({
  ...current,
  loading: current.hits.length === 0,
  error: null,
  shouldRequestCloud: true,
});
