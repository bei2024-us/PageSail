import { useCallback, useEffect, useRef, useState } from 'react';
import { Clock, Eye, FolderOpen, Trash2, Upload, X } from 'lucide-react';
import { describeNativeShareError } from '../lib/shareFile';
import {
  createWebTempReadingSession,
  deleteReadLaterEntry,
  exportSessionToFile,
  formatByteSize,
  listReadLaterEntries,
  openReadLaterAsSession,
  type ReadLaterEntry,
  type TempReadingSession,
} from '../lib/tempReadingBridge';
import { enqueuePendingFileUpload } from '../offline/uploadQueue';
import { useAppStore } from '../store/useAppStore';

export type ReadLaterInboxProps = {
  dark: boolean;
  onClose: () => void;
  onOpenSession: (session: TempReadingSession) => void;
};

export default function ReadLaterInbox({ dark, onClose, onOpenSession }: ReadLaterInboxProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [entries, setEntries] = useState<ReadLaterEntry[]>([]);
  const [totalBytes, setTotalBytes] = useState(0);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState('');
  const [notice, setNotice] = useState('');

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const result = await listReadLaterEntries();
      setEntries(result.items);
      setTotalBytes(result.totalBytes);
    } catch (e) {
      setNotice(describeNativeShareError(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const el = dialogRef.current!;
    el.showModal();
    void refresh();
    return () => el.close();
  }, [refresh]);

  const handleOpenEntry = async ({ id, storage }: ReadLaterEntry) => {
    setBusyId(id);
    setNotice('');
    try {
      const session = await openReadLaterAsSession(id, storage);
      onClose();
      onOpenSession(session);
    } catch (e) {
      setNotice(describeNativeShareError(e));
    } finally {
      setBusyId('');
    }
  };

  const handleDeleteEntry = async ({ id, storage }: ReadLaterEntry) => {
    setBusyId(id);
    setNotice('');
    try {
      await deleteReadLaterEntry(id, storage);
      await refresh();
      setNotice('已删除本机副本。');
    } catch (e) {
      setNotice(describeNativeShareError(e));
    } finally {
      setBusyId('');
    }
  };

  const handlePromoteToShelf = async ({ id, storage }: ReadLaterEntry) => {
    setBusyId(id);
    setNotice('');
    try {
      const session = await openReadLaterAsSession(id, storage);
      const file = await exportSessionToFile(session);
      await enqueuePendingFileUpload(file);
      useAppStore.getState().refreshPendingUploadCount();
      setNotice('已加入书架上传队列，联网后将上传云端解析。');
    } catch (e) {
      setNotice(describeNativeShareError(e));
    } finally {
      setBusyId('');
    }
  };

  const handlePickLocalFile = async (file: File) => {
    setNotice('');
    try {
      const session = await createWebTempReadingSession(file, 'temp_view');
      onClose();
      onOpenSession(session);
    } catch (e) {
      setNotice(describeNativeShareError(e));
    }
  };

  return (
    <dialog
      ref={dialogRef}
      onCancel={onClose}
      aria-label="本机收件箱"
      className={
        'm-auto w-[min(94vw,640px)] rounded-3xl p-0 shadow-2xl backdrop:bg-slate-950/35 ' +
        (dark ? 'bg-[#1e2026] text-slate-100' : 'bg-white text-slate-800')
      }
    >
      <input
        ref={fileInputRef}
        hidden
        type="file"
        accept=".pdf,image/*"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) void handlePickLocalFile(file);
          e.target.value = '';
        }}
      />
      <div className="flex max-h-[85dvh] flex-col gap-4 p-5 sm:p-6">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <span className="rounded-xl bg-violet-500/15 p-2 text-violet-500">
              <Clock size={18} />
            </span>
            <div>
              <h2 className="text-lg font-semibold">本机收件箱</h2>
              <p className="text-[11px] opacity-70">
                共 {entries.length} 份 · 占用 {formatByteSize(totalBytes)}
              </p>
            </div>
          </div>
          <button type="button" aria-label="关闭本机收件箱" onClick={onClose}>
            <X size={20} />
          </button>
        </div>

        <p className="rounded-xl bg-slate-400/10 px-3 py-2 text-xs leading-5 opacity-80">
          此处仅保存你选择「稍后处理」的本机私有副本，与书架「待整理」文件夹完全分离；默认不上传、不进入全文或语义搜索。
        </p>

        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="flex items-center gap-1.5 rounded-xl bg-[#6B46C1] px-3 py-2 text-xs font-medium text-white"
          >
            <FolderOpen size={15} />
            打开本地文件临时查看
          </button>
        </div>

        {notice && (
          <p role="status" className="text-xs text-teal-600 dark:text-teal-400">
            {notice}
          </p>
        )}

        <div className="space-y-2.5 overflow-y-auto overscroll-contain">
          {loading && <p className="py-6 text-center text-sm opacity-70">读取本机收件箱…</p>}
          {!loading && entries.length === 0 && (
            <p className="py-8 text-center text-sm opacity-65">
              暂无待处理副本。从微信 / QQ 分享或选择本地文件时可存到这里。
            </p>
          )}
          {!loading &&
            entries.map((entry) => {
              const busy = busyId === entry.id;
              return (
                <article
                  key={`${entry.storage}:${entry.id}`}
                  className="flex flex-col gap-2 rounded-2xl border border-current/10 bg-slate-400/5 p-3.5 text-sm sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="min-w-0 space-y-0.5">
                    <p className="break-all font-medium">{entry.fileName}</p>
                    <p className="text-[11px] opacity-65">
                      {formatByteSize(entry.byteSize)} · {entry.createdAt.slice(0, 16).replace('T', ' ')}
                    </p>
                  </div>
                  <div className="flex shrink-0 flex-wrap gap-1.5 text-xs">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleOpenEntry(entry)}
                      className="flex items-center gap-1 rounded-lg bg-[#6B46C1] px-2.5 py-1.5 font-medium text-white disabled:opacity-40"
                    >
                      <Eye size={13} />
                      临时查看
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handlePromoteToShelf(entry)}
                      className="flex items-center gap-1 rounded-lg border border-current/15 px-2.5 py-1.5 hover:bg-slate-400/10 disabled:opacity-40"
                    >
                      <Upload size={13} />
                      转入书架
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      aria-label={`删除 ${entry.fileName}`}
                      onClick={() => void handleDeleteEntry(entry)}
                      className="flex items-center gap-1 rounded-lg border border-rose-500/25 px-2 py-1.5 text-rose-600 hover:bg-rose-500/10 disabled:opacity-40 dark:text-rose-300"
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>
                </article>
              );
            })}
        </div>
      </div>
    </dialog>
  );
}
