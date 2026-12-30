export type ReaderOutlineSourceBlock = {
  id: string;
  kind: string;
  plainText: string;
  markdown?: string;
  level?: number;
};

export type ReaderOutlineItem = {
  paragraphId: string;
  title: string;
  level: number;
};

export type ReaderOutlineTranslationOptions = {
  viewMode?: 'original' | 'translated' | 'bilingual';
  translatedTextByParagraphId?: ReadonlyMap<string, string>;
};

const MAX_OUTLINE_TITLE_CHARS = 48;
const MATH_SPAN_RE = /(\$\$[\s\S]*?\$\$|\$(?!\$)[^$\n]+?\$(?!\$)|\\\([\s\S]*?\\\)|\\\[[\s\S]*?\\\])/g;

function cleanTranslatedOutlineTitle(markdown: string): string {
  const firstLine = markdown
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find(Boolean);
  if (!firstLine) return '';
  const mathSpans: string[] = [];
  const protectedLine = firstLine.replace(MATH_SPAN_RE, (match) => {
    mathSpans.push(match);
    return `\u0000OUTLINEMATH${mathSpans.length - 1}\u0000`;
  });
  const stripped = protectedLine
    .replace(/^#{1,6}\s+/, '')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/(\*\*|__)/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return stripped.replace(
    /\u0000OUTLINEMATH(\d+)\u0000/g,
    (_match, idx: string) => mathSpans[Number(idx)] || '',
  );
}

// 轻量目录：只取 Markdown 标题块（不做电子书 TOC / CFI），
// level 已在 buildReaderBlocks 中钳制为 1-6。
export const buildReaderOutline = (
  blocks: ReaderOutlineSourceBlock[],
  options?: ReaderOutlineTranslationOptions,
): ReaderOutlineItem[] => {
  const items: ReaderOutlineItem[] = [];
  const useTranslation = Boolean(options?.viewMode && options.viewMode !== 'original');
  for (const block of blocks) {
    if (block.kind !== 'heading') {
      continue;
    }
    const translatedCandidate = useTranslation
      ? options?.translatedTextByParagraphId?.get(block.id)
      : undefined;
    const translatedTitle = translatedCandidate ? cleanTranslatedOutlineTitle(translatedCandidate) : '';
    const title = translatedTitle || block.plainText.replace(/\s+/g, ' ').trim();
    if (!title) {
      continue;
    }
    // 按码点截断，避免在 MAX_OUTLINE_TITLE_CHARS 边界切断 emoji 等代理对产生半个乱码字符。
    const titleChars = Array.from(title);
    items.push({
      paragraphId: block.id,
      title:
        titleChars.length > MAX_OUTLINE_TITLE_CHARS
          ? `${titleChars.slice(0, MAX_OUTLINE_TITLE_CHARS).join('')}…`
          : title,
      level: Math.min(6, Math.max(1, block.level ?? 1)),
    });
  }
  return items;
};
