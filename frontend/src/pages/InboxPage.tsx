import { useCallback, useEffect, useRef, useState, type DragEvent } from 'react';
import { Clock, Eye, FolderOpen, Inbox, ShieldCheck, Trash2, Upload } from 'lucide-react';
import { describeNativeShareError } from '../lib/shareFile';
import {
  createWebTempReadingSession,
  deleteReadLaterEntry,
  exportSessionToFile,
  formatByteSize,
  listReadLaterEntries,
  openReadLaterAsSession,
  saveTempSessionToReadLater,
  type ReadLaterEntry,
  type TempReadingSession,
} from '../lib/tempReadingBridge';
import { enqueuePendingFileUpload } from '../offline/uploadQueue';
import { useAppStore } from '../store/useAppStore';
import { cn } from '../lib/utils';

export type InboxPageProps = {
  onOpenSession: (session: TempReadingSession) => void;
};

export const FLUSH_PENDING_UPLOADS_EVENT = 'pagesail:flush-pending-uploads';

export default function InboxPage({ onOpenSession }: InboxPageProps) {
  const tempFileInputRef = useRef<HTMLInputElement>(null);
  const laterFileInputRef = useRef<HTMLInputElement>(null);
  const [entries, setEntries] = useState<ReadLaterEntry[]>([]);
  const [totalBytes, setTotalBytes] = useState(0);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState('');
  const [dragging, setDragging] = useState(false);
  const [notice, setNotice] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const pendingUploadCount = useAppStore((s) => s.pendingUploadCount);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const result = await listReadLaterEntries();
      setEntries(result.items);
      setTotalBytes(result.totalBytes);
    } catch (e) {
      setNotice({ kind: 'error', text: describeNativeShareError(e) });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const handleOpenTempFile = async (file: File) => {
    setNotice(null);
    try {
      const session = await createWebTempReadingSession(file, 'temp_view');
      onOpenSession(session);
    } catch (e) {
      setNotice({ kind: 'error', text: describeNativeShareError(e) });
    }
  };

  const handleSaveLaterFile = async (file: File) => {
    setNotice(null);
    setBusyId('stage-later');
    try {
      const session = await createWebTempReadingSession(file, 'temp_view');
      await saveTempSessionToReadLater(session);
      await refresh();
      setNotice({ kind: 'ok', text: `已将「${file.name}」存入本机收件箱，未上传云端。` });
    } catch (e) {
      setNotice({ kind: 'error', text: describeNativeShareError(e) });
    } finally {
      setBusyId('');
    }
  };

  const handleOpenEntry = async (entry: ReadLaterEntry) => {
    setBusyId(entry.id);
    setNotice(null);
    try {
      const session = await openReadLaterAsSession(entry.id, entry.storage);
      onOpenSession(session);
    } catch (e) {
      setNotice({ kind: 'error', text: describeNativeShareError(e) });
    } finally {
      setBusyId('');
    }
  };

  const handleDeleteEntry = async (entry: ReadLaterEntry) => {
    setBusyId(entry.id);
    setNotice(null);
    try {
      await deleteReadLaterEntry(entry.id, entry.storage);
      await refresh();
      setNotice({ kind: 'ok', text: `已删除本机副本「${entry.fileName}」。` });
    } catch (e) {
      setNotice({ kind: 'error', text: describeNativeShareError(e) });
    } finally {
      setBusyId('');
    }
  };

  const handlePromoteToShelf = async (entry: ReadLaterEntry) => {
    setBusyId(entry.id);
    setNotice(null);
    try {
      const session = await openReadLaterAsSession(entry.id, entry.storage);
      const file = await exportSessionToFile(session);
      await enqueuePendingFileUpload(file);
      await deleteReadLaterEntry(entry.id, entry.storage);
      useAppStore.getState().refreshPendingUploadCount();
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent(FLUSH_PENDING_UPLOADS_EVENT));
      }
      await refresh();
      setNotice({
        kind: 'ok',
        text: `已将「${entry.fileName}」转入书架上传队列，并从本机收件箱移除。`,
      });
    } catch (e) {
      setNotice({ kind: 'error', text: describeNativeShareError(e) });
    } finally {
      setBusyId('');
    }
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDragging(false);
    const file = event.dataTransfer.files?.[0];
    if (file) {
      void handleOpenTempFile(file);
    }
  };

  return (
    <div className="max-w-[1080px] mx-auto px-4 sm:px-6 lg:px-10 py-6 lg:py-9 space-y-7">
      <input
        ref={tempFileInputRef}
        hidden
        type="file"
        accept=".pdf,image/*"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) void handleOpenTempFile(file);
          e.target.value = '';
        }}
      />
      <input
        ref={laterFileInputRef}
        hidden
        type="file"
        accept=".pdf,image/*"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) void handleSaveLaterFile(file);
          e.target.value = '';
        }}
      />

      {/* Page Header */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-[26px] font-semibold tracking-tight leading-tight text-[var(--ps-ink)]">
            收件箱与临时阅览
          </h1>
          <p className="text-[13.5px] text-[var(--ps-ink-muted)] mt-1 tabular-nums">
            本机待处理 {entries.length} 份 · 占用 {formatByteSize(totalBytes)}
            {pendingUploadCount > 0 ? ` · 书架上传队列 ${pendingUploadCount} 项` : ''}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={busyId === 'stage-later'}
            onClick={() => laterFileInputRef.current?.click()}
            className="ps-btn-secondary h-9 px-3.5 text-[13px]"
          >
            <Clock className="w-4 h-4" />
            <span>存入收件箱稍后看</span>
          </button>
          <button
            type="button"
            onClick={() => tempFileInputRef.current?.click()}
            className="ps-btn-primary h-9 px-3.5 text-[13px]"
          >
            <FolderOpen className="w-4 h-4" />
            <span>打开本地文件临时查看</span>
          </button>
        </div>
      </div>

      {/* Privacy Boundary Callout */}
      <div className="ps-card-subtle flex items-start gap-3 px-4 py-3.5 border border-[var(--ps-border)]">
        <ShieldCheck className="w-4 h-4 text-[var(--ps-accent)] shrink-0 mt-0.5" />
        <p className="text-[13px] leading-[1.6] text-[var(--ps-ink-secondary)]">
          此处仅保存你选择「稍后处理」的本机私有副本，与书架「待整理」文件夹完全隔离；默认不上传云端、不进入全文或语义搜索。点击「转入书架」后将加入上传队列并自动从本机收件箱移除。
        </p>
      </div>

      {notice && (
        <div
          role="status"
          className={cn(
            'rounded-[12px] px-4 py-2.5 text-[13px]',
            notice.kind === 'ok'
              ? 'bg-[var(--ps-success-soft)] text-[var(--ps-success)]'
              : 'bg-[var(--ps-danger-soft)] text-[var(--ps-danger)]',
          )}
        >
          {notice.text}
        </div>
      )}

      {/* Quick Temporary Reading Drop Zone */}
      <section aria-label="临时阅览工作台入口">
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={handleDrop}
          className={cn(
            'ps-card p-6 sm:p-8 flex flex-col sm:flex-row sm:items-center justify-between gap-5 border-dashed transition-colors',
            dragging
              ? 'border-[var(--ps-accent)] bg-[var(--ps-accent-soft)]/50'
              : 'border-[var(--ps-border-strong)] bg-[var(--ps-surface)]/80',
          )}
        >
          <div className="flex items-start gap-4 min-w-0">
            <span className="grid place-items-center w-11 h-11 rounded-[12px] bg-[var(--ps-accent-soft)] text-[var(--ps-accent)] shrink-0">
              <Eye className="w-5 h-5" />
            </span>
            <div className="space-y-1 min-w-0">
              <h2 className="text-[16px] font-semibold text-[var(--ps-ink)]">
                零上传临时阅览
              </h2>
              <p className="text-[13px] text-[var(--ps-ink-secondary)] leading-[1.55]">
                将本地 PDF 或图片拖入此处，或点击右侧选择文件。仅在本次打开时查看，关闭后自动清除，不存入书架。
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => tempFileInputRef.current?.click()}
            className="ps-btn-secondary h-9 px-4 text-[13px] shrink-0"
          >
            <FolderOpen className="w-4 h-4" />
            <span>选择文件</span>
          </button>
        </div>
      </section>

      {/* Local Read-Later Queue */}
      <section aria-label="本机待处理副本" className="space-y-3">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <h2 className="text-[17px] font-semibold tracking-[-0.01em] text-[var(--ps-ink)]">
              本机待处理副本
            </h2>
            <span className="text-[12.5px] text-[var(--ps-ink-muted)] tabular-nums">
              {entries.length} 份
            </span>
          </div>
          <button
            type="button"
            onClick={() => void refresh()}
            className="ps-btn-ghost h-8 px-2.5 text-[12.5px]"
          >
            刷新列表
          </button>
        </div>

        {loading ? (
          <div className="ps-card p-10 text-center text-[13.5px] text-[var(--ps-ink-muted)]">
            正在读取本机收件箱…
          </div>
        ) : entries.length === 0 ? (
          <div className="ps-card p-12 text-center space-y-2">
            <span className="mx-auto grid place-items-center w-11 h-11 rounded-[12px] bg-[var(--ps-bg-subtle)] text-[var(--ps-ink-muted)]">
              <Inbox className="w-5 h-5" />
            </span>
            <p className="text-[14px] font-medium text-[var(--ps-ink-secondary)]">
              本机收件箱为空
            </p>
            <p className="text-[12.5px] text-[var(--ps-ink-muted)]">
              从微信 / QQ 分享或点击右上角「存入收件箱稍后看」的文件会显示在这里。
            </p>
          </div>
        ) : (
          <div className="ps-card divide-y divide-[var(--ps-border)] overflow-hidden">
            {entries.map((entry) => {
              const busy = busyId === entry.id;
              return (
                <article
                  key={`${entry.storage}:${entry.id}`}
                  className="flex flex-col gap-3 px-4 py-4 sm:flex-row sm:items-center sm:justify-between hover:bg-[var(--ps-bg-subtle)]/50 transition-colors"
                >
                  <div className="flex items-start gap-3 min-w-0">
                    <span className="grid place-items-center w-9 h-9 rounded-[10px] bg-[var(--ps-bg-subtle)] text-[var(--ps-accent)] shrink-0 mt-0.5">
                      <Clock className="w-4 h-4" />
                    </span>
                    <div className="min-w-0 space-y-0.5">
                      <p className="break-all font-display text-[15.5px] font-medium text-[var(--ps-ink)]">
                        {entry.fileName}
                      </p>
                      <p className="text-[12px] text-[var(--ps-ink-muted)] tabular-nums">
                        {formatByteSize(entry.byteSize)} · {entry.createdAt.slice(0, 16).replace('T', ' ')}
                      </p>
                    </div>
                  </div>

                  <div className="flex shrink-0 flex-wrap items-center gap-2 text-[12.5px]">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleOpenEntry(entry)}
                      className="ps-btn-primary h-8 px-3"
                    >
                      <Eye className="w-3.5 h-3.5" />
                      <span>临时查看</span>
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handlePromoteToShelf(entry)}
                      className="ps-btn-secondary h-8 px-3"
                    >
                      <Upload className="w-3.5 h-3.5" />
                      <span>转入书架</span>
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      aria-label={`删除 ${entry.fileName}`}
                      title="删除本机副本"
                      onClick={() => void handleDeleteEntry(entry)}
                      className="inline-flex items-center justify-center h-8 w-8 rounded-[8px] text-[var(--ps-danger)] hover:bg-[var(--ps-danger-soft)] transition-colors disabled:opacity-40"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
