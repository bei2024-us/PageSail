import { useEffect,useRef,useState,useMemo } from 'react';
import { ArrowUpRight, Search, X } from 'lucide-react';
import type { DocumentItem } from '../types/document';
import { getOrCreateDeviceUUID } from '../utils/device';
import { attachMemorySource, listReadingMemories } from '../offline/readerAnnotations';
import { matchLibrary, matchMemories } from '../lib/libraryLookup';
import { buildConnections } from '../offline/connections';

type Props = {
  docs: DocumentItem[];
  dark:boolean;
  historyFirst:boolean;
  close:()=>void;
  open:(id:string, excerpt:string, paragraphId?:string|null, paragraphIndex?:number)=>Promise<void>;
};

export function LibraryLookup({docs,dark,historyFirst,close,open}:Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [query,setQuery] = useState('');
  const [tab,setTab] = useState(historyFirst ? '联想记录' : '全部');
  const [checking,setChecking] = useState('');
  const [feedback,setFeedback] = useState('');
  const [revision,setRevision] = useState(0);
  const device = getOrCreateDeviceUUID();
  const visible = useMemo(() => docs.filter(d => d.device_uuid === device), [docs, device]);
  const titles = useMemo(() => new Map(visible.map(d=>[d.id,d.title])), [visible]);
  const records = useMemo(() => listReadingMemories(new Set(titles.keys())), [titles, revision]);
  const memories = matchMemories(records,titles,query);
  const results = useMemo(() => matchLibrary(visible,query,tab), [visible,query,tab]);
  const active = memories.find(m=>m.id===checking);
  const suggestions = useMemo(() => {
    if (!active) return [];
    return buildConnections(visible,device,active.docId)(active.question.slice(0,220)+' '+active.selectedText.slice(0,130)+' '+active.note).slice(0,3);
  },[active,device,visible]);
  useEffect(()=>{
    const el=dialog.current!;
    el.showModal();
    return ()=>el.close();
  },[]);
  const matches = results.filter(r=>tab==='全部'||tab==='资料'||r.kind===tab);
  const count = tab==='联想记录' ? 0 : matches.length;
  const showMemory = tab==='全部'||tab==='联想记录';
  return <dialog ref={dialog} onCancel={close} aria-label="搜索与联想记录"
    className={'m-auto w-[min(94vw,680px)] rounded-3xl p-0 shadow-2xl backdrop:bg-slate-950/35 '+(dark?'bg-[#1e2026] text-slate-100':'bg-white text-slate-800')}>
    <div className="flex max-h-[85dvh] flex-col gap-4 p-4 sm:p-6">
      <div className="flex items-center justify-between"><h2 className="text-lg font-semibold">搜索与联想记录</h2>
        <button aria-label="关闭搜索" onClick={close}><X size={20}/></button></div>
      <div className="flex shrink-0 items-center gap-2 rounded-xl border border-current/20 px-3">
        <Search size={16}/><input autoFocus={!historyFirst} type="search" className="min-w-0 flex-1 bg-transparent py-3 text-sm outline-none"
          placeholder="搜原文、转写、图注、提过的问题…" value={query} onChange={e=>setQuery(e.target.value)}/>
      </div>
      <div className="flex shrink-0 justify-between gap-0.5 overflow-x-auto rounded-xl bg-slate-400/10 p-1 text-xs sm:gap-2">{['全部','资料','语音转写','图注','联想记录'].map(label=>
        <button key={label} aria-pressed={label===tab} onClick={()=>setTab(label)}
          className={'flex-auto whitespace-nowrap rounded-lg px-1 py-2.5 sm:px-3 '+(label===tab?'bg-[#6B46C1] text-white':'opacity-80')}>{label}</button>)}</div>
      <div className="space-y-3 overflow-y-auto [overflow-wrap:anywhere] overscroll-contain text-sm leading-6">
        {feedback && <p role="status" className="text-teal-600">{feedback}</p>}
        {showMemory && (memories.length > 0 || !count) && <h3 className="text-xs font-semibold opacity-70">保留的联想与问答 · {memories.length}</h3>}
        {showMemory && memories.map(m=><article className="space-y-2 rounded-2xl bg-violet-400/10 p-4" key={m.id}>
          <p className="text-xs opacity-70">{m.createdAt.slice(0,10)} · {titles.get(m.docId)}</p>
          <b className="block break-words">{m.question}</b>
          {m.originalIdea && <p>{m.originalIdea}</p>}
          {m.selectedText && <p className="text-xs opacity-70">「{m.selectedText}」</p>}
          <p className="whitespace-pre-wrap break-words">{m.note}</p>
          <div className="flex flex-wrap gap-4 text-xs font-semibold">
            <button onClick={()=>void open(m.docId,m.paragraphPreview,m.paragraphId,m.paragraphIndex)}>回到提问处 ↗</button>
            {m.sourceDocId ? <button disabled={!titles.has(m.sourceDocId)} onClick={()=>void open(m.sourceDocId!,m.note)}>
              {titles.has(m.sourceDocId) ? '读来源 · '+titles.get(m.sourceDocId)+' ↗' : '来源已不在本机'}</button> :
              <button onClick={()=>setChecking(checking===m.id?'':m.id)}>{checking===m.id?'收起':'用新资料再找一次'}</button>}
          </div>
          {checking===m.id && (!suggestions.length ? <p>目前没有匹配原文，导入新资料后可以再试。</p> :
            suggestions.map((hit,i)=><button key={i} className="block w-full rounded-xl border border-current/10 p-3 text-left text-xs"
              onClick={()=>{
                if (attachMemorySource(m.id,hit)) {
                  setChecking(''); setRevision(v=>v+1); setFeedback('已与原文建立双向联想');
                } else setFeedback('未能保存，请检查本机存储');
              }}><b>{hit.title} · 关联这段原文 ＋</b><p className="mt-1">{hit.excerpt}</p></button>))}
        </article>)}
        {showMemory && !memories.length && !count && <p className="opacity-70">{query ? '没有匹配的联想记录。':'阅读时保留的问题、方向和来源会出现在这里。'}</p>}
        {tab!=='联想记录' && <h3 className="text-xs font-semibold opacity-70">{query?'匹配资料 · '+count:'输入关键词查找本机文字、转写与图注。仅有摘要的资料需先打开才能查全文。'}</h3>}
        {tab!=='联想记录' && matches.map(({doc,kind,excerpt,anchor})=>
          <button className="block w-full rounded-xl bg-slate-400/10 p-3 text-left" key={doc.id} onClick={()=>void open(doc.id,anchor)}>
            <span className="flex items-center gap-2"><strong className="flex-1">{doc.title}</strong><small>{kind}</small><ArrowUpRight size={15}/></span>
            <p className="break-words opacity-80">{excerpt}</p>
          </button>)}
      </div>
    </div>
  </dialog>;
}
