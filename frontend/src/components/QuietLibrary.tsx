import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, Archive, BookOpen, Check, ChevronRight, ClipboardPaste, Clock, Ellipsis, FileText, FolderInput, FolderPlus, History, Inbox, Layers, Link2, Mic, Moon, Network, Plus, Search, Settings2, Sun, Upload, X } from 'lucide-react';
import type { DocumentItem } from '../types/document';
import type { AppView } from '../lib/navigation';
import { getOrCreateDeviceUUID } from '../utils/device';
import { getReadingProgressEntries } from '../offline/readingProgress';
import { formatReadableDocumentTitle } from '../lib/documentTitle';
import { getDocumentReadBlockReason, getParseStatusLabel } from '../lib/documentReadiness';
import { fileItems, loadFiling, nameFolder, removeFolder, type Filing } from '../lib/folders';
import { useAppStore } from '../store/useAppStore';
import { dispatchOpenReadLaterInbox } from '../lib/tempReadingBridge';
import { ExperienceShelf } from './ExperienceShelf';
import './quiet.css';
import { MathRichText } from './MathRichText';

type Props = {
  active:boolean; dark:boolean; loading:boolean; docs:DocumentItem[];
  open:(id:string)=>void; manage:(doc:DocumentItem, anchor:DOMRect)=>void;
  create:(panel:'file'|'text'|'link'|'voice')=>void;
  search:(history:boolean, folderId?:string)=>void; navigate:(view:AppView)=>void;
  about:()=>void; toggleTheme:()=>void;
};
type Panel = '收藏资料'|'更多'|'新建文件夹'|'重命名'|'删除文件夹'|'移至文件夹'|'体验资料'|'整理文件夹';
const lab = import.meta.env.VITE_READER_LAB === 'true';
const title = (d:DocumentItem)=>formatReadableDocumentTitle(d.title,d.source_url);
const empty:Filing = {folders:[],locations:{}};
function defaults(docs:DocumentItem[]):Filing {
  if (!lab) return empty;
  const folders = [{id:'tech',name:'后端开发'},{id:'writing',name:'语言与写作'},{id:'science',name:'自然科学'}];
  const locations:Record<string,string> = {};
  for (const d of docs) {
    if (d.id==='lab-voice') locations[d.id]='writing';
    if (d.id==='lab-figure') locations[d.id]='science';
    if (!/^[a-f0-9]{32}$/.test(d.id)) continue;
    if (/价格|并发实验|工程笔记/.test(d.title)) locations[d.id]='tech';
    if (/翻译练习|英语写作|双语词条/.test(d.title)) locations[d.id]='writing';
  }
  return {folders,locations};
}

export function QuietLibrary({active,docs,loading,dark,open,manage,create,search,navigate,about,toggleTheme}:Props) {
  const key = 'pagesail.folders.v1:'+getOrCreateDeviceUUID();
  const [revision,refresh] = useState(0);
  const [view,setView] = useState('home');
  useEffect(()=>{
    function returnFromFolder() {
      if (!active) return;
      setView(history.state?.shelf || 'home');
      setDestination('');select(null);setLimit(40);setPanel(null);
    }
    window.addEventListener('popstate',returnFromFolder);
    return ()=>window.removeEventListener('popstate',returnFromFolder);
  },[active]);
  const [panel,setPanel] = useState<Panel|null>(null);
  const [draft,setDraft] = useState('');
  const [error,setError] = useState('');
  const [selected,select] = useState<string[]|null>(null);
  const [limit,setLimit] = useState(40);
  const dialog = useRef<HTMLDialogElement>(null);
  const returnToMove = useRef(false);
  const [destination,setDestination] = useState('');
  const [extra,setExtra] = useState(false);
  const textFile = useRef<HTMLInputElement>(null);
  async function saveExample(file:File) {
    try {
      if (file.size > 1024*1024 || !/\.(txt|md|markdown)$/i.test(file.name)) throw Error();
      const body = (await file.text()).trim();
      if (!body) throw Error();
      (await import('../lib/labShares')).saveLabShare({title:file.name,raw_content:body});
      await useAppStore.getState().fetchDocuments({silent:true});
      show(null);notify('已存入待整理');
    } catch {setError('请选用 1 MB 以内的非空 TXT 或 Markdown 文件。');}
  }
  const [toast,notify] = useState('');
  useEffect(()=>{
    if (!toast) return;
    const timer = setTimeout(()=>notify(''),2400);
    return ()=>clearTimeout(timer);
  },[toast,revision]);
  useEffect(()=>{
    if (!panel) return;
    const el = dialog.current!;
    el.showModal();
    return ()=>el.close();
  },[panel]);
  useEffect(()=>{
    if (active) refresh(n=>n+1);
  },[active]);
  let filing = empty;
  let damaged = false;
  try { filing = loadFiling(key,defaults(docs)); } catch { damaged=true; }
  const {folders, locations} = filing;
  const folder = folders.find(f=>f.id===view);
  const home = view==='home';
  const counts = new Map<string,number>();
  for (const doc of docs) {
    const folderId = locations[doc.id] || 'inbox';
    counts.set(folderId,(counts.get(folderId) || 0)+1);
  }
  const newest = [...docs].sort((a,b)=>(b.created_at||'').localeCompare(a.created_at||''));
  const progress = getReadingProgressEntries().find(p=>docs.some(d=>d.id===p.docId && !getDocumentReadBlockReason(d)));
  const lead = docs.find(d=>d.id===progress?.docId) || docs.find(d=>!getDocumentReadBlockReason(d));
  const list = home ? newest.filter(d=>d.id!==lead?.id || !progress).slice(0,3) : newest.filter(d=>view==='all' || (locations[d.id]||'inbox')===view);
  const here = folder?.name || (view==='all'?'全部资料':'待整理');
  function go(id:string) {
    if (id==='home' && history.state?.shelf) {
      history.back();
    } else if (id!=='home') {
      const state = {readverse:true,kind:'root',shelf:id};
      if (history.state?.shelf) history.replaceState(state,'');
      else history.pushState(state,'');
    }
    setDestination('');setView(id);select(null);setLimit(40);setPanel(null);window.scrollTo(0,0);
  }
  function show(next:Panel|null) {
    setError('');setDraft(next==='重命名' ? here : '');setPanel(next);
  }
  function apply(next:()=>Filing,message:string) {
    try {
      if (damaged) throw Error('暂时无法读取本机文件夹，请检查存储设置');
      localStorage.setItem(key,JSON.stringify(next()));
      refresh(n=>n+1);notify(message);show(null);select(null);return true;
    } catch(e) { setError(e instanceof Error ? e.message : '无法保存，请检查本机空间'); return false; }
  }
  function newFolder(move=false) { returnToMove.current=move;show('新建文件夹'); }
  function move(ids:string[]) {select(ids);show('移至文件夹');}
  function close() {
    if (panel==='移至文件夹' || (panel==='新建文件夹' && returnToMove.current)) select(null);
    show(null);
  }
  function add() { setExtra(false);show('收藏资料'); }
  function addToFolder() {
    go('all');select([]);setDestination(view);
  }
  const action = (fn:()=>void)=>()=>{show(null);fn();};
  const startShare = ()=>window.dispatchEvent(new Event('pagesail:quick-text'));
  return <main className="quiet" data-night={dark}>
    <nav>
      <button className="q-brand" onClick={()=>go('home')} aria-label="页航首页">
        <svg width="33" height="33" viewBox="0 0 36 36" fill="currentColor"><path d="M17 2 4 25l13-3Z"/><path opacity=".58" d="M20 8v14l11 3Z"/><path d="M3 28q13-5 30 0l-6 4H9Z"/></svg>页航
      </button>
      <div className="q-actions">
        <button className="q-search" aria-label="搜索资料与联想记录" onClick={()=>search(false, view !== 'home' && view !== 'all' ? view : undefined)}><Search size={18}/><span>搜索资料和记录</span></button>
        <button className="q-primary" onClick={add}><Plus size={18}/>收藏</button>
        <button aria-label="更多" onClick={()=>show('更多')}><Ellipsis/></button>
      </div>
    </nav>
    {home ? <>
      {lead ? <button className="q-lead" onClick={()=>open(lead.id)}>
        <span className="q-eyebrow"><BookOpen size={16}/>{progress ? '继续阅读' : '从这里开始'}</span>
        <strong><MathRichText text={title(lead)} inline compact /></strong>
        <span className="q-detail">{progress ? '上次读到第 '+(progress.paragraphIndex+1)+' 段' : folders.find(f=>f.id===locations[lead.id])?.name || '最近收藏'}</span>
        <span className="q-read">{progress?'接着读':'开始阅读'}<ArrowRight size={17}/></span>
      </button> : !loading && <button className="q-lead" onClick={add}>
        <span className="q-eyebrow">我的书架</span><strong>留下想再读的内容</strong>
        <span className="q-detail">粘贴链接、摘录，或导入一份文件。</span><span className="q-read">收藏第一份资料 <ArrowRight size={17}/></span>
      </button>}
      <div className="q-heading"><h2>文件夹</h2><button onClick={()=>newFolder()}><FolderPlus size={17}/>新建</button></div>
      <div className="q-folders">
        {[{id:'inbox',name:'待整理'},...folders].map((f,i)=>
          <button className={'q-folder tint'+(i===0?0:1+(i-1)%4)} key={f.id} onClick={()=>go(f.id)}>
            <span className="q-paper"/><span className="q-face">
              <b>{i===0 && <Inbox size={17}/>}{f.name}</b>
              <small>{counts.get(f.id) || 0} 份资料</small>
            </span>
          </button>)}
        {!folders.length && <button className="q-new" onClick={()=>newFolder()}><FolderPlus size={21}/>新建文件夹</button>}
      </div>
      <div className="q-heading"><h2>最近收藏</h2><button onClick={()=>go('all')}>全部资料 <ChevronRight size={17}/></button></div>
    </> : <>
      <button className="q-back" onClick={()=>go('home')}><ArrowLeft size={17}/>我的书架</button>
      <div className="q-heading q-inside"><h2>{here} <small>{list.length}</small></h2>
        {folder && !selected && list.length>0 && <button onClick={addToFolder}>添加资料</button>}
        {!!list.length && <button onClick={()=>destination ? go(destination) : select(selected?null:[])}>{selected?'取消':'选择'}</button>}
        {folder && <button aria-label="整理文件夹" onClick={()=>show('整理文件夹')}><Ellipsis/></button>}
      </div>
    </>}
    {selected && !panel && <div className="q-selection"><button onClick={()=>select(selected.length===list.length?[]:list.map(d=>d.id))}>{selected.length===list.length?'全不选':'全选'}</button>
      <button disabled={!selected.length} onClick={()=>{
        if (!destination) move(selected);
        else if (apply(()=>fileItems(filing,selected,destination),'已移入文件夹')) go(destination);
      }}><FolderInput size={17}/>{destination?'移入「'+folders.find(f=>f.id===destination)?.name+'」':'移动'} {selected.length} 项</button></div>}
    <div className="q-list">
      {list.slice(0,limit).map(d=>{
        const selectedHere = selected?.includes(d.id);
        const Icon = d.document_type==='voice_note'?Mic:d.source_url?Link2:FileText;
        const parent = folders.find(f=>locations[d.id]===f.id)?.name || '待整理';
        return <div key={d.id} className="q-row">
          <button className="q-item" aria-pressed={selected ? selectedHere : undefined} onClick={()=>selected ? select(selectedHere ? selected.filter(id=>id!==d.id):[...selected,d.id]) : open(d.id)}>
            <span className="q-symbol">{selected ? selectedHere && <Check size={18}/> : <Icon size={19}/>}</span>
            <span><b><MathRichText text={title(d)} inline compact /></b><small>{getParseStatusLabel(d.parse_status) || parent}{d.created_at && '  ·  '+new Date(d.created_at).toLocaleDateString('zh-CN')}</small></span>
          </button>
          {!selected && <><button aria-label={'移动 '+title(d)} onClick={()=>move([d.id])}><FolderInput size={18}/></button>
            <button aria-label={'管理 '+title(d)} onClick={e=>manage(d,e.currentTarget.getBoundingClientRect())}><Ellipsis size={19}/></button></>}
        </div>;
      })}
      {!loading && !list.length && <div className="q-empty">{home?'新收藏会出现在这里':folder?'这个文件夹还是空的':'暂无资料'}
        {folder && <button onClick={docs.length?addToFolder:add}>{docs.length?'从已有资料中添加':'先收藏一份资料'}</button>}</div>}
      {list.length>limit && <button onClick={()=>setLimit(limit+40)}>显示更多</button>}
    </div>
    {home && <div className="flex flex-wrap items-center justify-center gap-4">
      <button className="q-history" onClick={()=>search(true)}><History size={17}/>联想记录<ChevronRight size={15}/></button>
      <button className="q-history" onClick={()=>dispatchOpenReadLaterInbox()}><Clock size={17}/>本机收件箱<ChevronRight size={15}/></button>
    </div>}
    {toast && <div role="status" className="q-toast">{toast}</div>}
    {panel && <dialog ref={dialog} aria-label={panel} onCancel={close} onClick={e=>{if(e.target===e.currentTarget) close();}}>
      <div className="q-panel">
        <div className="q-heading"><h2>{panel}</h2><button aria-label="关闭" onClick={close}><X size={19}/></button></div>
        {panel==='收藏资料' && <>
          <button onClick={action(startShare)}><ClipboardPaste/><span>快速收藏</span><small>文字或链接</small></button>
          {lab ? <>
            <input ref={textFile} hidden type="file" accept=".txt,.md,.markdown" onChange={e=>{
              const file=e.target.files?.[0]; if(file) void saveExample(file);e.target.value='';
            }}/>
            <button onClick={()=>textFile.current?.click()}><Upload/>导入文件<small>本地体验 · TXT / MD</small></button>
          </> : <>
            <button onClick={action(()=>create('file'))}><Upload/>导入文件<small>文档或图片</small></button>
            <button aria-expanded={extra} onClick={()=>setExtra(!extra)}><Ellipsis/>更多方式</button>
            {extra && <>
              <button onClick={action(()=>create('link'))}><Link2/>提取网页正文</button>
              <button onClick={action(()=>create('text'))}><FileText/>写笔记</button>
              <button onClick={action(()=>create('voice'))}><Mic/>语音速记</button>
            </>}
          </>}
          <p>新收藏会放进「待整理」。</p>
        </>}
        {panel==='更多' && <>
          <button onClick={action(()=>search(true))}><History/>联想记录</button>
          <button onClick={action(()=>dispatchOpenReadLaterInbox())}><Clock/>本机收件箱</button>
          <button onClick={action(toggleTheme)}>{dark?<Sun/>:<Moon/>}{dark?'浅色模式':'深色模式'}</button>
          <button onClick={action(()=>navigate('settings'))}><Settings2/>偏好设置</button>
          <button onClick={action(()=>navigate('resources'))}><Layers/>资源管理</button>
          <button onClick={action(()=>navigate('tree'))}><Network/>知识图谱</button>
          <button onClick={action(()=>navigate('archive'))}><Archive/>思想织锦</button>
          <button onClick={action(about)}>关于页航</button>
          {import.meta.env.DEV && <button onClick={()=>show('体验资料')}>体验资料</button>}
        </>}
        {panel==='体验资料' && <ExperienceShelf docs={docs} onShare={()=>show(null)} open={id=>{show(null);open(id);}}/>}
        {panel==='整理文件夹' && <>
          <button onClick={()=>show('重命名')}>重命名</button>
          <button onClick={()=>show('删除文件夹')}>删除文件夹</button>
        </>}
        {panel==='删除文件夹' && <><p>删除「{here}」后，里面的资料都会回到「待整理」。</p>
          <button className="q-primary" onClick={()=>{if(apply(()=>removeFolder(filing,view),'已保留全部资料'))go('home');}}>仅删除文件夹</button></>}
        {panel==='移至文件夹' && <>
          <button onClick={()=>newFolder(true)}><FolderPlus/>新建文件夹</button>
          {[{id:'',name:'待整理'},...folders].map(f=><button key={f.id} onClick={()=>apply(()=>fileItems(filing,selected||[],f.id),'已移至「'+f.name+'」')}>{f.name}</button>)}
        </>}
        {(panel==='新建文件夹'||panel==='重命名') && <form onSubmit={e=>{
          e.preventDefault();
          const id = panel==='新建文件夹'?crypto.randomUUID():view;
          const moving = panel==='新建文件夹' && returnToMove.current;
          apply(()=>{
            const next = nameFolder(filing,id,draft);
            return moving ? fileItems(next,selected||[],id) : next;
          }, moving?'已创建并移入资料':'文件夹已保存');
        }}>
          <input autoFocus aria-label="文件夹名称" maxLength={36} placeholder="例如，课程笔记" value={draft} onChange={e=>setDraft(e.target.value)}/>
          <p>文件夹和分类保存在当前设备上。</p>
          <button className="q-primary" disabled={!draft.trim()}>保存</button>
        </form>}
        {error && <p role="alert">{error}</p>}
      </div>
    </dialog>}
  </main>;
}
