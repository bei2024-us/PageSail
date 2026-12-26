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
          className="min-w-0 flex-1 rounded-xl border border-current/20 bg-transparent px-3" />
        <button className="rounded-xl bg-[#6B46C1] px-4 py-2 text-white">查找</button>
      </form>
      {question.trim() && <button className="mt-2 py-1 font-semibold underline underline-offset-4"
        onClick={() => onQuestion(question.trim())}>先记下问题，之后再找原文</button>}
      {question === searched && nearby?.(text + ' ' + searched).filter(item => item.via).slice(0, 1).map(hit => (
        <button key={hit.docId} className="mt-3 block w-full rounded-xl bg-teal-500/10 p-3 text-left"
          onClick={() => onConnect(question || hit.reason, hit)}>
          <strong className="block">{hit.reason} · 经由《<MathRichText text={hit.via!.title} inline compact />》</strong>
          <MathRichText text={hit.excerpt} inline compact />
          <span className="block font-semibold">留下双向联想 ＋</span>
        </button>
      ))}
      <Exploration nearby={nearby} onConnect={onConnect} key={question} docId={docId} context={text} question={question}
        onSave={(idea,intent) => onIdea(intent, idea)} />
      <div className="mt-2 max-h-[32vh] overflow-y-auto overscroll-contain">
        {question !== searched ? <p>点击查找以更新结果</p> : hits.length === 0 ?
          <p>没有匹配的原句。试试其他关键词，或先打开相关资料缓存正文。</p> :
          hits.map((hit, i) => (
            <button key={i} className="block w-full rounded-xl p-2 text-left hover:bg-violet-400/10"
              onClick={() => onSave(question.trim() || '在哪里见过这段内容？', hit)}>
              <span className="flex justify-between gap-3 font-semibold">
                <span className="truncate"><MathRichText text={hit.title} inline compact /></span>
                <span className="shrink-0 text-violet-500">保存联想 ＋</span>
              </span>
              <span className="block break-words opacity-85"><MathRichText text={hit.excerpt} inline compact /></span>
            </button>
          ))}
      </div>
    </div>
  );
}
