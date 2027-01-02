import type { ReaderRagHitSource } from './readerRagLocalFirst';
import { formatRagHitSourceBadge, formatRagHitSourceLabel, normalizeRagHitSource } from './ragHitSource';

export type ReaderRagVisibilityCloudStatus =
  | 'idle'
  | 'skipped'
  | 'pending'
  | 'soft-timeout'
  | 'hard-timeout'
  | 'responded'
  | 'error';

export type ReaderRagVisibilityStage =
  | 'idle'
  | 'scheduled'
  | 'local-ready'
  | 'cloud-waiting'
  | 'cloud-done';

export type ReaderRagVisibilityInput = {
  stage: ReaderRagVisibilityStage;
  activeParagraphId: string | null;
  localVectorChunks: number;
  localHits: number;
  cloudHits: number | null;
  displayedHits: number;
  hitSource: ReaderRagHitSource;
  loading: boolean;
  error: string | null;
  cloudStatus: ReaderRagVisibilityCloudStatus;
  highlightPhrase: string | null;
  noHighlightReason: string | null;
  preserveReason: string | null;
};

export type ReaderRagVisibilityStatus = {
  title: string;
  detail: string;
  badge: string;
  tone: 'idle' | 'loading' | 'hit' | 'muted' | 'warning' | 'error';
};

const sourceTitle = (source: ReaderRagHitSource): string => {
  return normalizeRagHitSource(source) ? formatRagHitSourceLabel(source) : '相关线索';
};

const sourceBadge = (source: ReaderRagHitSource): string => {
  return formatRagHitSourceBadge(source);
};

export const buildReaderRagVisibilityStatus = (
  input: ReaderRagVisibilityInput,
): ReaderRagVisibilityStatus | null => {
  if (!input.activeParagraphId || input.stage === 'idle') {
    return null;
  }

  const title = sourceTitle(input.hitSource);
  const badge = sourceBadge(input.hitSource);

  if (input.preserveReason) {
    return {
      title: '保留本机线索',
      detail: input.preserveReason,
      badge,
      tone: 'warning',
    };
  }

  if (input.error && input.displayedHits === 0) {
    return {
      title: '暂时无法获取线索',
      detail: input.error,
      badge: 'error',
      tone: 'error',
    };
  }

  if (input.displayedHits > 0 && input.highlightPhrase) {
    const cloudDetail =
      input.cloudStatus === 'pending'
        ? '正在补充更多相关线索，先为你展示已有结果。'
        : input.cloudStatus === 'hard-timeout'
          ? '联网响应较慢，先为你展示已有结果。'
          : '已在当前段落标出关联词句。';
    return {
      title,
      detail: cloudDetail,
      badge,
      tone: 'hit',
    };
  }

  if (input.displayedHits > 0) {
    const detail =
      input.cloudStatus === 'hard-timeout'
        ? '联网响应较慢；已有线索暂时无法定位到高亮词句。'
        : input.cloudStatus === 'error'
          ? '联网查找暂不可用；已有线索暂时无法定位到高亮词句。'
          : input.noHighlightReason || '已找到相关线索，但当前段落没有可直接标出的词句。';
    return {
      title: `${title}已找到`,
      detail,
      badge,
      tone: 'muted',
    };
  }

  if (input.loading) {
    return {
      title: '正在寻找相关线索',
      detail:
        input.localVectorChunks === 0
          ? '本机尚未建立索引，正在联网查找。'
          : '本机暂无命中，正在联网补充线索。',
      badge: input.cloudStatus === 'pending' ? 'cloud' : 'rag',
      tone: 'loading',
    };
  }

  if (input.localVectorChunks === 0) {
    return {
      title: '尚未建立离线索引',
      detail: '同步离线索引后，断网也能快速翻出相关旧笔记。',
      badge: 'local',
      tone: 'warning',
    };
  }

  if (input.cloudStatus === 'skipped') {
    return {
      title: '暂无本机线索',
      detail: '当前处于离线状态或未联网，本机索引没有找到与这一段相关的内容。',
      badge: 'local',
      tone: 'muted',
    };
  }

  if (input.cloudStatus === 'responded' && input.cloudHits === 0 && input.localHits === 0) {
    return {
      title: '当前段落暂无相关线索',
      detail: '暂时没有找到与这一段相近的旧笔记或文章。',
      badge: 'rag',
      tone: 'muted',
    };
  }

  return null;
};
