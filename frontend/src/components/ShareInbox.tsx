import { useEffect, useRef, useState } from 'react';
import { Capacitor } from '@capacitor/core';
import { createDocument, importLinkDocument } from '../api/documents';
import { deriveTextDocumentTitle } from '../lib/document-category';
import { sharedUrl } from '../lib/sharedUrl';
import {
  BookmarkPlus,
  CheckCircle2,
  ClipboardPaste,
  Clock,
  Eye,
  FileText,
  FolderOpen,
  Upload,
} from 'lucide-react';
import type { DocumentItem } from '../types/document';
import { getDocumentReadBlockReason } from '../lib/documentReadiness';
import {
  describeNativeShareError,
  describeShare,
  normalizeShareEntryType,
  readShareFile,
  resolveDefaultShareAction,
  validateReadLaterInboxItem,
  validateTempViewFileHandle,
  type IncomingSharePayload,
} from '../lib/shareFile';
import {
  HANDOFF_SHARE_TEXT_EVENT,
  createSessionFromNativeHandle,
  createWebTempReadingSession,
  dispatchOpenQuickLookup,
  dispatchOpenReadLaterInbox,
  dispatchOpenTempReading,
  pageSailSharePlugin,
} from '../lib/tempReadingBridge';
import {
  enqueuePendingFileUpload,
  enqueuePendingLinkImport,
  enqueuePendingTextDraft,
} from '../offline/uploadQueue';
import { queuePendingVectorSync } from '../offline/pendingVectorSync';
import { useAppStore } from '../store/useAppStore';

export function ShareInbox({ onRead }: { onRead: (doc: DocumentItem) => void }) {
  const dark = useAppStore((state) => state.theme === 'dark');
  const filePickerRef = useRef<HTMLInputElement>(null);
  const [docId, setDocId] = useState('');
  const [taskId, setTaskId] = useState('');
  const [savedMode, setSavedMode] = useState<'shelf' | 'read_later' | null>(null);
  const [savedInboxId, setSavedInboxId] = useState('');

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
  const [items, setItems] = useState<IncomingSharePayload[]>([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [saved, setSaved] = useState(false);
  const opSeqRef = useRef(0);

  useEffect(() => {
    const quick = () => setItems((previous) => [...previous, { text: '' }]);
    const handoff = (event: Event) => {
      const text = (event as CustomEvent<{ text?: string }>).detail?.text?.trim();
      if (!text) return;
      setItems((previous) => [...previous, { text, entryType: 'send' }]);
    };
    window.addEventListener('pagesail:quick-text', quick);
    window.addEventListener(HANDOFF_SHARE_TEXT_EVENT, handoff);
    return () => {
      window.removeEventListener('pagesail:quick-text', quick);
      window.removeEventListener(HANDOFF_SHARE_TEXT_EVENT, handoff);
    };
  }, []);

  useEffect(() => {
    if (lab) {
      const simulate = async () => {
        const { shareExample } = await import('../lib/labShares');
        setItems((previous) => [...previous, { text: shareExample, example: true }]);
      };
      window.addEventListener('pagesail:share-example', simulate);
      return () => window.removeEventListener('pagesail:share-example', simulate);
    }
    if (Capacitor.getPlatform() !== 'android') return;
    const listener = pageSailSharePlugin.addListener('share', (item) => {
      const entryType = normalizeShareEntryType(item.entryType);
      if (entryType === 'process_text') {
        const selected = (item.text ?? '').trim();
        if (!selected) return;
        dispatchOpenQuickLookup({
          text: selected,
          entryType: 'process_text',
          readonly: item.readonly,
        });
        return;
      }
      if (item.token || item.error) {
        setItems((previous) => [...previous, { ...item, entryType }]);
        return;
      }
      const { text = '', title } = item;
      if (!text.trim()) return;
      const draft = title && !text.includes(title) ? title + '\n\n' + text : text;
      setItems((previous) => [...previous, { text: draft, entryType }]);
    });
    return () => {
      void listener.then((handle) => handle.remove());
    };
  }, [lab]);

  if (!items.length) return null;
  const current = items[0];
  const { text = '', token, error, example } = current;
  const entryType = normalizeShareEntryType(current.entryType);
  const defaultAction = resolveDefaultShareAction(entryType);
  const info = token ? describeShare(current) : null;
  const url = sharedUrl(text);

  const close = (keepToken = false) => {
    opSeqRef.current += 1;
    setBusy(false);
    if (token && !keepToken) void pageSailSharePlugin.release({ token }).catch(() => {});
    setItems((previous) => previous.slice(1));
    setMessage('');
    setSaved(false);
    setSavedMode(null);
    setSavedInboxId('');
    setDocId('');
    setTaskId('');
  };

  async function paste() {
    setBusy(true);
    const opSeq = ++opSeqRef.current;
    try {
      const value =
        Capacitor.getPlatform() === 'android'
          ? (await pageSailSharePlugin.pasteText()).text
          : await navigator.clipboard.readText();
      if (!value.trim()) throw new Error();
      if (opSeqRef.current !== opSeq) return;
      setItems((previous) => [{ ...previous[0], text: value }, ...previous.slice(1)]);
      setMessage('');
    } catch {
      if (opSeqRef.current !== opSeq) return;
      setMessage('未读到文字，请长按输入框手动粘贴。');
    } finally {
      if (opSeqRef.current !== opSeq) return;
      setBusy(false);
    }
  }

  async function readNow() {
    setBusy(true);
    const opSeq = ++opSeqRef.current;
    try {
      const store = useAppStore.getState();
      if (!store.findDocumentById(docId)) await store.fetchDocuments({ silent: true });
      const doc = await store.ensureDocumentDetail(docId);
      if (opSeqRef.current !== opSeq) return;
      const reason = getDocumentReadBlockReason(doc);
      if (!doc || reason) {
        setMessage(reason || '正在同步，请稍后从书架打开。');
        return;
      }
      onRead(doc);
      close();
    } catch {
      if (opSeqRef.current !== opSeq) return;
      setMessage('暂时无法打开，请稍后在书架查看。');
    } finally {
      if (opSeqRef.current !== opSeq) return;
      setBusy(false);
    }
  }

  async function openTempView() {
    if (!token || !info || busy) return;
    setBusy(true);
    const opSeq = ++opSeqRef.current;
    setMessage('');
    try {
      const rawHandle = await pageSailSharePlugin.copyToTempView({
        token,
        fileName: info.name || undefined,
        mime: info.mime,
      });
      if (opSeqRef.current !== opSeq) return;
      const handle = validateTempViewFileHandle(rawHandle);
      if (!handle) {
        throw new Error('corrupted');
      }
      const session = createSessionFromNativeHandle(handle, 'temp_view');
      void pageSailSharePlugin.release({ token }).catch(() => {});
      dispatchOpenTempReading(session);
      close(true);
    } catch (e) {
      if (opSeqRef.current !== opSeq) return;
      setMessage(describeNativeShareError(e));
    } finally {
      if (opSeqRef.current !== opSeq) return;
      setBusy(false);
    }
  }

  async function saveToReadLater() {
    if (!token || !info || busy) return;
    setBusy(true);
    const opSeq = ++opSeqRef.current;
    setMessage('');
    try {
      const rawItem = await pageSailSharePlugin.copyToReadLater({
        token,
        fileName: info.name || undefined,
        mime: info.mime,
      });
      if (opSeqRef.current !== opSeq) return;
      const validated = validateReadLaterInboxItem(rawItem);
      if (!validated) {
        throw new Error('corrupted');
      }
      void pageSailSharePlugin.release({ token }).catch(() => {});
      setSaved(true);
      setSavedMode('read_later');
      setSavedInboxId(validated.id);
      setMessage('已保存到本机收件箱，不上传、不进入书架搜索。');
    } catch (e) {
      if (opSeqRef.current !== opSeq) return;
      setMessage(describeNativeShareError(e));
    } finally {
      if (opSeqRef.current !== opSeq) return;
      if (opSeqRef.current !== opSeq) return;
      setBusy(false);
    }
  }

  async function saveFileToShelf() {
    if (!token || !info || busy) return;
    setBusy(true);
    const opSeq = ++opSeqRef.current;
    try {
      const file = await readShareFile(info.mime, () => pageSailSharePlugin.readChunk({ token }), info.name);
      const task = await enqueuePendingFileUpload(file);
      if (opSeqRef.current !== opSeq) return;
      setTaskId(task.id);
      useAppStore.getState().refreshPendingUploadCount();
      if (opSeqRef.current !== opSeq) return;
      setSaved(true);
      setSavedMode('shelf');
      setMessage('已加入本机队列。联网后回到书架查看上传和解析进度。');
    } catch (e) {
      if (opSeqRef.current !== opSeq) return;
      setMessage(describeNativeShareError(e));
    } finally {
      if (opSeqRef.current !== opSeq) return;
      setBusy(false);
    }
  }

  async function handlePickedFile(file: File) {
    setBusy(true);
    const opSeq = ++opSeqRef.current;
    setMessage('');
    try {
      const session = await createWebTempReadingSession(file, 'temp_view');
      if (opSeqRef.current !== opSeq) return;
      dispatchOpenTempReading(session);
      close();
    } catch (e) {
      if (opSeqRef.current !== opSeq) return;
      setMessage(describeNativeShareError(e));
    } finally {
      if (opSeqRef.current !== opSeq) return;
      setBusy(false);
    }
  }

  async function save(link: string | null) {
    if (busy || !text.trim()) return;
    setBusy(true);
    const opSeq = ++opSeqRef.current;
    const draft = { title: deriveTextDocumentTitle(text), raw_content: text.trim() };
    try {
      if (lab) {
        setDocId((await import('../lib/labShares')).saveLabShare(draft));
        await useAppStore.getState().fetchDocuments({ silent: true });
        setMessage(
          example
            ? '已存入当前浏览器。去读价格案例，试试查找「补一行日志」。'
            : '已存入当前浏览器的体验书架。',
        );
      } else if (!navigator.onLine) {
        setTaskId(
          (link ? enqueuePendingLinkImport({ url: link }) : enqueuePendingTextDraft(draft)).id,
        );
        useAppStore.getState().refreshPendingUploadCount();
        setMessage('已加入本机待同步队列，联网后可在书架同步。');
      } else {
        const result = link ? await importLinkDocument({ url: link }) : await createDocument(draft);
        setDocId(result.doc_id);
        setMessage('已存入书架');
        void (async () => {
          queuePendingVectorSync([result.doc_id]);
          const store = useAppStore.getState();
          await store.fetchDocuments({ silent: true });
          await store.ensureDocumentDetail(result.doc_id);
        })().catch(() => {
          /* Cloud save succeeded. Normal library sync can retry. */
        });
      }
      setSaved(true);
      setSavedMode('shelf');
    } catch {
      if (opSeqRef.current !== opSeq) return;
      setMessage(
        link
          ? '提取失败，可以只保存分享文字和链接。'
          : '保存失败，内容还在这里，请检查网络后重试。',
      );
    } finally {
      setBusy(false);
    }
  }

  const Icon = saved ? CheckCircle2 : token ? FileText : BookmarkPlus;
  const primary =
    'flex w-full items-center justify-center gap-2 rounded-xl bg-[#6B46C1] px-3 py-3 font-semibold text-white transition active:scale-[.99] disabled:opacity-40';
  const secondary =
    'flex w-full items-center justify-center gap-2 rounded-xl border border-current/15 bg-slate-400/10 px-3 py-2.5 font-medium transition active:scale-[.99] disabled:opacity-40';

  return (
    <div className="fixed inset-0 z-[200] grid place-items-center bg-slate-950/40 p-4 backdrop-blur-sm">
      <input
        ref={filePickerRef}
        hidden
        type="file"
        accept=".pdf,image/*"
        onChange={(e) => {
          const picked = e.target.files?.[0];
          if (picked) void handlePickedFile(picked);
          e.target.value = '';
        }}
      />
      <section
        role="dialog"
        aria-modal="true"
        aria-label="分享至 PageSail"
        className={
          'max-h-[88dvh] w-full min-w-0 max-w-md space-y-4 overflow-y-auto overscroll-contain rounded-3xl p-5 text-sm leading-6 shadow-xl sm:p-6 ' +
          (dark ? 'bg-[#222227] text-gray-100' : 'bg-white text-slate-800')
        }
      >
        <h2 className="flex items-center gap-3 text-lg font-semibold">
          <span className="rounded-xl bg-violet-400/15 p-2 text-violet-500">
            <Icon size={20} />
          </span>
          {saved
            ? savedMode === 'read_later'
              ? '已存入本机收件箱'
              : docId
                ? '已存入书架'
                : '已加入队列'
            : token
              ? entryType === 'view'
                ? '外部文件打开'
                : '收到分享文件'
              : '保存到 PageSail'}
        </h2>

        {!saved && error && (
          <div className="space-y-3">
            <p>
              {error === 'full'
                ? '请先处理已收到的文件，再重新分享。'
                : '无法读取分享地址或授权已过期，请从原应用重新分享，或先另存为本地文件后再打开。'}
            </p>
            <button
              type="button"
              disabled={busy}
              onClick={() => filePickerRef.current?.click()}
              className={primary}
            >
              <FolderOpen size={17} />
              从系统文件选择器打开
            </button>
          </div>
        )}

        {!saved &&
          token &&
          (info ? (
            <div className="space-y-3">
              <div className="rounded-xl bg-slate-400/10 p-4">
                <p className="break-all font-medium">
                  {info.name || info.extension.toUpperCase() + ' 文件'}
                </p>
                <p className="mt-1 text-xs leading-5 opacity-70">
                  先决定本次处理方式。临时查看与稍后处理默认不上传、不入书架（上限 25 MB）。
                </p>
              </div>
              <div className="space-y-2">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void openTempView()}
                  className={defaultAction === 'temp_view' ? primary : secondary}
                >
                  <Eye size={17} />
                  <span>仅本次查看（零上传 · 关闭即清理）</span>
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void saveToReadLater()}
                  className={defaultAction === 'choose' ? primary : secondary}
                >
                  <Clock size={17} />
                  <span>稍后处理（存入本机收件箱）</span>
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void saveFileToShelf()}
                  className={secondary}
                >
                  <Upload size={17} />
                  <span>加入书架（联网后上传解析）</span>
                </button>
              </div>
              <p className="text-[11px] leading-5 opacity-65">
                「加入书架」将把原件加入本机上传队列，联网后发送至云端解析并建立检索索引。
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              <p>文件类型不明确或与文件名不符。请先保存文件，再通过系统文件选择器打开或从书架导入。</p>
              <button
                type="button"
                disabled={busy}
                onClick={() => filePickerRef.current?.click()}
                className={primary}
              >
                <FolderOpen size={17} />
                从系统文件选择器打开
              </button>
            </div>
          ))}

        {!saved && !error && !token && (
          <>
            <div className="rounded-2xl border border-current/10 bg-slate-400/5 p-3 focus-within:border-violet-400">
              <textarea
                aria-label="分享内容"
                placeholder="粘贴文章链接、摘录或笔记…"
                className="block h-24 w-full resize-none bg-transparent outline-none"
                value={text}
                disabled={busy}
                onChange={(e) => {
                  setMessage('');
                  setItems([{ ...items[0], text: e.target.value }, ...items.slice(1)]);
                }}
              />
              {!text && (
                <button
                  className="flex items-center gap-1.5 py-1 font-medium text-violet-500"
                  disabled={busy}
                  onClick={() => void paste()}
                >
                  <ClipboardPaste size={16} />
                  从剪贴板粘贴
                </button>
              )}
              {url && (
                <div className="truncate border-t border-current/10 pt-2 text-xs font-medium">
                  已识别链接 · {new URL(url).hostname}
                </div>
              )}
            </div>
            <p className="text-xs leading-5 opacity-70">
              {lab ? '体验模式 · 仅存于此浏览器。' : '保存会同步到云端。分享视频仅保存文字和链接。'}
            </p>
            <button disabled={busy || !text.trim()} onClick={() => void save(null)} className={primary}>
              保存分享内容
            </button>
            {!lab && url && (
              <button
                disabled={busy}
                className="w-full rounded-xl bg-violet-400/10 py-2.5 font-medium"
                onClick={() => void save(url)}
              >
                仅提取网页正文 · {new URL(url).hostname}
              </button>
            )}
          </>
        )}

        <p className="break-words empty:hidden" role="status">
          {busy
            ? '处理中…'
            : message === '已存入书架'
              ? '可以现在阅读，也可以稍后从书架打开。'
              : message}
        </p>

        {/* M7: offer system file picker recovery on late URI/copy failures too. */}
        {!saved && !busy && Boolean(message) && token && (
          <button
            type="button"
            onClick={() => filePickerRef.current?.click()}
            className={secondary}
          >
            <FolderOpen size={17} />
            从系统文件选择器打开
          </button>
        )}

        {saved && savedMode === 'read_later' && (
          <div className="space-y-2">
            <button
              type="button"
              disabled={busy || !savedInboxId}
              className={primary}
              onClick={() => {
                dispatchOpenReadLaterInbox();
                close(true);
              }}
            >
              打开本机收件箱
            </button>
          </div>
        )}
        {saved && docId && (
          <button disabled={busy} className={primary} onClick={() => void readNow()}>
            立即阅读
          </button>
        )}
        <button className="w-full py-2 opacity-75" onClick={() => close()}>
          {busy && !saved ? '取消并关闭' : saved ? (docId ? '稍后再读' : '完成') : '取消'}
        </button>
      </section>
    </div>
  );
}
