import { getOrCreateDeviceUUID } from '../utils/device';
import type { Connection } from '../offline/connections';
import { useEffect, useRef, useState } from 'react';
import { fetchInlineRag } from '../api/rag';
import { useAppStore } from '../store/useAppStore';
import { readHiddenDocumentIds } from '../offline/hiddenDocuments';
import { angles, type Angle, explore, takeExploration } from '../lib/exploration';
import { MathRichText } from './MathRichText';

export type ConnectionProps = {
  nearby: ((text: string) => Connection[]) | null;
  onConnect: (question: string, hit: Connection) => boolean;
};

type Props = ConnectionProps & {
  docId: string;
  context: string;
  question?: string;
  onSave: (idea: string, intent:string) => boolean;
};

export function Exploration({ docId, context, question, onSave, nearby, onConnect }: Props) {
  const lab = import.meta.env.VITE_READER_LAB === 'true';
  const [options, setOptions] = useState(false);
  const [angle, setAngle] = useState<Angle>('找盲点');
  const [draft, setDraft] = useState('');
  const [intent, setIntent] = useState('');
  const [looking, setLooking] = useState('');
  const [collapsed, setCollapsed] = useState(false);
  const [cards, setCards] = useState<{ idea: string; hit?: Connection; cloud?: Connection }[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState<string[]>([]);
  const requested = useRef(false);
  async function searchCloud(idea:string) {
    if (looking || busy) return;
    setLooking(idea);
    setError('');
    try {
      const {hits} = await fetchInlineRag({current_text:idea, top_k:3, exclude_doc_id:docId});
      const hidden = new Set(readHiddenDocumentIds());
      const device = getOrCreateDeviceUUID();
      const docs = useAppStore.getState().documents.filter(d => d.device_uuid === device);
      const hit = hits.find(h => h.doc_id !== docId && !hidden.has(h.doc_id) &&
        docs.some(d => d.id === h.doc_id) && h.content.trim());
      if (!hit) { setError('云端个人资料中也没有找到可用片段。可以先保留方向。'); return; }
      const source = {docId:hit.doc_id,title:docs.find(d => d.id===hit.doc_id)!.title,
        score:hit.score,excerpt:hit.content.slice(0,600),reason:'云端个人资料'};
      setCards(prev => prev.map(c => c.idea===idea ? {...c,cloud:source} : c));
    } catch { setError('云端资料检索暂不可用，仍可保留这个问题。'); }
    finally { setLooking(''); }
  }

  async function run() {
    if (requested.current || !context.trim()) return;
    requested.current = true;
    setCollapsed(false);
    setBusy(true);
    const focus = (question ?? draft).trim();
    setIntent([angle, focus].filter(Boolean).join(' · '));
    setCards([]);
    setSaved([]);
    setError('');
    try {
      if (lab) {
        const hints = nearby?.(focus + ' ' + context) || [];
        const unique = hints.filter((hit, index) => hints.findIndex(h => h.docId === hit.docId) === index);
        if (!unique.length) throw new Error();
        setCards(unique.slice(0, 3).map(hit => ({ hit, idea: hit.via
          ? '从「' + hit.reason + '」出发，换一个语境还能用这个表达吗？'
          : '对照《' + hit.title + '》，' + (angle === '补基础' ? '哪些概念要先弄清？' : angle === '换场景' ? '这段经验换个场景还成立吗？' : '原文省略了什么条件？') + '（' + hit.reason + '）' })));
      } else {
        const ideas = await explore(docId, context, focus, angle);
        setCards(ideas.map(idea => ({ idea, hit: nearby?.(idea)[0] })));
      }
    } catch {
      setError(lab ? '暂时没有足够的本地线索，试试选取另一段。' : '未能生成方向，请检查云端连接后重试。');
    } finally {
      requested.current = false;
      setBusy(false);
    }
  }
  useEffect(() => {
    if (question === undefined && context.trim() && takeExploration(docId)) void run();
  }, [docId, context, question]);
  return (
    <section className="my-4 space-y-3 text-left [overflow-wrap:anywhere] font-sans text-xs leading-5 tracking-normal" onPointerUp={e => e.stopPropagation()}>
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          aria-expanded={options}
          onClick={() => setOptions(!options)}
          className="ps-btn-secondary h-8 px-3 text-xs"
        >
          主动联想 · {angle}
        </button>
        <button
          type="button"
          disabled={busy || !!looking}
          onClick={() => void run()}
          className="ps-btn-primary h-8 px-3 text-xs"
        >
          {busy ? '正在寻找方向…' : lab ? '找可对照的资料' : options ? '开始探索' : cards.length ? '换一组' : question === undefined ? '探索文章盲点' : '换个角度想想'}
        </button>
        {cards.length > 0 && (
          <button onClick={() => setCollapsed(!collapsed)} className="ps-btn-ghost h-8 px-2 text-xs">
            {collapsed ? '展开方向' : '收起方向'}
          </button>
        )}
        {lab ? (
          <span className="w-full text-[11px]" style={{ color: 'var(--ps-ink-muted)' }}>
            本地对照练习 · 不调用 AI
          </span>
        ) : (
          <span className="w-full text-[11px]" style={{ color: 'var(--ps-ink-muted)' }}>
            {question === undefined ? '文章摘录与问题' : '选文与问题'}将发送至云端 · 仅供启发，尚未联网查证
          </span>
        )}
      </div>
      {options && (
        <div
          className="space-y-2 rounded-xl border p-3"
          style={{
            borderColor: 'var(--ps-border)',
            backgroundColor: 'var(--ps-bg-subtle)',
          }}
        >
          <div className="flex flex-wrap gap-1.5">
            {(Object.keys(angles) as Angle[]).map((name) => (
              <button
                key={name}
                disabled={busy}
                aria-pressed={name === angle}
                onClick={() => setAngle(name)}
                className={name === angle ? 'ps-btn-primary h-7 px-2.5 text-xs' : 'ps-btn-secondary h-7 px-2.5 text-xs'}
              >
                {name}
              </button>
            ))}
          </div>
          {question === undefined && (
            <input
              maxLength={140}
              value={draft}
              disabled={busy}
              onChange={(e) => setDraft(e.target.value)}
              aria-label="主动联想问题"
              placeholder="想补充什么？例如，这个结论在哪些情况下会失效？"
              className="w-full rounded-lg border px-2.5 py-1.5 text-base sm:text-xs outline-none"
              style={{
                borderColor: 'var(--ps-border-strong)',
                backgroundColor: 'var(--ps-surface)',
                color: 'var(--ps-ink)',
              }}
            />
          )}
          <p style={{ color: 'var(--ps-ink-secondary)' }}>
            {lab ? '本地对照使用关键词和问题模板。' : angles[angle] + '。'}
          </p>
        </div>
      )}
      {error && <p role="status" style={{ color: 'var(--ps-warn)' }}>{error}</p>}
      {!collapsed && !!cards.length && (
        <p style={{ color: 'var(--ps-ink-muted)' }}>{intent} · 相关原文仅供对照</p>
      )}
      {!collapsed && cards.map(({ idea, hit, cloud }, i) => (
        <article
          key={i}
          className="rounded-xl border p-3"
          style={{
            borderColor: 'var(--ps-border-strong)',
            backgroundColor: 'var(--ps-surface)',
          }}
        >
          <div className="whitespace-pre-wrap break-words text-sm leading-6">
            <MathRichText text={idea} compact />
          </div>
          {[hit, cloud].map((hit, index) => hit && (
            <div
              key={index}
              className="my-2.5 rounded-lg border-l-2 p-3"
              style={{
                borderLeftColor: 'var(--ps-accent)',
                backgroundColor: 'var(--ps-bg-subtle)',
              }}
            >
              <b>{hit.reason === '云端个人资料' ? '云端原文' : '本机原文'} · <MathRichText text={hit.title} inline compact /></b>
              <div className="my-1"><MathRichText text={hit.excerpt} compact /></div>
              <button
                className="py-1 font-semibold underline underline-offset-4"
                style={{ color: 'var(--ps-accent)' }}
                disabled={saved.includes(idea)}
                onClick={() => {
                  if (onConnect((lab ? '本地对照' : '延伸思考 · 待查证') + ' · ' + intent + ' · ' + idea, hit)) setSaved(prev => [...prev, idea]);
                  else setError('保存失败，请检查本机空间');
                }}
              >
                {saved.includes(idea) ? '已保留' : '把问题和原文连起来'}
              </button>
            </div>
          ))}
          {!hit && !cloud && (
            <p className="mt-2" style={{ color: 'var(--ps-ink-muted)' }}>
              本机暂未找到可对照的原文
            </p>
          )}
          <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 font-medium [&>button]:py-1.5">
            <button
              style={{ color: 'var(--ps-accent)' }}
              disabled={saved.includes(idea)}
              onClick={() => {
                if (onSave(idea, intent)) setSaved(previous => [...previous, idea]);
                else setError('保存失败，请检查批注数量及本机空间');
              }}
            >
              {saved.includes(idea) ? '已留在原段' : '保留方向'}
            </button>
            {!lab && !saved.includes(idea) && !cloud && (
              <button disabled={!!looking} onClick={() => void searchCloud(idea)}>
                {looking === idea ? '检索中…' : '再查云端个人库'}
              </button>
            )}
            <button
              style={{ color: 'var(--ps-ink-muted)' }}
              onClick={() => setCards(cards.filter((_, index) => index !== i))}
            >
              略过
            </button>
          </div>
        </article>
      ))}
    </section>
  );
}
