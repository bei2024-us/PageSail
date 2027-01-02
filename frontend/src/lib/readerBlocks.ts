import type { RagInlineHit } from '../types/rag';
import {
  buildStableParagraphIds,
  paragraphIdFromIndex,
  splitMarkdownBlockSegments,
  stripMarkdownSyntax,
} from './readerAnchor';

export { splitMarkdownBlockSegments };

export type ReaderBlockKind = 'paragraph' | 'heading' | 'unordered-list' | 'ordered-list' | 'blockquote' | 'code' | 'table';
export type ReaderBlock = {
  id: string;
  legacyId: string;
  kind: ReaderBlockKind;
  markdown: string;
  plainText: string;
  level?: number;
  items?: string[];
};

export const FALLBACK_PARAGRAPHS = [
  '在过去的几年里，人工智能的重心主要集中在云端。巨大的算力池和海量的数据让云端模型变得无所不能。然而，随着用户对隐私、延迟和离线可用性的要求不断提高，将 AI 能力下放到边缘设备已成为不可逆转的趋势。',
  '端侧部署的核心挑战在于如何在极其有限的内存和功耗预算下，运行参数量庞大的模型。这需要我们在模型压缩、量化技术以及异构计算调度上取得突破。',
  '通过利用 NPU（神经网络处理单元）的专用矩阵运算能力，我们不仅能够显著降低推理延迟，还能将功耗控制在移动设备可接受的范围内。这使得“始终在线”的个人 AI 助理成为可能，它们能够理解你的上下文，却无需将你的私人数据发送到云端。',
  '未来的操作系统将深度整合这些端侧模型，使其成为系统级的基础设施，为所有应用提供统一的认知能力接口。',
];

const HIGHLIGHT_STOPWORDS = new Set([
  '用户',
  '系统',
  '内容',
  '方法',
  '结果',
  '能力',
  '场景',
  '流程',
  '方式',
  '问题',
  '方案',
]);

export const normalizeForMatch = (text: string): string =>
  text
    .replace(/[，。！？；：、“”‘’（）《》【】,.!?;:()\[\]\-]/g, '')
    .replace(/\s+/g, '');

export const buildReaderBlocks = (
  raw: string,
  readingTitle: string,
  fallbackParagraphs: string[] = FALLBACK_PARAGRAPHS,
): ReaderBlock[] => {
  const normalized = raw.replace(/\r\n/g, '\n').trim();
  const sourceSegments = normalized
    ? splitMarkdownBlockSegments(normalized)
    : fallbackParagraphs;

  const parsedBlocks = sourceSegments.map((segment) => {
    const lines = segment.split('\n').map((line) => line.trimEnd());
    const firstLine = lines[0]?.trim() || '';
    const plainText = stripMarkdownSyntax(segment);

    let kind: ReaderBlockKind = 'paragraph';
    let level: number | undefined;
    let items: string[] | undefined;

    if (/^#{1,6}\s+/.test(firstLine)) {
      kind = 'heading';
      level = firstLine.match(/^#+/)?.[0].length || 1;
    } else if (lines.length > 1 && lines.every((line) => /^\s*[-*+]\s+/.test(line))) {
      kind = 'unordered-list';
      items = lines.map((line) => line.replace(/^\s*[-*+]\s+/, '').trim()).filter(Boolean);
    } else if (lines.length > 1 && lines.every((line) => /^\s*\d+\.\s+/.test(line))) {
      kind = 'ordered-list';
      items = lines.map((line) => line.replace(/^\s*\d+\.\s+/, '').trim()).filter(Boolean);
    } else if (lines.every((line) => /^\s*>/.test(line))) {
      kind = 'blockquote';
    } else if (segment.startsWith('```') && segment.endsWith('```')) {
      kind = 'code';
    } else if (lines.length >= 2 && lines[0].includes('|') && /^\s*\|?[-:\s|]+\|?\s*$/.test(lines[1])) {
      kind = 'table';
    }

    return {
      kind,
      markdown: segment,
      plainText,
      level,
      items,
    };
  });

  const normalizedTitle = normalizeForMatch(stripMarkdownSyntax(readingTitle)).toLowerCase();
  const blocksWithoutTitle =
    parsedBlocks.length > 1 &&
    parsedBlocks[0].kind === 'heading' &&
    normalizedTitle.length > 0 &&
    normalizeForMatch(parsedBlocks[0].plainText).toLowerCase() === normalizedTitle
      ? parsedBlocks.slice(1)
      : parsedBlocks;
  const stableIds = buildStableParagraphIds(
    blocksWithoutTitle.map((block) => block.plainText || block.markdown),
  );
  // Identical text already has an occurrence suffix, but distinct texts can hash alike.
  const emittedIds = new Set<string>();
  return blocksWithoutTitle.map((block, index) => {
    const baseId = stableIds[index];
    let id = baseId;
    let suffix = 2;
    while (emittedIds.has(id)) id = `${baseId}-${suffix++}`;
    emittedIds.add(id);
    return { ...block, id, legacyId: paragraphIdFromIndex(index) };
  }) satisfies ReaderBlock[];
};

export const hasComplexInlineMarkdown = (text: string): boolean =>
  /!\[[^\]]*\]\(([^)]+)\)|\[[^\]]+\]\(([^)]+)\)|\*\*|__|`|\$\$?[^$]+\$\$?|(?<!\*)\*(?!\*)|(?<!_)_(?!_)|~~|^\s*[-*+]\s+\[[ xX]\]/m.test(text);

const hasRawHtml = (text: string): boolean => /<\/?[a-z][\s\S]*?>/i.test(text);

export const shouldUseRichMarkdown = (text: string, normalizedText: string): boolean =>
  normalizedText !== text ||
  hasComplexInlineMarkdown(text) ||
  hasRawHtml(text) ||
  /[|]|\\\(|\\\[|\\begin\{/.test(text);

export const extractHighlightTerms = (hitContent: string): string[] => {
  const source = hitContent.replace(/\s+/g, ' ').trim();
  if (!source) {
    return [];
  }

  const cnCandidates = source.match(/[\u4e00-\u9fff]{3,16}/g) || [];
  const enCandidates = source.match(/[a-zA-Z][a-zA-Z0-9\-\s]{3,20}/g) || [];
  return [...cnCandidates, ...enCandidates]
    .map((item) => item.trim())
    .filter((item) => item.length >= 4)
    .filter((item) => !HIGHLIGHT_STOPWORDS.has(item))
    .filter(Boolean)
    .sort((a, b) => b.length - a.length);
};

export const pickHighlightPhrase = (paragraph: string, hitContent: string): string | null => {
  for (const candidate of extractHighlightTerms(hitContent)) {
    // Keep highlight conservative: only show when overlap is explicit enough.
    if (paragraph.includes(candidate) && candidate.length >= 4) {
      return candidate;
    }
  }

  // Fallback: longest explicit common phrase (still exact, min length 4)
  const normalizedParagraph = normalizeForMatch(paragraph);
  const normalizedSource = normalizeForMatch(hitContent);
  const maxLen = Math.min(14, normalizedSource.length);
  for (let len = maxLen; len >= 4; len -= 1) {
    for (let i = 0; i + len <= normalizedSource.length; i += 1) {
      const piece = normalizedSource.slice(i, i + len);
      if (HIGHLIGHT_STOPWORDS.has(piece)) {
        continue;
      }
      if (normalizedParagraph.includes(piece) && paragraph.includes(piece)) {
        return piece;
      }
    }
  }
  return null;
};

export const resolveRagDebugHighlight = (
  paragraphText: string,
  hits: RagInlineHit[],
  options?: { loading?: boolean; error?: string | null },
): { highlightPhrase: string | null; noHighlightReason: string | null } => {
  if (options?.loading) {
    return {
      highlightPhrase: null,
      noHighlightReason: 'RAG 请求仍在等待中，暂不渲染波浪线',
    };
  }
  if (options?.error) {
    return {
      highlightPhrase: null,
      noHighlightReason: `RAG 状态为错误：${options.error}`,
    };
  }
  if (hits.length === 0) {
    return {
      highlightPhrase: null,
      noHighlightReason: '当前没有可展示的 RAG 命中',
    };
  }

  for (const hit of hits) {
    const phrase = pickHighlightPhrase(paragraphText, hit.content);
    if (phrase) {
      return {
        highlightPhrase: phrase,
        noHighlightReason: null,
      };
    }
  }

  return {
    highlightPhrase: null,
    noHighlightReason: '命中内容与当前段落没有形成可高亮的连续短语',
  };
};
