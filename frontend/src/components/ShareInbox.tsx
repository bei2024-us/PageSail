import { useEffect, useState } from 'react';
import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core';
import { createDocument, importLinkDocument } from '../api/documents';
import { deriveTextDocumentTitle } from '../lib/document-category';
import { sharedUrl } from '../lib/sharedUrl';
import { CheckCircle2, ClipboardPaste, FileText, BookmarkPlus } from 'lucide-react';
import type { DocumentItem } from '../types/document';
import { getDocumentReadBlockReason } from '../lib/documentReadiness';
import { readShareFile, describeShare, type Chunk } from '../lib/shareFile';
import { enqueuePendingFileUpload, enqueuePendingLinkImport, enqueuePendingTextDraft } from '../offline/uploadQueue';
import { queuePendingVectorSync } from '../offline/pendingVectorSync';
import { useAppStore } from '../store/useAppStore';

type Share = { title?: string; text?: string; token?: string; mime?: string; name?: string; providerMime?: string; error?: string; example?: boolean };
const receiver = registerPlugin<{
  pasteText(): Promise<{text:string}>;
  readChunk(args: {token: string}): Promise<Chunk>;
  release(args: {token: string}): Promise<void>;
  addListener(name: 'share', handle: (share: Share) => void): Promise<PluginListenerHandle>;
}>('PageSailShare');

export function ShareInbox({onRead}: {onRead: (doc: DocumentItem) => void}) {
  const dark = useAppStore(state => state.theme === 'dark');
  const [docId, setDocId] = useState('');
  const [taskId, setTaskId] = useState('');
  useEffect(() => {
    if (!taskId) return;
    const ready = (event: Event) => {
      const result = (event as CustomEvent).detail;
      if (result.taskId !== taskId) return;
      setDocId(result.docId);
      setMessage('已完成导入');
    };
    window.addEventListener('pagesail:import-ready', ready);
    return () => window.removeEventListener('pagesail:import-ready', ready);
  }, [taskId]);
  const lab = import.meta.env.VITE_READER_LAB === 'true';
  const [items, setItems] = useState<Share[]>([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    const quick = () => setItems(previous => [...previous, {text: ''}]);
    window.addEventListener('pagesail:quick-text', quick);
    return () => window.removeEventListener('pagesail:quick-text', quick);
  }, []);
  useEffect(() => {
    if (lab) {
      const simulate = async () => {
        const { shareExample } = await import('../lib/labShares');
        setItems(previous => [...previous, {text:shareExample, example:true}]);
      };
      window.addEventListener('pagesail:share-example', simulate);
      return () => window.removeEventListener('pagesail:share-example', simulate);
    }
    if (Capacitor.getPlatform() !== 'android') return;
    const listener = receiver.addListener('share', (item) => {
      if (item.token || item.error) {
        setItems(previous => [...previous, item]);
        return;
      }
      const {text = '', title} = item;
      if (!text.trim()) return;
      const draft = title && !text.includes(title) ? title + '\n\n' + text : text;
      setItems(previous => [...previous, {text:draft}]);
    });
    return () => { void listener.then(handle => handle.remove()); };
  }, []);
  if (!items.length) return null;
  const {text = '', token, error, example} = items[0];
  const info = token ? describeShare(items[0]) : null;
  const url = sharedUrl(text);
  const close = () => {
    if (token) void receiver.release({token}).catch(() => {});
    setItems(previous => previous.slice(1));
    setMessage('');
    setSaved(false);
    setDocId('');
    setTaskId('');
  };
  async function paste() {
    setBusy(true);
    try {
      const value = Capacitor.getPlatform() === 'android'
        ? (await receiver.pasteText()).text : await navigator.clipboard.readText();
      if (!value.trim()) throw new Error();
      setItems(previous => [{...previous[0],text:value},...previous.slice(1)]);
      setMessage('');
    } catch {
      setMessage('未读到文字，请长按输入框手动粘贴。');
    } finally { setBusy(false); }
  }
  async function readNow() {
    setBusy(true);
    try {
      const store = useAppStore.getState();
      if (!store.findDocumentById(docId)) await store.fetchDocuments({silent:true});
      const doc = await store.ensureDocumentDetail(docId);
      const reason = getDocumentReadBlockReason(doc);
      if (!doc || reason) {
        setMessage(reason || '正在同步，请稍后从书架打开。');
        return;
      }
      onRead(doc);
      close();
    } catch { setMessage('暂时无法打开，请稍后在书架查看。'); }
    finally { setBusy(false); }
  }
  async function saveFile() {
    if (!token || !info || busy) return;
    setBusy(true);
    try {
      const file = await readShareFile(info.mime, () => receiver.readChunk({token}), info.name);
      const task = await enqueuePendingFileUpload(file);
      setTaskId(task.id);
      useAppStore.getState().refreshPendingUploadCount();
      setSaved(true);
      setMessage('已加入本机队列。联网后回到书架查看上传和解析进度。');
    } catch (e) {
      setMessage(e instanceof Error && e.message === 'oversize' ? '文件超过 25 MB。' : '无法暂存，请检查空间或从原应用重新分享。');
    } finally {
      setBusy(false);
    }
  }
  async function save(link: string | null) {
    if (busy || !text.trim()) return;
    setBusy(true);
    const draft = { title: deriveTextDocumentTitle(text), raw_content: text.trim() };
    try {
      if (lab) {
        setDocId((await import('../lib/labShares')).saveLabShare(draft));
        await useAppStore.getState().fetchDocuments({ silent: true });
        setMessage(example ? '已存入当前浏览器。去读价格案例，试试查找「补一行日志」。' : '已存入当前浏览器的体验书架。');
      } else if (!navigator.onLine) {
        setTaskId((link ? enqueuePendingLinkImport({ url: link }) : enqueuePendingTextDraft(draft)).id);
        useAppStore.getState().refreshPendingUploadCount();
        setMessage('已加入本机待同步队列，联网后可在书架同步。');
      } else {
        const result = link ? await importLinkDocument({ url: link }) : await createDocument(draft);
        setDocId(result.doc_id);
        setMessage('已存入书架');
        // Cache the full text even if the user never opens the shared item.
        void (async () => {
          queuePendingVectorSync([result.doc_id]);
          const store = useAppStore.getState();
          await store.fetchDocuments({ silent: true });
          await store.ensureDocumentDetail(result.doc_id);
        })().catch(() => { /* Cloud save succeeded. Normal library sync can retry. */ });
      }
      setSaved(true);
    } catch {
      setMessage(link ? '提取失败，可以只保存分享文字和链接。' : '保存失败，内容还在这里，请检查网络后重试。');
    } finally {
      setBusy(false);
    }
  }
  const Icon = saved ? CheckCircle2 : token ? FileText : BookmarkPlus;
  const primary = 'w-full rounded-xl bg-[#6B46C1] px-3 py-3 font-semibold text-white transition active:scale-[.99] disabled:opacity-40';
  return (
    <div className="fixed inset-0 z-[200] grid place-items-center bg-slate-950/40 p-4 backdrop-blur-sm">
      <section role="dialog" aria-modal="true" aria-label="分享至 PageSail"
        className={'max-h-[88dvh] w-full min-w-0 max-w-md space-y-4 overflow-y-auto overscroll-contain rounded-3xl p-5 text-sm leading-6 shadow-xl sm:p-6 ' +
          (dark ? 'bg-[#222227] text-gray-100' : 'bg-white text-slate-800')}>
        <h2 className="flex items-center gap-3 text-lg font-semibold">
          <span className="rounded-xl bg-violet-400/15 p-2 text-violet-500"><Icon size={20}/></span>
          {saved ? docId ? '已存入书架' : '已加入队列' : '保存到 PageSail'}
        </h2>
        {!saved && error && <p>{error === 'full' ? '请先处理已收到的文件，再重新分享。' : '无法读取分享内容，请从原应用重新分享或在书架选择文件。'}</p>}
        {!saved && token && (info ? <>
          <div className="rounded-xl bg-slate-400/10 p-4">
            <p className="break-all font-medium">{info.name || info.extension.toUpperCase() + ' 文件'}</p>
            <p className="mt-1 text-xs leading-5 opacity-70">确认后在本机暂存，联网时上传解析。文件上限 25 MB。</p>
          </div>
          <button disabled={busy} onClick={() => void saveFile()} className={primary}>加入导入队列</button>
        </> : <p>文件类型不明确或与文件名不符。请先保存文件，再从书架选择导入。</p>)}
        {!saved && !error && !token && <>
          <div className="rounded-2xl border border-current/10 bg-slate-400/5 p-3 focus-within:border-violet-400">
            <textarea aria-label="分享内容" placeholder="粘贴文章链接、摘录或笔记…" className="block h-24 w-full resize-none bg-transparent outline-none" value={text} disabled={busy}
              onChange={e => {setMessage(''); setItems([{...items[0], text:e.target.value}, ...items.slice(1)]);}} />
            {!text && <button className="flex items-center gap-1.5 py-1 font-medium text-violet-500" disabled={busy} onClick={() => void paste()}>
              <ClipboardPaste size={16}/>从剪贴板粘贴</button>}
            {url && <div className="truncate border-t border-current/10 pt-2 text-xs font-medium">已识别链接 · {new URL(url).hostname}</div>}
          </div>
          <p className="text-xs leading-5 opacity-70">{lab ? '体验模式 · 仅存于此浏览器。' : '保存会同步到云端。分享视频仅保存文字和链接。'}</p>
          <button disabled={busy || !text.trim()} onClick={() => void save(null)} className={primary}>保存分享内容</button>
          {!lab && url && <button disabled={busy} className="w-full rounded-xl bg-violet-400/10 py-2.5 font-medium" onClick={() => void save(url)}>
            仅提取网页正文 · {new URL(url).hostname}
          </button>}
        </>}
        <p className="break-words empty:hidden" role="status">{busy ? '处理中…' : message === '已存入书架' ? '可以现在阅读，也可以稍后从书架打开。' : message}</p>
        {saved && docId && <button disabled={busy} className={primary} onClick={() => void readNow()}>立即阅读</button>}
        <button className="w-full py-2 opacity-75" disabled={busy} onClick={close}>{saved ? docId ? '稍后再读' : '完成' : '取消'}</button>
      </section>
    </div>
  );
}
