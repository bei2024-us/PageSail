import { useState } from 'react';
import { ArrowRight, BookOpen, Languages, Network } from 'lucide-react';
import { samples } from '../lib/experience.mjs';
import type { DocumentItem } from '../types/document';
import { createDocument } from '../api/documents';
import { useAppStore } from '../store/useAppStore';

export function ExperienceShelf({
  docs,
  open,
  onShare,
}: {
  onShare?: () => void;
  docs: DocumentItem[];
  open: (id: string) => void;
}) {
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const lab = import.meta.env.VITE_READER_LAB === 'true';
  const find = (title: string) => docs.find((doc) => doc.title === title);
  const ready = samples.every((item) => find(item.title));

  async function install() {
    if (busy) return;
    setBusy(true);
    const store = useAppStore.getState();
    try {
      for (const [i, item] of samples.entries()) {
        setMessage('正在准备资料 ' + (i + 1) + ' / ' + samples.length);
        const existing = store.documents.find((doc) => doc.title === item.title);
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
    <section
      className="ps-card p-5 sm:p-6"
      style={{
        backgroundColor: 'var(--ps-surface-raised)',
        borderColor: 'var(--ps-border-strong)',
      }}
    >
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="min-w-0">
          <div
            className="flex items-center gap-2 text-[11px] font-medium uppercase tracking-[0.14em]"
            style={{ color: 'var(--ps-accent)' }}
          >
            <Network size={14} />
            {lab ? `本地体验书架 · ${docs.length} 篇资料` : '云端体验书架'}
          </div>
          <h2
            className="font-display mt-1.5 text-lg sm:text-xl font-semibold tracking-tight"
            style={{ color: 'var(--ps-ink)' }}
          >
            再遇见收藏过的片段
          </h2>
          <p className="mt-1 text-xs sm:text-sm" style={{ color: 'var(--ps-ink-secondary)' }}>
            {ready
              ? '从一次价格异常或一道翻译题开始，体验跨文档自动联想。'
              : '一键添加六篇自编资料。会写入当前云端设备并触发索引。'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {ready && !busy ? (
            <>
              <button
                type="button"
                className="ps-btn-primary h-8 px-3 text-xs"
                onClick={() => open(find(samples[0].title)!.id)}
              >
                <BookOpen size={14} />
                <span>追查旧价格</span>
                <ArrowRight size={13} />
              </button>
              <button
                type="button"
                className="ps-btn-secondary h-8 px-3 text-xs"
                onClick={() => open(find(samples[3].title)!.id)}
              >
                <Languages size={14} />
                <span>找回一句英语</span>
              </button>
              {lab && (
                <button
                  type="button"
                  className="ps-btn-ghost h-8 px-2.5 text-xs"
                  onClick={() => {
                    onShare?.();
                    window.dispatchEvent(new Event('pagesail:share-example'));
                  }}
                >
                  模拟收到分享
                </button>
              )}
            </>
          ) : (
            !lab && (
              <button
                type="button"
                disabled={busy}
                className="ps-btn-primary h-8 px-3.5 text-xs"
                onClick={install}
              >
                {busy ? message : '添加体验资料'}
              </button>
            )
          )}
        </div>
      </div>
      {!busy && message && (
        <p role="status" className="mt-2 text-xs" style={{ color: 'var(--ps-ink-muted)' }}>
          {message}
        </p>
      )}
    </section>
  );
}
