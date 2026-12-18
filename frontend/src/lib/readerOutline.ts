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

const MAX_OUTLINE_TITLE_CHARS = 48;

// 轻量目录：只取 Markdown 标题块（不做电子书 TOC / CFI），
// level 已在 buildReaderBlocks 中钳制为 1-6。
export const buildReaderOutline = (
  blocks: ReaderOutlineSourceBlock[],
): ReaderOutlineItem[] => {
  const items: ReaderOutlineItem[] = [];
  for (const block of blocks) {
    if (block.kind !== 'heading') {
      continue;
    }
    const title = block.plainText.replace(/\s+/g, ' ').trim();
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
