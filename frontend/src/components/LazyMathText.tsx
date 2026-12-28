import { lazy, Suspense } from 'react';

const MATH_SYNTAX_RE = /\$|\\\(|\\\[/;

const MathRichText = lazy(() =>
  import('./MathRichText').then((mod) => ({ default: mod.MathRichText })),
);

export function hasMathSyntax(text: string): boolean {
  return MATH_SYNTAX_RE.test(text);
}

interface LazyMathTextProps {
  text: string;
  inline?: boolean;
  compact?: boolean;
}

export function LazyMathText({ text, inline = true, compact = true }: LazyMathTextProps) {
  if (!hasMathSyntax(text)) {
    return <>{text}</>;
  }
  return (
    <Suspense fallback={<>{text}</>}>
      <MathRichText text={text} inline={inline} compact={compact} />
    </Suspense>
  );
}
