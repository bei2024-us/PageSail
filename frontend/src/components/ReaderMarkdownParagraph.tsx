import type { ReactNode } from 'react';

type ReaderMarkdownParagraphProps = {
  children?: ReactNode;
  isDarkMode: boolean;
  node?: unknown;
};

const containsImageElement = (node: unknown): boolean => {
  if (!node || typeof node !== 'object') return false;
  const element = node as { type?: unknown; tagName?: unknown; children?: unknown };
  if (element.type === 'element' && element.tagName === 'img') return true;
  return Array.isArray(element.children) && element.children.some(containsImageElement);
};

export function ReaderMarkdownParagraph({ children, isDarkMode, node }: ReaderMarkdownParagraphProps) {
  const className = `leading-[1.85] ${isDarkMode ? 'text-[#D0D0D0]' : 'text-[#2C2C2C]'}`;
  // MinerU often emits an image and its caption in one Markdown paragraph.
  // A figure inside <p> is invalid HTML and can displace the following caption.
  return containsImageElement(node)
    ? <div className={className}>{children}</div>
    : <p className={className}>{children}</p>;
}
