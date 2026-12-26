import { useLayoutEffect, useState, type CSSProperties } from 'react';
import { ChevronRight } from 'lucide-react';
import type { ReaderOutlineItem } from '../lib/readerOutline';
import { MathRichText } from './MathRichText';

type Props = {
  items: ReaderOutlineItem[];
  blocks: ReadonlyArray<{ id: string }>;
  currentIndex: number;
  activeId: string | null;
  onJump: (id: string) => void;
};

export function ReaderOutlineContents({ items, blocks, currentIndex, activeId, onJump }: Props) {
  const [expanded, setExpanded] = useState<Map<string, boolean>>(() => new Map());
  const current = activeId ? Math.min(currentIndex + 1, blocks.length) : 0;
  const percent = blocks.length ? Math.round(100 * current / blocks.length) : 0;
  const headings = new Set(items.map(item => item.paragraphId));
  let activeHeading = '';
  for (let i = current - 1; i >= 0; i--) {
    if (headings.has(blocks[i].id)) { activeHeading = blocks[i].id; break; }
  }

  // Keep manually opened branches, but let the outline follow reading again at the next heading.
  useLayoutEffect(() => {
    setExpanded(previous => {
      if (![...previous.values()].includes(false)) return previous;
      return new Map([...previous].filter(([, open]) => open));
    });
  }, [activeHeading]);

  const lineage: ReaderOutlineItem[] = [];
  for (const item of items) {
    while (lineage.length && lineage[lineage.length - 1].level >= item.level) lineage.pop();
    lineage.push(item);
    if (item.paragraphId === (activeHeading || items[0]?.paragraphId)) break;
  }
  const activeBranch = new Set(lineage.map(item => item.paragraphId));
  const isExpanded = (id: string) => expanded.get(id) ?? activeBranch.has(id);
  const visibleHeading = lineage.find(item => !isExpanded(item.paragraphId))?.paragraphId ?? activeHeading;

  let hiddenBelow = Infinity;
  const baseLevel = items.reduce((level, item) => Math.min(level, item.level), 6);
  return <>
    <div className="px-2 pb-2 text-xs font-semibold opacity-70">文章目录</div>
    <div className="reader-outline-list">
      {items.length === 0 && <p className="p-2 text-xs opacity-70">本文没有章节标题</p>}
      {items.map((item, index) => {
        if (item.level > hiddenBelow) return null;
        const parent = (items[index + 1]?.level ?? 0) > item.level;
        const folded = !isExpanded(item.paragraphId);
        hiddenBelow = parent && folded ? item.level : Infinity;
        return <div key={item.paragraphId} className="outline-row" style={{ paddingInlineStart: (item.level - baseLevel) * 12 }}>
          {parent && <button aria-label={`${folded ? '展开' : '收起'}${item.title}`} aria-expanded={!folded}
            onClick={() => setExpanded(previous => new Map(previous).set(item.paragraphId, folded))}><ChevronRight size={16} style={{ transform: folded ? undefined : 'rotate(90deg)' }} /></button>}
          <button aria-current={visibleHeading === item.paragraphId ? 'location' : undefined}
            onClick={() => onJump(item.paragraphId)}><MathRichText text={item.title} inline compact /></button>
        </div>;
      })}
    </div>
    <div className="outline-progress" role="progressbar" aria-label="阅读进度" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}
      style={{ '--read-percent': percent + '%' } as CSSProperties}>
      <span className="outline-ring" aria-hidden="true" />
      <span>阅读进度 <b className="tabular-nums">{percent}%</b></span>
      <small className="tabular-nums">{current} / {blocks.length} 段</small>
      <span className="outline-track" aria-hidden="true"><i /></span>
    </div>
  </>;
}
