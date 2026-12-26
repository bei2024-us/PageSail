import { classic } from '../lib/quietMode';
import { useState } from 'react';
import { ArrowUpRight, BookmarkPlus, GitBranch, Lightbulb } from 'lucide-react';
import { getReadingProgressByDocId } from '../offline/readingProgress';
import type { Connection } from '../offline/connections';
import { MathRichText } from './MathRichText';

export function Rediscovery({ hit, save, jump }: {
  hit: Connection;
  save: (question: string) => boolean;
  jump: (docId: string, excerpt: string) => void;
}) {
  const [revealed, setRevealed] = useState(false);
  const [draft, setDraft] = useState('');
  const [error, setError] = useState(false);
  const previous = getReadingProgressByDocId(hit.docId);
  const prompt = hit.via ? '这个词，我以前是怎么用的？' : '这段材料补充了什么？';
  if (!classic && !revealed) return (
    <button onPointerUp={e=>e.stopPropagation()} onClick={()=>setRevealed(true)}
      className="my-1 flex max-w-full items-center gap-2 rounded-lg bg-violet-400/10 px-3 py-2 font-sans text-xs leading-5 tracking-normal">
      <GitBranch size={14} className="shrink-0"/><span className="truncate">相关收藏 · <MathRichText text={hit.title} inline compact /></span><ArrowUpRight size={13}/>
    </button>
  );
  return (
    <aside onPointerUp={e => e.stopPropagation()} className="mt-3 rounded-2xl border border-teal-600/25 bg-teal-500/[.055] p-4 font-sans text-sm leading-6 tracking-normal">
      <div className="flex flex-wrap items-center gap-2 text-xs font-medium">
        <GitBranch size={15} />
        {hit.via ? '跨文档联想' : previous ? '读过的相关段落' : '收藏过 · 本机暂无阅读记录'}
        <span className="opacity-70">{hit.reason}</span>
      </div>
      <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
        <strong><MathRichText text={hit.title} inline compact /></strong>
        <button onClick={() => setRevealed(!revealed)} className="rounded-full bg-teal-800 px-4 py-1 text-xs leading-6 text-white">
          {revealed ? '收起' : '看看当时存了什么'}
        </button>
      </div>
      {revealed && <>
        {hit.via && <button onClick={() => jump(hit.via!.docId, hit.via!.excerpt)} className="mt-2 text-xs underline">
          经由《<MathRichText text={hit.via.title} inline compact />》 · <MathRichText text={hit.via.excerpt} inline compact /> ↗
        </button>}
        <blockquote className="my-3 border-l-2 border-teal-600/50 pl-3"><MathRichText text={hit.excerpt} compact /></blockquote>
        <label className="flex items-center gap-2 text-xs"><Lightbulb size={14} />给下次阅读的自己留个问题</label>
        <input className="my-2 w-full rounded-lg border border-current/20 bg-transparent px-3 py-2" maxLength={180}
          aria-label="留给自己的问题" placeholder={prompt} value={draft} onChange={e => setDraft(e.target.value)} />
        <div className="flex flex-wrap items-center gap-4 text-xs font-semibold">
          <button className="flex items-center gap-1 rounded-lg bg-teal-800 px-3 py-2 text-white"
            onClick={() => setError(!save(draft.trim() || prompt))}><BookmarkPlus size={15}/>留下双向联想</button>
          <button className="flex items-center gap-1" onClick={() => jump(hit.docId, hit.excerpt)}>只读原文 <ArrowUpRight size={14}/></button>
        </div>
        {error && <p role="alert">未保存，请检查本机存储空间或本文批注上限。</p>}
      </>}
    </aside>
  );
}
