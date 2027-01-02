import React, { useMemo, type ComponentProps } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';
import rehypeRaw from 'rehype-raw';
import rehypeSanitize from 'rehype-sanitize';
import { cn } from '../lib/utils';
import { normalizeMathText } from '../lib/mathText';
import { readerSanitizeSchema } from '../lib/readerSanitizeSchema';
import { sanitizeExternalHref } from '../lib/safeUrl';
import { useAppStore } from '../store/useAppStore';

export type MathRichTextProps = {
  text: string;
  inline?: boolean;
  compact?: boolean;
  darkMode?: boolean;
  className?: string;
  components?: Pick<Components, 'img' | 'p'>;
};

const BLOCK_REMARK_PLUGINS = [remarkGfm, remarkMath];
const INLINE_REMARK_PLUGINS = [remarkGfm, remarkMath];
const BLOCK_REHYPE_PLUGINS: ComponentProps<typeof ReactMarkdown>['rehypePlugins'] = [
  rehypeRaw,
  [rehypeSanitize, readerSanitizeSchema],
  [rehypeKatex, { strict: false, throwOnError: false }],
];
const INLINE_REHYPE_PLUGINS: [typeof rehypeKatex, { strict: boolean; throwOnError: boolean }][] = [
  [rehypeKatex, { strict: false, throwOnError: false }],
];

const INLINE_COMPONENTS = {
  p: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
  div: ({ children }: { children?: React.ReactNode }) => <span>{children}</span>,
  blockquote: ({ children }: { children?: React.ReactNode }) => <span>{children}</span>,
  ul: ({ children }: { children?: React.ReactNode }) => <span>{children}</span>,
  ol: ({ children }: { children?: React.ReactNode }) => <span>{children}</span>,
  li: ({ children }: { children?: React.ReactNode }) => <span>{children} </span>,
  h1: ({ children }: { children?: React.ReactNode }) => <strong className="font-semibold">{children}</strong>,
  h2: ({ children }: { children?: React.ReactNode }) => <strong className="font-semibold">{children}</strong>,
  h3: ({ children }: { children?: React.ReactNode }) => <strong className="font-semibold">{children}</strong>,
  h4: ({ children }: { children?: React.ReactNode }) => <strong className="font-semibold">{children}</strong>,
  h5: ({ children }: { children?: React.ReactNode }) => <strong className="font-semibold">{children}</strong>,
  h6: ({ children }: { children?: React.ReactNode }) => <strong className="font-semibold">{children}</strong>,
  hr: () => <span> · </span>,
  table: ({ children }: { children?: React.ReactNode }) => <span>{children}</span>,
  thead: ({ children }: { children?: React.ReactNode }) => <span>{children}</span>,
  tbody: ({ children }: { children?: React.ReactNode }) => <span>{children}</span>,
  tr: ({ children }: { children?: React.ReactNode }) => <span>{children}</span>,
  th: ({ children }: { children?: React.ReactNode }) => <span>{children} </span>,
  td: ({ children }: { children?: React.ReactNode }) => <span>{children} </span>,
  del: ({ children }: { children?: React.ReactNode }) => <span className="line-through">{children}</span>,
  pre: ({ children }: { children?: React.ReactNode }) => <span>{children}</span>,
  a: ({ children }: { children?: React.ReactNode }) => (
    <span className="underline underline-offset-2">{children}</span>
  ),
};

export const MathRichText: React.FC<MathRichTextProps> = ({
  text,
  inline = false,
  compact = false,
  darkMode,
  className,
  components,
}) => {
  const storeIsDarkMode = useAppStore((state) => state.theme === 'dark');
  const effectiveDarkMode = darkMode ?? storeIsDarkMode;
  const normalized = useMemo(
    () => normalizeMathText(text, { inline, darkMode: effectiveDarkMode }),
    [text, inline, effectiveDarkMode],
  );

  if (!normalized) return null;

  if (inline) {
    return (
      <span className={cn(compact && '[&_.katex]:text-[0.95em]', className)}>
        <ReactMarkdown
          remarkPlugins={INLINE_REMARK_PLUGINS}
          rehypePlugins={INLINE_REHYPE_PLUGINS}
          components={components?.img ? { ...INLINE_COMPONENTS, img: components.img } : INLINE_COMPONENTS}
        >
          {normalized}
        </ReactMarkdown>
      </span>
    );
  }

  return (
    <div
      className={cn(
        compact
          ? 'min-w-0 max-w-full space-y-1.5 [&_.katex]:text-[0.95em] [&_.katex-display]:my-1.5 [&_.katex-display]:max-w-full [&_.katex-display]:overflow-x-auto [&_.katex-display]:overflow-y-hidden [&_.katex-display]:text-[0.92em] [&_table]:block [&_table]:max-w-full [&_table]:overflow-x-auto [&_th]:border [&_th]:border-current/20 [&_th]:px-2 [&_th]:py-1 [&_td]:border [&_td]:border-current/20 [&_td]:px-2 [&_td]:py-1 [&_input[type=checkbox]]:mr-1'
          : 'min-w-0 max-w-full space-y-2 [&_.katex-display]:my-2 [&_.katex-display]:max-w-full [&_.katex-display]:overflow-x-auto [&_.katex-display]:overflow-y-hidden [&_table]:block [&_table]:max-w-full [&_table]:overflow-x-auto [&_th]:border [&_th]:border-current/20 [&_th]:px-2 [&_th]:py-1 [&_td]:border [&_td]:border-current/20 [&_td]:px-2 [&_td]:py-1 [&_input[type=checkbox]]:mr-1',
        className,
      )}
    >
      <ReactMarkdown
        remarkPlugins={BLOCK_REMARK_PLUGINS}
        rehypePlugins={BLOCK_REHYPE_PLUGINS}
        components={{
          ...components,
          a: ({ href, children }) => {
            const safeHref = sanitizeExternalHref(href);
            if (!safeHref) return <span>{children}</span>;
            return (
              <a href={safeHref} target="_blank" rel="noopener noreferrer" className="underline underline-offset-2">
                {children}
              </a>
            );
          },
        }}
      >
        {normalized}
      </ReactMarkdown>
    </div>
  );
};
