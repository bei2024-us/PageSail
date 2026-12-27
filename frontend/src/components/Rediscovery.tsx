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
    <button
      onPointerUp={e => e.stopPropagation()}
      onClick={() => setRevealed(true)}
      className="my-1.5 flex max-w-full items-center gap-2 rounded-lg border px-3 py-1.5 font-sans text-xs leading-5 tracking-normal transition-colors hover:border-[var(--ps-accent)]"
      style={{
        borderColor: 'var(--ps-border)',
        backgroundColor: 'var(--ps-accent-soft)',
        color: 'var(--ps-accent)',
      }}
    >
      <GitBranch size={13} className="shrink-0" />
      <span className="truncate">相关收藏 · <MathRichText text={hit.title} inline compact /></span>
      <ArrowUpRight size={13} className="shrink-0" />
    </button>
  );
  return (
    <aside
      onPointerUp={e => e.stopPropagation()}
      className="mt-3 rounded-xl border p-4 font-sans text-sm leading-6 tracking-normal"
      style={{
        borderColor: 'var(--ps-border-strong)',
        backgroundColor: 'var(--ps-bg-subtle)',
        color: 'var(--ps-ink)',
      }}
    >
      <div className="flex flex-wrap items-center gap-2 text-xs font-medium" style={{ color: 'var(--ps-accent)' }}>
        <GitBranch size={14} />
        {hit.via ? '跨文档联想' : previous ? '读过的相关段落' : '收藏过 · 本机暂无阅读记录'}
        <span style={{ color: 'var(--ps-ink-muted)' }}>{hit.reason}</span>
      </div>
      <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
        <strong><MathRichText text={hit.title} inline compact /></strong>
        <button onClick={() => setRevealed(!revealed)} className="ps-btn-secondary h-7 px-3 text-xs">
          {revealed ? '收起' : '看看当时存了什么'}
        </button>
      </div>
      {revealed && <>
        {hit.via && (
          <button
            onClick={() => jump(hit.via!.docId, hit.via!.excerpt)}
            className="mt-2 text-xs underline underline-offset-4"
            style={{ color: 'var(--ps-accent)' }}
          >
            经由《<MathRichText text={hit.via.title} inline compact />》 · <MathRichText text={hit.via.excerpt} inline compact /> ↗
          </button>
        )}
        <blockquote
          className="my-3 border-l-2 pl-3 text-xs leading-relaxed"
          style={{ borderColor: 'var(--ps-accent)', color: 'var(--ps-ink-secondary)' }}
        >
          <MathRichText text={hit.excerpt} compact />
        </blockquote>
        <label className="flex items-center gap-1.5 text-xs" style={{ color: 'var(--ps-ink-secondary)' }}>
          <Lightbulb size={13} />给下次阅读的自己留个问题
        </label>
        <input
          className="my-2 w-full rounded-lg border px-3 py-2 text-base sm:text-xs outline-none"
          style={{
            borderColor: 'var(--ps-border-strong)',
            backgroundColor: 'var(--ps-surface)',
            color: 'var(--ps-ink)',
          }}
          maxLength={180}
          aria-label="留给自己的问题"
          placeholder={prompt}
          value={draft}
          onChange={e => setDraft(e.target.value)}
        />
        <div className="flex flex-wrap items-center gap-3 text-xs font-medium">
          <button
            className="ps-btn-primary h-8 px-3 text-xs"
            onClick={() => setError(!save(draft.trim() || prompt))}
          >
            <BookmarkPlus size={14} />留下双向联想
          </button>
          <button
            className="ps-btn-ghost h-8 px-2.5 text-xs"
            onClick={() => jump(hit.docId, hit.excerpt)}
          >
            只读原文 <ArrowUpRight size={13} />
          </button>
        </div>
        {error && (
          <p role="alert" className="mt-1.5 text-xs" style={{ color: 'var(--ps-danger)' }}>
            未保存，请检查本机存储空间或本文批注上限。
          </p>
        )}
      </>}
    </aside>
  );
}
