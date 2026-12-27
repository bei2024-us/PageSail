import katex from 'katex';
import { Fragment, useMemo } from 'react';
import { cn } from '../../utils/cn';

interface MathTextProps {
  text: string;
  className?: string;
  inline?: boolean;
}

type Segment =
  | { type: 'text'; value: string }
  | { type: 'block'; value: string }
  | { type: 'inline'; value: string };

function parseMathSegments(input: string, inlineOnly: boolean): Segment[] {
  const out: Segment[] = [];
  let cursor = 0;
  const regex = inlineOnly ? /\$([^$\n]+?)\$/g : /\$\$([\s\S]+?)\$\$|\$([^$\n]+?)\$/g;

  for (const match of input.matchAll(regex)) {
    const start = match.index ?? 0;
    if (start > cursor) {
      out.push({ type: 'text', value: input.slice(cursor, start) });
    }
    if (!inlineOnly && match[1] !== undefined) {
      out.push({ type: 'block', value: match[1].trim() });
    } else {
      const expr = (inlineOnly ? match[1] : match[2]) ?? '';
      out.push({ type: 'inline', value: expr.trim() });
    }
    cursor = start + match[0].length;
  }

  if (cursor < input.length) {
    out.push({ type: 'text', value: input.slice(cursor) });
  }
  return out;
}

function renderLatex(expr: string, displayMode: boolean): string {
  try {
    return katex.renderToString(expr, {
      displayMode,
      throwOnError: false,
      strict: false,
    });
  } catch {
    return expr;
  }
}

export function MathText({ text, className, inline = false }: MathTextProps) {
  const segments = useMemo(() => parseMathSegments(text, inline), [text, inline]);

  return (
    <span className={cn('break-words', className)}>
      {segments.map((seg, idx) => {
        if (seg.type === 'text') {
          if (inline) {
            return <Fragment key={idx}>{seg.value}</Fragment>;
          }
          return (
            <Fragment key={idx}>
              {seg.value.split('\n').map((line, li, arr) => (
                <Fragment key={li}>
                  {line}
                  {li < arr.length - 1 && <br />}
                </Fragment>
              ))}
            </Fragment>
          );
        }
        if (seg.type === 'block') {
          return (
            <span
              key={idx}
              className="block my-3 overflow-x-auto py-1 text-center"
              dangerouslySetInnerHTML={{ __html: renderLatex(seg.value, true) }}
            />
          );
        }
        return (
          <span
            key={idx}
            className="inline-block align-middle mx-0.5"
            dangerouslySetInnerHTML={{ __html: renderLatex(seg.value, false) }}
          />
        );
      })}
    </span>
  );
}
