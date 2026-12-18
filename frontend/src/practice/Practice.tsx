import { useMemo, useState } from 'react';
import { Aperture, ArrowRight, ArrowUpRight, BookOpen, Braces, ChevronLeft, ChevronRight, Database, FlaskConical, History, Lightbulb, NotebookPen, Play, RotateCcw, ScanSearch, StepForward, X } from 'lucide-react';
import { loadMisses, updateMisses } from './misses';
import { audit, contrast, code, defaults, schedules, simulate, strategies, type Example, type Frame, type Mode } from './simulator';
import { buildConnections } from '../offline/connections';
import { lessons } from './lessons.mjs';
import { useAppStore } from '../store/useAppStore';
import { addReaderAnnotation, listReaderAnnotationsByDoc } from '../offline/readerAnnotations';
import { getOrCreateDeviceUUID } from '../utils/device';
import type { DocumentItem } from '../types/document';
import './practice.css';

type Props = { onClose: () => void; open: (doc: DocumentItem, excerpt: string) => void };
const actorName = (actor: string, index: number, order: string) =>
  actor + (order.indexOf(actor) === index ? ' 读' : ' 写');
const describe = (stock: boolean, input: Example) => stock
  ? '库存 ' + input.initial + ' · ' + input.schedule.split('').map((c,i) => actorName(c,i,input.schedule)).join(' → ')
  : '[' + input.a.join(', ') + '] · 目标 ' + input.x;

function StockView({frame, schedule}: {frame: Frame; schedule: string}) {
  return <div className="stock-view">
    <div className="ps-actors">
      {['A','B'].map(name => <div key={name} className={frame.actor === name ? 'hot' : ''}>
        <b>{name}</b><div>请求 {name}<small>seen = {frame.reads?.[name] ?? '—'}</small></div>
      </div>)}
      <div><Database/><div>库存<strong>{frame.stock}</strong></div></div>
      <div><NotebookPen/><div>订单<strong>{frame.orders}</strong></div></div>
    </div>
    <div className="ps-order">{schedule.split('').map((v,i) => <span key={i} className={v === 'B' ? 'b' : ''}>{actorName(v,i,schedule)}</span>)}</div>
  </div>;
}

function ArrayView({frame, input}: {frame: Frame; input: Example}) {
  const {lo = 0, hi = 0, mid} = frame;
  return <div className="ps-array">
    <div>候选区间 <b>[{lo}, {hi})</b> <span>长度 {hi-lo}</span> <span>目标 {input.x}</span></div>
    <div>{[...input.a, '∅'].map((v,i) => <div key={i} className={(i >= lo && i < hi ? 'in ' : '') + (mid === i ? 'mid' : '')}>
      <small>{i}</small><b>{v}</b><em>{lo === i && hi === i ? 'lo=hi' : lo === i ? 'lo' : hi === i ? 'hi' : mid === i ? 'mid' : ''}</em>
    </div>)}</div>
  </div>;
}

function Experiment({mode, open}: {mode: Mode; open: Props['open']}) {
  const stock = mode === 'stock';
  const lesson = lessons[stock ? 0 : 1];
  const [misses, setMisses] = useState(() => loadMisses(mode));
  const [reminder, setReminder] = useState('');
  const [compare, setCompare] = useState(false);
  const [input, setInput] = useState(defaults);
  const [strategy, setStrategy] = useState(0);
  const [step, setStep] = useState(0);
  const [answer, setAnswer] = useState('');
  const [report, setReport] = useState<ReturnType<typeof audit> | null>(null);
  const [filter, setFilter] = useState('');
  const [which, setWhich] = useState(-1);
  const [note, setNote] = useState('');
  const [message, setMessage] = useState('');
  const [review, setReview] = useState(false);
  const [array, setArray] = useState(defaults.a.join(', '));
  const [target, setTarget] = useState(String(defaults.x));
  const [validation, setValidation] = useState('');
  const trace = useMemo(() => simulate(mode, input, strategy), [mode, input, strategy]);
  const last = trace.frames.length - 1;
  const frame = trace.frames[step];
  const done = step === last;
  const docs = useAppStore(s => s.documents);
  const find = (title: string) => docs.find(d => d.title === title && d.device_uuid === getOrCreateDeviceUUID());
  const exercise = find(lesson.title);
  const stored = exercise ? listReaderAnnotationsByDoc(exercise.id).filter(a => a.kind === 'recall') : [];
  const variants = strategies[mode];
  const choices = stock ? ['0 张','1 张','2 张'] : [...Array.from({length:input.a.length + 1},(_,i)=>String(i)), '死循环'];
  const correct = trace.actual === null ? '死循环' : choices[trace.actual];
  const search = useMemo(() => buildConnections(docs, getOrCreateDeviceUUID(), exercise?.id || ''), [docs, exercise?.id]);
  const sources = useMemo(() => {
    if (!filter.trim()) return lesson.sources;
    return search(filter).slice(0, 5).map(hit => [
      '匹配', hit.title, hit.title, hit.excerpt, hit.reason, hit.docId,
    ]);
  }, [filter, search, lesson]);
  const evidence = sources[which];
  const sourceDoc = (entry: string[]) => entry[5] ? docs.find(d => d.id === entry[5]) : find(entry[1]);
  const suggested = done && !trace.ok ? trace.clue : -1;

  const opposite = done ? contrast(mode,input,strategy) : undefined;
  function advance(to:number) {
    setStep(to);
    if (to !== last || !answer) return;
    try {
      const next = updateMisses(mode, misses, {input, strategy, prediction:answer}, answer === correct);
      setReminder(answer !== correct ? '已加入本机「再练一次」。' : next.length < misses.length ? '已从待练列表移除。' : '');
      setMisses(next);
    } catch {
      setReminder('本机空间不足，未记录这次判断。');
    }
  }
  function restart(next: Example, variant = strategy) {
    setCompare(false); setReminder(''); setNote('');
    setInput(next); setStep(0); setAnswer(''); setMessage(''); setReport(null);
    setStrategy(variant); setFilter(''); setWhich(-1); setValidation('');
    setArray(next.a.join(', ')); setTarget(String(next.x));
  }
  function apply() {
    const parts = array.trim() ? array.trim().split(/[,，\s]+/) : [];
    const a = parts.map(Number);
    if (a.length > 10 || [...parts,target].some(x => !/^-?\d{1,3}$/.test(x)) || a.some((v,i) => i > 0 && v < a[i-1])) {
      setValidation('请输入最多 10 个从小到大排列的整数，数值与目标限 −999 到 999。');
      return;
    }
    restart({...input, a, x:Number(target)});
  }
  function capture() {
    const source = evidence && sourceDoc(evidence);
    if (!exercise || !source || !evidence) {
      setMessage('未找到本机原文，请检查资料是否已移除。');
      return;
    }
    const reason = note.trim() || evidence[2];
    const question = reason + ' ｜ ' + variants[strategy] + ' · ' + describe(stock,input);
    if (stored.some(item => item.question === question && item.sourceDocId === source.id)) {
      setMessage('这条联想已经记过了。'); return;
    }
    const saved = addReaderAnnotation({
      kind:'recall', docId:exercise.id, paragraphIndex:0, paragraphPreview:lesson.task, selectedText:lesson.title,
      question, sourceDocId:source.id, sourceTitle:source.title, note:evidence[3],
      via:(answer ? '我猜 ' + answer + ' · ' : '') + trace.outcome,
    });
    setMessage(saved ? '已写入题目原文，可双向回看。' : '保存失败，请检查本机空间。');
    if (saved) { setNote(''); setReview(true); }
  }

  return <div className="ps-wrap">
    <div className="ps-head">
      <div><small>{stock ? '01　JAVA  /  并发控制' : '02　ALGORITHM  /  二分查找'}</small>
        <h1>{stock ? '两个请求同时下单，最后卖出几件？' : '有重复值时，二分查找会停在哪一格？'}</h1><p>{lesson.task}</p>
      </div>
      <button className="ps-ghost" onClick={() => setReview(!review)}><History size={16}/>我的复盘 · {stored.length}</button>
    </div>
    {!!misses.length && <details className="ps-review ps-misses">
      <summary>再练一次 · {misses.length} 个曾经猜错的例子</summary>
      {misses.map((m,i) => <button key={i} onClick={() => restart(m.input,m.strategy)}>
        {variants[m.strategy]} ｜ {describe(stock,m.input)} ↗
      </button>)}
      <small>重新猜对会自动移出。本机每题保留最近 8 个不同的错例。</small>
    </details>}
    {review && <section className="ps-review">
      <button className="ps-close" aria-label="关闭复盘" onClick={() => setReview(false)}><X size={17}/></button>
      <b>再想一次，再看当时的答案</b>
      {!stored.length && <p>运行一次，再从右侧资料中挑一段，把这次判断和原文连起来。</p>}
      {stored.map(item => <details key={item.id}><summary>{item.question}</summary>
        <p>{item.via}</p><p>{item.note}</p>
        <button onClick={() => exercise && open(exercise, lesson.task)}>阅读题目与批注 ↗</button>
      </details>)}
    </section>}
    <div className="ps-grid">
      <div className="ps-left">
        <section className="ps-console">
          <div className="ps-codehead"><Braces size={18}/>{stock ? 'OrderService.java' : 'LowerBound.java'}<small>逻辑模拟</small></div>
          <div className="ps-code">{code[mode][strategy].map((line,i) => <div key={i} className={i === frame.line ? 'now' : ''}>
            <i>{i+1}</i><code>{line.split(/\b(if|else|return|int|while|insert|takeIfAvailable|set|read)\b/).map((part,j) => j % 2 ? <b key={j}>{part}</b> : part)}</code>
          </div>)}</div>
          <div className="ps-variants">{variants.map((label,i) => <button key={i} aria-pressed={strategy === i} onClick={() => restart(input,i)}>{label}</button>)}</div>
        </section>
        <section className="ps-panel">
          <div className="ps-line">
            <h2><FlaskConical size={17}/>运行现场</h2>
            <button className="ps-text" onClick={() => restart(defaults,0)}><RotateCcw size={14}/>恢复初始</button>
          </div>
          {stock ? <div className="ps-options">
            <label>初始库存 <select value={input.initial} onChange={e => restart({...input,initial:Number(e.target.value)})}>
              {[0,1,2,3].map(n => <option key={n}>{n}</option>)}</select></label>
            <label>执行顺序 <select value={input.schedule} onChange={e => restart({...input,schedule:e.target.value})}>
              {schedules.map(s => <option key={s} value={s}>{s} · {s[0] === s[1] ? '串行' : '交错'}</option>)}</select></label>
          </div> : <form className="ps-options" onSubmit={e => { e.preventDefault(); apply(); }}>
            <label>数组<input placeholder="空数组" value={array} onChange={e => setArray(e.target.value)}/></label>
            <label>目标<input style={{width:64}} value={target} onChange={e => setTarget(e.target.value)}/></label>
            <button className="ps-ghost" type="submit">应用</button>
          </form>}
          {validation && <p role="alert">{validation}</p>}
          {stock ? <StockView frame={frame} schedule={input.schedule}/> : <ArrayView frame={frame} input={input}/>}
          {step === 0 ? <div className="ps-guess"><b>{stock ? '你猜会生成几张订单？' : '代码实际会返回什么？'}</b>
            {choices.map(label => <button key={label} aria-pressed={label === answer} onClick={() => setAnswer(label)}>{label}</button>)}
          </div> : <div className="ps-event" aria-live="polite"><b>{frame.event}</b> {frame.detail}</div>}
          <div className="ps-controls">
            <button className="ps-ghost" disabled={!step} onClick={() => { setCompare(false); setStep(step-1); }} aria-label="上一步"><ChevronLeft size={16}/></button>
            <button className="ps-ghost" disabled={done} onClick={() => advance(step+1)}><StepForward size={15}/>走一步</button>
            <span>{step} / {last}</span>
            <button className="ps-primary" onClick={() => done ? setStep(0) : advance(last)}>{done ? <RotateCcw size={15}/> : <Play size={15}/>}{done ? '重放' : '运行到底'}</button>
          </div>
          {done && <div className={'ps-outcome ' + (trace.ok ? 'ok' : '')} role="status">
            <strong>{answer && (answer === correct ? '猜中了 · ' : '你猜 ' + answer + ' · ')}{trace.outcome}</strong>
            <p>{trace.why} {reminder}</p>
            {!trace.ok && <button onClick={() => {
              setFilter('');
              setWhich(trace.clue);
              requestAnimationFrame(() => document.querySelector('.ps-practice > div:not([hidden]) .ps-excerpt')?.scrollIntoView({block:'nearest'}));
            }}>去看相关{lesson.sources[trace.clue][0]} →</button>}
          </div>}
          {opposite && <div className="ps-contrast">
            <button className="ps-text" onClick={() => setCompare(!compare)}>
              {compare ? '收起对照' : '只改一处，看看结果会不会反过来'} <ArrowRight size={15}/>
            </button>
            {compare && <>
              <b>{opposite.change}，代码保持不变</b>
              <p>原来　{describe(stock,input)}　→　{trace.outcome}</p>
              <p>现在　{describe(stock,opposite.example)}　→　{simulate(mode,opposite.example,strategy).outcome}</p>
              <button className="ps-ghost" onClick={() => restart(opposite.example)}>逐步验证这一组</button>
            </>}
          </div>}
          {done && !opposite && <p className="ps-model">在试过的相邻输入中，未找到会改变对错的例子。</p>}
          <details className="ps-model"><summary>这段模拟做了哪些假设？</summary>
            <p>{stock ? '两个请求各读一次，第二阶段依次完成扣减尝试与下单，不模拟回滚。takeIfAvailable 表示 UPDATE goods SET stock = stock - 1 WHERE id = ? AND stock > 0，返回受影响行数。只考察同一行库存。' : '输入升序，右端点不包含在区间内。∅ 是数组末尾的插入位置，不可读取。检测到区间不变就停止模拟。'}</p>
          </details>
        </section>
      </div>
      <aside>
        <section className="ps-panel ps-test">
          <h2><ScanSearch size={18}/>找一个能推翻它的例子</h2>
          <p>{stock ? '把 6 种请求顺序和 4 种库存都试一遍，核对库存与订单能否对上。' : '枚举长度 0–6、元素为 0–3 的升序数组，目标从 −1 到 4，和顺序扫描逐个对照。'}</p>
          {!report ? <button className="ps-primary" onClick={() => setReport(audit(mode,strategy))}>找反例 <ArrowRight size={15}/></button> :
            <div className="ps-report" role="status">
              <strong>{report.failed ? report.failed + ' 组失败' : '全部通过'} / {report.total} 组</strong>
              <div className="ps-meter"><i style={{width:(100 * (1-report.failed/report.total))+'%'}}/></div>
              {report.first ? <>
                <p>{stock ? '最少库存的失败案例' : '最短失败数组'}<br/>{describe(stock,report.first)}</p>
                <button className="ps-primary" onClick={() => restart(report.first)}>载入反例 <ArrowRight size={15}/></button>
              </> : <p>覆盖范围内通过。试试把原理讲给下一次做题的自己。</p>}
            </div>}
        </section>
        <section className="ps-panel ps-notes">
          <h2><BookOpen size={18}/>这道题，哪里讲过？</h2>
          <p>从课件、错题和笔记中取回原段。示例资料均为自编。</p>
          <input className="ps-search" type="search" aria-label="搜索书架原文" placeholder={'搜书架原文，如“' + lesson.topics[1] + '”'}
            value={filter} onChange={e => {setFilter(e.target.value); setWhich(-1); setMessage('');}}/>
          {!sources.length && <p>没有找到相关段落。换个关键词，或清空搜索回到示例资料。</p>}
          {sources.map(([kind,title,heading],i) => <div key={title + i}>
            <button className="ps-source" aria-expanded={which === i} onClick={() => {setMessage('');setWhich(which === i ? -1 : i);}}>
              <span>{kind}</span><div>{heading}<small>{filter.trim() ? sources[i][4] : suggested === i ? '与你的运行结果相关' : title}</small></div><ChevronRight size={16}/>
            </button>
            {which === i && evidence && <div className="ps-excerpt">
              <p>{evidence[3]}</p>
              <button className="ps-text" disabled={!sourceDoc(evidence)} onClick={() => open(sourceDoc(evidence)!, evidence[3])}>定位到原段 <ArrowUpRight size={14}/></button>
              {done ? <>
                <textarea rows={2} placeholder="下次我应该先检查什么？" value={note} onChange={e => setNote(e.target.value)} maxLength={180}/>
                <button className="ps-primary" onClick={capture}><NotebookPen size={14}/>把这次运行连到原文</button>
                {message && <p role="status">{message}</p>}
              </> : <small>运行到底后，可把判断和这段原文一起保存。</small>}
            </div>}
          </div>)}
        </section>
        <Transfer key={mode} stock={stock}/>
      </aside>
    </div>
  </div>;
}

function Transfer({stock}: {stock:boolean}) {
  const [choice,setChoice] = useState(-1);
  const correct = stock ? 1 : 0;
  const items = stock ? ['再查一次库存，只要不为负就发券','只有这次扣减影响了一行，才发券','只要 SQL 没抛异常就发券'] :
    ['a[mid] <= x 时让 lo = mid + 1','a[mid] == x 时直接返回 mid','a[mid] >= x 时让 hi = mid'];
  return <details className="ps-panel ps-quiz"><summary><Lightbulb size={17}/>换个场景，你还会吗？</summary>
    <p>{stock ? '最后一张优惠券，两人同时领。库存条件扣减后，用哪个条件决定发券？' : '任务改成找第一个严格大于 x 的位置。用 [lo, hi) 时，哪条规则正确？'}</p>
    {items.map((text,i) => <button aria-pressed={choice === i} key={text} onClick={() => setChoice(i)}>{text}</button>)}
    {choice >= 0 && <p role="status">{choice === correct ? '正确。' : '再想想。'}{stock ? '没报错也可以影响零行。用本次更新的结果判断是否拿到了名额。' : '等于 x 也需要排除，所以要跳过 mid。'}</p>}
  </details>;
}

export default function Practice({open,onClose}: Props) {
  const [mode,setMode] = useState<Mode>(() => location.hash === '#bound' ? 'bound' : 'stock');
  return <div className="tablet-home ps-practice">
    <div className="ps-nav"><div>
      <b><Aperture size={21}/> 页航 <span>实验室</span></b>
      <nav>{(['stock','bound'] as Mode[]).map(m => <button key={m} aria-pressed={m === mode} onClick={() => {
        setMode(m);
        history.replaceState(history.state, '', '#' + m);
        window.scrollTo(0,0);
      }}>
        {m === 'stock' ? 'Java 并发' : '二分查找'}</button>)}</nav>
      <button className="ps-text" onClick={onClose}><BookOpen size={16}/>回书架</button>
    </div></div>
    {(['stock','bound'] as Mode[]).map(m => <div hidden={mode !== m} key={m}><Experiment mode={m} open={open}/></div>)}
  </div>;
}
