import { mathAwareExcerpt } from './mathText';

const IMAGE_MARKDOWN_PATTERN = /!\[[^\]]*\]\([^)]*\)/g;
const EMPTY_LINK_PATTERN = /\[\s*\]\([^)]*\)/g;
const LINK_PATTERN = /\[([^\]]+)\]\([^)]*\)/g;
const NOISE_PATTERN = /^(跳至主要内容|跳转到主要内容|skip to main content|关闭|close|logo|image\s*\d*|图片\s*\d*)$/i;

const protectMathSpans = (text: string): { text: string; restore: (value: string) => string } => {
  const spans: string[] = [];
  const protectedText = text.replace(
    /(\$\$[\s\S]*?\$\$|\$(?!\$)[^$\n]+?\$(?!\$)|\\\([\s\S]*?\\\)|\\\[[\s\S]*?\\\])/g,
    (match) => {
      spans.push(match);
      return `\u0000MATHTOKEN${spans.length - 1}\u0000`;
    },
  );
  return {
    text: protectedText,
    restore: (value) => value.replace(/\u0000MATHTOKEN(\d+)\u0000/g, (_match, index: string) => spans[Number(index)] || ''),
  };
};

const fallbackFromUrl = (sourceUrl?: string | null): string => {
  if (!sourceUrl) {
    return '未命名文档';
  }
  try {
    const url = new URL(sourceUrl);
    const host = url.hostname.replace(/^www\./i, '');
    const hostLabel =
      host === 'sqlite.org'
        ? 'SQLite'
        : host === 'developer.android.com'
          ? 'Android Developers'
          : host.split('.')[0]?.replace(/[-_]+/g, ' ') || host;
    const pathLabel = url.pathname
      .split('/')
      .map((part) =>
        decodeURIComponent(part)
          .replace(/\.(?:html?|shtml)$/i, '')
          .replace(/[-_]+/g, ' ')
          .trim(),
      )
      .find((part) => part && !/^index\.html?$/i.test(part));
    return pathLabel ? `${hostLabel} · ${pathLabel}` : host;
  } catch {
    return '未命名文档';
  }
};

export const formatReadableDocumentTitle = (
  title: string | null | undefined,
  sourceUrl?: string | null,
): string => {
  const protectedTitle = protectMathSpans(title || '');
  const cleaned = protectedTitle.restore(
    protectedTitle.text
    .replace(IMAGE_MARKDOWN_PATTERN, '')
    .replace(/\[\s*\]\(\s*javascript:void\(0\)\s*\)/gi, '')
    .replace(EMPTY_LINK_PATTERN, '')
    .replace(LINK_PATTERN, '$1')
    .replace(/^#{1,6}\s*/, '')
    .replace(/[*_`<>]+/g, ' ')
    .replace(/跳至主要内容|跳转到主要内容|skip to main content/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[-|｜·—–\s]+|[-|｜·—–\s]+$/g, ''),
  );

  if (
    !cleaned ||
    NOISE_PATTERN.test(cleaned) ||
    /javascript:void\(0\)/i.test(cleaned) ||
    cleaned.length > 180
  ) {
    return fallbackFromUrl(sourceUrl);
  }
  return mathAwareExcerpt(cleaned, 120, '');
};

export const formatReadableVectorDocTitle = formatReadableDocumentTitle;

export const formatCompactDocumentId = (docId: string): string =>
  docId.length > 16 ? `${docId.slice(0, 8)}...${docId.slice(-4)}` : docId;

const HTML_ENTITY_MAP: Record<string, string> = {
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&#39;': "'",
  '&nbsp;': ' ',
};

export const extractPlainTextPreview = (
  rawContent: string | null | undefined,
  maxChars: number,
): string => {
  if (!rawContent) return '';
  return rawContent
    .replace(IMAGE_MARKDOWN_PATTERN, '')
    .replace(LINK_PATTERN, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/<sup>[\s\S]*?<\/sup>/gi, '')
    .replace(/<sup\d*<\/sup>/gi, '')
    .replace(/<\/?[a-z][^>]*>/gi, '')
    .replace(/&(amp|lt|gt|quot|#39|nbsp);/gi, (entity) => HTML_ENTITY_MAP[entity.toLowerCase()] ?? entity)
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxChars);
};

export const formatInsightExcerpt = (
  rawContent: string | null | undefined,
  maxChars = 420,
): string => {
  if (!rawContent) return '';
  const protectedMath = protectMathSpans(rawContent);
  const cleaned = protectedMath.restore(
    protectedMath.text
      .replace(IMAGE_MARKDOWN_PATTERN, '')
      .replace(LINK_PATTERN, '$1')
      .replace(/^\s*#{1,6}\s+/gm, '')
      .replace(/[ \t]+#+[ \t]*$/gm, '')
      // Remove only broken malformed `<sup1</sup>` artifacts without stripping valid superscripts.
      .replace(/<sup\d*<\/sup>/gi, '')
      // Unwrap only non-semantic container tags so math superscripts (`x<sup>2</sup>`) and comparisons (`a<b and c>d`) stay intact.
      .replace(/<\/?(?:span|div|section|article|font)\b[^>]*>/gi, '')
      .replace(/&(amp|lt|gt|quot|#39|nbsp);/gi, (entity) => HTML_ENTITY_MAP[entity.toLowerCase()] ?? entity)
      .replace(/\s+/g, ' ')
      .trim(),
  );
  return mathAwareExcerpt(cleaned, maxChars);
};
