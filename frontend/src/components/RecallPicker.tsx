import { getOrCreateDeviceUUID } from '../utils/device';
import { Exploration, type ConnectionProps } from './Exploration';
import { useState } from 'react';
import { searchRecall, type RecallSource } from '../offline/recall';
import type { DocumentItem } from '../types/document';
import { MathRichText } from './MathRichText';

type Props = ConnectionProps & {
  documents: DocumentItem[];
  docId: string;
  text: string;
  onQuestion: (question: string) => void;
  onIdea: (question: string, idea: string) => boolean;
  onSave: (question: string, source: RecallSource) => void;
};

export function RecallPicker({ documents, docId, text, onSave, onQuestion, onIdea, nearby, onConnect }: Props) {
  const [question, setQuestion] = useState('');
  const [hits, setHits] = useState(() => searchRecall(documents, docId, getOrCreateDeviceUUID(), text, ''));
  const [searched, setSearched] = useState('');
  return (
    <div className="mt-2 text-xs leading-5">
      <p className="mb-2 opacity-75">从本机其他文档找原句 · 仅在此设备保存</p>
      <form className="flex gap-2" onSubmit={event => {
        event.preventDefault();
        setHits(searchRecall(documents, docId, getOrCreateDeviceUUID(), text, question));
        setSearched(question);
      }}>
        <input autoFocus maxLength={180} value={question} onChange={e => setQuestion(e.target.value)}
          aria-label="联想问题" placeholder="想找什么？可补充英文或关键词"
          className="min-w-0 flex-1 rounded-lg border px-3 py-1.5 text-base sm:text-xs outline-none"
          style={{
            borderColor: 'var(--ps-border-strong)',
            backgroundColor: 'var(--ps-surface)',
            color: 'var(--ps-ink)',
          }} />
        <button className="ps-btn-primary h-8 px-3.5 text-xs shrink-0">查找</button>
      </form>
      {question.trim() && (
        <button
          className="mt-2 py-1 font-medium underline underline-offset-4"
          style={{ color: 'var(--ps-accent)' }}
          onClick={() => onQuestion(question.trim())}
        >
          先记下问题，之后再找原文
        </button>
      )}
      {question === searched && nearby?.(text + ' ' + searched).filter(item => item.via).slice(0, 1).map(hit => (
        <button
          key={hit.docId}
          className="mt-3 block w-full rounded-xl border p-3 text-left"
          style={{
            borderColor: 'var(--ps-border-strong)',
            backgroundColor: 'var(--ps-accent-soft)',
          }}
          onClick={() => onConnect(question || hit.reason, hit)}
        >
          <strong className="block">{hit.reason} · 经由《<MathRichText text={hit.via!.title} inline compact />》</strong>
          <MathRichText text={hit.excerpt} inline compact />
          <span className="mt-1 block font-semibold" style={{ color: 'var(--ps-accent)' }}>留下双向联想 ＋</span>
        </button>
      ))}
      <Exploration nearby={nearby} onConnect={onConnect} key={question} docId={docId} context={text} question={question}
        onSave={(idea,intent) => onIdea(intent, idea)} />
      <div className="mt-2 max-h-[32vh] overflow-y-auto overscroll-contain space-y-1">
        {question !== searched ? <p style={{ color: 'var(--ps-ink-muted)' }}>点击查找以更新结果</p> : hits.length === 0 ?
          <p style={{ color: 'var(--ps-ink-muted)' }}>没有匹配的原句。试试其他关键词，或先打开相关资料缓存正文。</p> :
          hits.map((hit, i) => (
            <button
              key={i}
              className="block w-full rounded-lg border border-transparent p-2 text-left transition-colors hover:border-[var(--ps-border)] hover:bg-[var(--ps-bg-subtle)]"
              onClick={() => onSave(question.trim() || '在哪里见过这段内容？', hit)}
            >
              <span className="flex justify-between gap-3 font-semibold">
                <span className="truncate"><MathRichText text={hit.title} inline compact /></span>
                <span className="shrink-0" style={{ color: 'var(--ps-accent)' }}>保存联想 ＋</span>
              </span>
              <span className="block break-words" style={{ color: 'var(--ps-ink-secondary)' }}>
                <MathRichText text={hit.excerpt} inline compact />
              </span>
            </button>
          ))}
      </div>
    </div>
  );
}
