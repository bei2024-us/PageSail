import React, { useMemo } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';
import 'katex/dist/katex.min.css';
import { cn } from '../lib/utils';
import { normalizeMathText } from '../lib/mathText';

export type MathRichTextProps = {
  text: string;
  inline?: boolean;
  compact?: boolean;
  className?: string;
};

const REMARK_PLUGINS = [remarkMath];
const REHYPE_PLUGINS: [typeof rehypeKatex, { strict: boolean; throwOnError: boolean }][] = [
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
  pre: ({ children }: { children?: React.ReactNode }) => <span>{children}</span>,
  a: ({ children }: { children?: React.ReactNode }) => (
    <span className="underline underline-offset-2">{children}</span>
  ),
};

export const MathRichText: React.FC<MathRichTextProps> = ({
  text,
  inline = false,
  compact = false,
  className,
}) => {
  const normalized = useMemo(() => normalizeMathText(text, { inline }), [text, inline]);

  if (!normalized) return null;

  if (inline) {
    return (
      <span className={cn(compact && '[&_.katex]:text-[0.95em]', className)}>
        <ReactMarkdown
          remarkPlugins={REMARK_PLUGINS}
          rehypePlugins={REHYPE_PLUGINS}
          components={INLINE_COMPONENTS}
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
          ? 'space-y-1.5 [&_.katex]:text-[0.95em] [&_.katex-display]:my-1.5 [&_.katex-display]:overflow-x-auto [&_.katex-display]:text-[0.92em]'
          : 'space-y-2 [&_.katex-display]:my-2 [&_.katex-display]:overflow-x-auto',
        className,
      )}
    >
      <ReactMarkdown remarkPlugins={REMARK_PLUGINS} rehypePlugins={REHYPE_PLUGINS}>
        {normalized}
      </ReactMarkdown>
    </div>
  );
};
