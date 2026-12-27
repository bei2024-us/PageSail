export type ReaderParagraphAnchor = {
  doc_id: string;
  paragraph_id?: string | null;
  paragraph_index: number;
  chunk_index?: number | null;
  section_title?: string | null;
};

const CHUNK_ID_RE = /_chunk_(\d+)$/;
const STABLE_PARAGRAPH_ID_PREFIX = 'rvp';

// Reader 段落 DOM 锚点：`p{n}`（n 从 1 起），paragraph_index 从 0 起。
export const paragraphIdFromIndex = (paragraphIndex: number): string =>
  `p${Math.max(0, Math.floor(paragraphIndex)) + 1}`;

export const paragraphIndexFromId = (paragraphId: string | null | undefined): number | null => {
  if (!paragraphId) {
    return null;
  }
  const match = paragraphId.trim().match(/^p(\d+)$/);
  if (!match) {
    return null;
  }
  const oneBased = Number(match[1]);
  return oneBased >= 1 ? oneBased - 1 : null;
};

const normalizeStableParagraphText = (text: string): string =>
  (text || '').replace(/\s+/g, ' ').trim().toLowerCase();

const toBase36 = (value: number): string => value.toString(36).padStart(7, '0');

const stableParagraphHash = (text: string): string => {
  const bytes = new TextEncoder().encode(text);
  let hash = 0x811c9dc5;
  for (const byte of bytes) {
    hash ^= byte;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return toBase36(hash);
};

export const buildStableParagraphId = (plainText: string, occurrenceIndex = 0): string => {
  const normalized = normalizeStableParagraphText(plainText) || 'empty';
  const duplicateSuffix = occurrenceIndex > 0 ? `-${occurrenceIndex + 1}` : '';
  return `${STABLE_PARAGRAPH_ID_PREFIX}-${stableParagraphHash(normalized)}${duplicateSuffix}`;
};

export const buildStableParagraphIds = (paragraphPlainTexts: string[]): string[] => {
  const occurrences = new Map<string, number>();
  return paragraphPlainTexts.map((plainText) => {
    const normalized = normalizeStableParagraphText(plainText) || 'empty';
    const occurrenceIndex = occurrences.get(normalized) || 0;
    occurrences.set(normalized, occurrenceIndex + 1);
    return buildStableParagraphId(normalized, occurrenceIndex);
  });
};

// 云端 chunk_id 固定为 `{doc_id}_chunk_{idx}`（vectorizer_service 写入、A-Q5 删除重建沿用）。
export const parseChunkIndexFromChunkId = (
  chunkId: string | null | undefined,
): number | null => {
  if (!chunkId) {
    return null;
  }
  const match = chunkId.trim().match(CHUNK_ID_RE);
  if (!match) {
    return null;
  }
  // safe-int 守卫：chunk_id 理论上是小整数，但超长数字串会丢精度 → 视为非法返回 null。
  const parsed = Number(match[1]);
  return Number.isSafeInteger(parsed) ? parsed : null;
};

export const buildParagraphAnchor = (input: {
  docId: string;
  paragraphId?: string | null;
  paragraphIndex: number;
  chunkId?: string | null;
  sectionTitle?: string | null;
}): ReaderParagraphAnchor => ({
  doc_id: input.docId,
  paragraph_id: input.paragraphId?.trim() || null,
  paragraph_index: Math.max(0, Math.floor(input.paragraphIndex)),
  chunk_index: parseChunkIndexFromChunkId(input.chunkId),
  section_title: input.sectionTitle?.trim() || null,
});

const normalizeAnchorText = (text: string): string =>
  text
    .replace(/[，。！？；：、“”‘’（）《》【】,.!?;:()\[\]\-—…·]/g, '')
    .replace(/\s+/g, '')
    .toLowerCase();

const ANCHOR_MATCH_PROBE_CHARS = 24;
const ANCHOR_MATCH_MIN_CHARS = 8;

/**
 * 在目标文档的段落列表里按内容定位 chunk 对应的 paragraph_index。
 * chunk 与段落不是一一对应（chunk 约 420 字、可能跨段），因此取 chunk 开头
 * 一小段归一化文本在段落中做包含匹配，命中第一个段落即可满足回跳定位。
 */
export const resolveParagraphIndexByContent = (
  paragraphPlainTexts: string[],
  chunkContent: string | null | undefined,
): number | null => {
  if (!chunkContent) {
    return null;
  }
  const normalizedChunk = normalizeAnchorText(chunkContent);
  if (normalizedChunk.length < ANCHOR_MATCH_MIN_CHARS) {
    return null;
  }
  const probe = normalizedChunk.slice(0, ANCHOR_MATCH_PROBE_CHARS);
  for (let index = 0; index < paragraphPlainTexts.length; index += 1) {
    const normalizedParagraph = normalizeAnchorText(paragraphPlainTexts[index] || '');
    if (!normalizedParagraph) {
      continue;
    }
    // 正向：段落含探针，最可靠。
    if (normalizedParagraph.includes(probe)) {
      return index;
    }
    // 反向：仅当段落本身够长、且是探针的起始前缀（而非任意子串）才命中，避免“概述/引言”
    // 等短小标题恰为探针子串而被误命中、跳错段（WD-Q2）。
    if (
      normalizedParagraph.length >= ANCHOR_MATCH_MIN_CHARS &&
      probe.startsWith(normalizedParagraph)
    ) {
      return index;
    }
  }
  return null;
};

export const stripMarkdownSyntax = (text: string): string => {
  const mathSpans: string[] = [];
  const protectedText = text.replace(
    /(\$\$[\s\S]*?\$\$|\$(?!\$)[^$\n]+?\$(?!\$)|\\\([\s\S]*?\\\)|\\\[[\s\S]*?\\\])/g,
    (match) => {
      mathSpans.push(match);
      return `\u0000MATHTOKEN${mathSpans.length - 1}\u0000`;
    },
  );
  return protectedText
    .replace(/\r\n/g, '\n')
    .replace(/```[\s\S]*?```/g, (match) => match.replace(/```/g, ''))
    .replace(/^>\s?/gm, '')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^\s*[-*+]\s+/gm, '')
    .replace(/^\s*\d+\.\s+/gm, '')
    .replace(/\[(.*?)\]\((.*?)\)/g, '$1')
    .replace(/[*_~`>#|]/g, '')
    .replace(/\s+/g, ' ')
    .replace(/\u0000MATHTOKEN(\d+)\u0000/g, (_match, index: string) => mathSpans[Number(index)] || '')
    .trim();
};

/**
 * Split Markdown into block segments on blank lines strictly outside fenced
 * ``` code blocks and $$...$$ display math blocks (mirrors backend M-04 fix).
 */
export const splitMarkdownBlockSegments = (raw: string): string[] => {
  const normalized = (raw || '').replace(/\r\n/g, '\n');
  if (!normalized.trim()) {
    return [];
  }
  const segments: string[] = [];
  let buffer: string[] = [];
  let inCodeFence = false;
  let inMathBlock = false;
  let htmlBlockDepth = 0;

  const flush = () => {
    const joined = buffer.join('\n').trim();
    if (joined) {
      segments.push(joined);
    }
    buffer = [];
  };

  for (const line of normalized.split('\n')) {
    const trimmed = line.trim();
    if (!inMathBlock && trimmed.startsWith('```')) {
      inCodeFence = !inCodeFence;
      buffer.push(line);
      continue;
    }
    if (!inCodeFence && trimmed.startsWith('$$')) {
      const rest = trimmed.slice(2);
      if (!inMathBlock) {
        if (!rest.trimEnd().endsWith('$$') || rest.trim() === '') {
          inMathBlock = true;
        }
      } else {
        inMathBlock = false;
      }
      buffer.push(line);
      continue;
    }
    if (!inCodeFence && !inMathBlock) {
      const opens = (line.match(/<(?:div|table)(?:\s|>|$)/gi) || []).length;
      const closes = (line.match(/<\/(?:div|table)\s*>/gi) || []).length;
      if (htmlBlockDepth > 0 || opens > 0 || closes > 0) {
        htmlBlockDepth = Math.max(0, htmlBlockDepth + opens - closes);
        buffer.push(line);
        continue;
      }
      if (trimmed === '') {
        flush();
        continue;
      }
    }
    buffer.push(line);
  }
  flush();
  return segments;
};
