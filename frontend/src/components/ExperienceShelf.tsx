import { useState } from 'react';
import { ArrowRight, BookOpen, Languages, Network } from 'lucide-react';
import { samples } from '../lib/experience.mjs';
import type { DocumentItem } from '../types/document';
import { createDocument } from '../api/documents';
import { useAppStore } from '../store/useAppStore';

export function ExperienceShelf({ docs, open, onShare }: { onShare?:()=>void; docs: DocumentItem[]; open: (id: string) => void }) {
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const lab = import.meta.env.VITE_READER_LAB === 'true';
  const find = (title: string) => docs.find(doc => doc.title === title);
  const ready = samples.every(item => find(item.title));
  async function install() {
    if (busy) return;
    setBusy(true);
    const store = useAppStore.getState();
    try {
      for (const [i, item] of samples.entries()) {
        setMessage('正在准备资料 ' + (i + 1) + ' / ' + samples.length);
        const existing = store.documents.find(doc => doc.title === item.title);
        const id = existing?.id || (await createDocument(item)).doc_id;
        await store.ensureDocumentDetail(id);
      }
      await store.fetchDocuments({ silent: true });
      setMessage('');
    } catch {
      setMessage('准备中断。可重试，已有同名文章会跳过。');
    } finally {
      setBusy(false);
    }
  }
  if (!lab && !ready && docs.length && !message && window.location.port !== '5180') return null;
  return (
    <section className="relative mb-6 overflow-hidden rounded-[26px] bg-gradient-to-br from-[#44316f] to-[#241d44] px-5 py-5 text-white sm:px-8 sm:py-6">
      <svg aria-hidden="true" className="pointer-events-none absolute inset-y-0 right-0 hidden h-full w-[35%] sm:block"
        viewBox="0 0 320 200" fill="none">
        {Array.from({length: 16}, (_,i) => <path key={i}
          d={'M0 ' + (55 + i * 7) + ' C90 188 180 ' + (-65 + i * 6) + ' 330 ' + (77 + i * 6)}
          stroke="#d8c9ff" strokeWidth=".8" opacity=".45" />)}
        <circle cx="100" cy="106" r="13" fill="#e8b977" /><circle cx="218" cy="52" r="7" fill="#fff8e9" />
      </svg>
      <div className="relative">
        <div className="flex items-center gap-2 text-xs font-medium tracking-widest text-[#e1d5ff]"><Network size={16}/>
          {lab ? '本地体验书架 · ' + docs.length + ' 篇资料' : '云端体验书架'}
        </div>
        <h2 className="mt-3 text-xl sm:text-2xl font-semibold tracking-tight">再遇见收藏过的片段</h2>
        <p className="mb-5 mt-2 text-sm leading-6 text-[#e1dcf2]">
          {ready ? '从一次价格异常或一道翻译题开始。' : '一键添加六篇自编资料。会写入当前云端设备并触发索引。'}
        </p>
        {ready && !busy ? <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:gap-3">
          <button className="flex items-center justify-center gap-1 rounded-xl bg-[#ffffff] px-1 py-3 text-sm sm:px-4 font-semibold text-[#44316f]"
            onClick={() => open(find(samples[0].title)!.id)}><BookOpen size={16}/>追查旧价格 <ArrowRight className="hidden sm:block" size={15}/></button>
          <button className="flex items-center justify-center gap-1 rounded-xl border border-white/40 px-1 py-3 text-sm sm:px-4 font-semibold"
            onClick={() => open(find(samples[3].title)!.id)}><Languages size={16}/>找回一句英语</button>
          {lab && <button className="col-span-2 py-2 text-sm text-violet-100 underline underline-offset-4 sm:px-3"
            onClick={() => { onShare?.(); window.dispatchEvent(new Event('pagesail:share-example')); }}>模拟收到分享</button>}
        </div> : !lab && <button disabled={busy} className="rounded-xl bg-white px-4 py-2 text-sm text-teal-900" onClick={install}>
          {busy ? message : '添加体验资料'}
        </button>}
        {!busy && message && <p role="status">{message}</p>}
      </div>
    </section>
  );
}
