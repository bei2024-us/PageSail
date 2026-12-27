import { BookmarkPlus, Clock, Eye, FolderPlus, ShieldCheck, X } from 'lucide-react';
import { usePrototypeStore } from '../../store/usePrototypeStore';

export function ExternalShareSheet() {
  const { overlays, setOverlay, navigate, openTempFile, readLaterFiles, notify } = usePrototypeStore();

  if (!overlays.externalShareOpen) return null;

  return (
    <div
      className="fixed inset-0 z-[60] flex items-end sm:items-center justify-center bg-black/45 p-0 sm:p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) setOverlay('externalShareOpen', false);
      }}
    >
      <div
        role="dialog"
        aria-label="外部文件三选接收面板"
        className="w-full sm:max-w-[460px] rounded-t-[20px] sm:rounded-[18px] bg-[var(--ps-surface-raised)] border border-[var(--ps-border-strong)] shadow-[var(--ps-shadow-lg)] p-5 space-y-4"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="space-y-1">
            <h2 className="font-display text-[19px] font-semibold">收到外部分享 PDF</h2>
            <p className="text-[12.5px] text-[var(--ps-ink-muted)]">
              来自微信 · 组会论文精读_RAG重排消融实验.pdf（3.4 MB）
            </p>
          </div>
          <button
            type="button"
            onClick={() => setOverlay('externalShareOpen', false)}
            aria-label="关闭"
            className="grid place-items-center w-8 h-8 rounded-lg text-[var(--ps-ink-muted)] hover:bg-[var(--ps-bg-subtle)]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="space-y-2.5 text-[13.5px]">
          <button
            type="button"
            onClick={() => {
              setOverlay('externalShareOpen', false);
              if (readLaterFiles[0]) openTempFile(readLaterFiles[0].id);
              notify('已进入临时阅览（零外发 · 关闭清理临时副本）');
            }}
            className="w-full flex items-start gap-3 p-3.5 rounded-[12px] border border-[var(--ps-accent)] bg-[var(--ps-accent-soft)] text-left"
          >
            <Eye className="w-5 h-5 text-[var(--ps-accent)] shrink-0 mt-0.5" />
            <div>
              <p className="font-semibold text-[var(--ps-accent)]">仅本次查看（默认推荐）</p>
              <p className="text-[12px] text-[var(--ps-ink-secondary)] mt-0.5">
                本机 cacheDir 临时读取，零外发、不入书架、关闭即清理。
              </p>
            </div>
          </button>

          <button
            type="button"
            onClick={() => {
              setOverlay('externalShareOpen', false);
              navigate('temp');
              notify('已拷贝至本机收件箱，原应用授权过期后仍可打开');
            }}
            className="w-full flex items-start gap-3 p-3.5 rounded-[12px] border border-[var(--ps-border)] bg-[var(--ps-surface)] hover:border-[var(--ps-border-strong)] text-left"
          >
            <Clock className="w-5 h-5 text-[var(--ps-warm)] shrink-0 mt-0.5" />
            <div>
              <p className="font-semibold">稍后处理（存入本机收件箱）</p>
              <p className="text-[12px] text-[var(--ps-ink-secondary)] mt-0.5">
                独立私密存储，不污染正式书架与全文向量索引。
              </p>
            </div>
          </button>

          <button
            type="button"
            onClick={() => {
              setOverlay('externalShareOpen', false);
              setOverlay('captureTab', 'file');
              setOverlay('captureOpen', true);
            }}
            className="w-full flex items-start gap-3 p-3.5 rounded-[12px] border border-[var(--ps-border)] bg-[var(--ps-surface)] hover:border-[var(--ps-border-strong)] text-left"
          >
            <FolderPlus className="w-5 h-5 text-[var(--ps-ink-secondary)] shrink-0 mt-0.5" />
            <div>
              <p className="font-semibold">加入正式书架并云端解析</p>
              <p className="text-[12px] text-[var(--ps-ink-secondary)] mt-0.5">
                将上传原件至解析服务，完成后自动建立向量检索。
              </p>
            </div>
          </button>
        </div>

        <p className="flex items-center gap-1.5 text-[11.5px] text-[var(--ps-ink-muted)] pt-1">
          <ShieldCheck className="w-3.5 h-3.5 text-[var(--ps-success)]" />
          不会擅自上传文件内容，可在工作台中随时「只存这一句」。
        </p>
      </div>
    </div>
  );
}

export function QuickLookupSheet() {
  const { overlays, setOverlay, documents, addAnnotation, openDocument } = usePrototypeStore();
  const text = overlays.quickLookupText;
  if (!text) return null;

  const matched = documents.slice(0, 2);

  return (
    <div
      className="fixed inset-0 z-[60] flex items-end sm:items-center justify-center bg-black/40 p-0 sm:p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) setOverlay('quickLookupText', null);
      }}
    >
      <div
        role="dialog"
        aria-label="外部划词快查抽屉"
        className="w-full sm:max-w-[500px] rounded-t-[20px] sm:rounded-[18px] bg-[var(--ps-surface-raised)] border border-[var(--ps-border-strong)] shadow-[var(--ps-shadow-lg)] p-5 space-y-4"
      >
        <div className="flex items-start justify-between gap-2">
          <h2 className="font-display text-[18px] font-semibold">本机划词快查</h2>
          <button
            type="button"
            onClick={() => setOverlay('quickLookupText', null)}
            aria-label="关闭快查"
            className="grid place-items-center w-8 h-8 rounded-lg text-[var(--ps-ink-muted)] hover:bg-[var(--ps-bg-subtle)]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <p className="p-3 rounded-[10px] bg-[var(--ps-bg-subtle)] text-[13px] text-[var(--ps-ink-secondary)] leading-[1.55]">
          “{text}”
        </p>

        <div className="space-y-2">
          <p className="text-[12px] font-medium text-[var(--ps-success)] inline-flex items-center gap-1">
            <ShieldCheck className="w-3.5 h-3.5" /> 仅查询本机已存资料（零外发）
          </p>
          {matched.map((doc) => (
            <button
              key={doc.id}
              type="button"
              onClick={() => {
                setOverlay('quickLookupText', null);
                openDocument(doc.id);
              }}
              className="w-full p-3 rounded-[10px] border border-[var(--ps-border)] bg-[var(--ps-surface)] hover:border-[var(--ps-accent)] text-left"
            >
              <p className="text-[13.5px] font-medium">{doc.title}</p>
              <p className="text-[12px] text-[var(--ps-ink-muted)] truncate mt-0.5">{doc.subtitle}</p>
            </button>
          ))}
        </div>

        <div className="flex justify-end gap-2 pt-2 border-t border-[var(--ps-border)]">
          <button
            type="button"
            onClick={() => {
              addAnnotation({
                quote: text,
                note: '由划词快查保存的独立摘录',
                sourceUnarchived: true,
                sourceProvenance: '外部划词快查（原件未保存）',
              });
              setOverlay('quickLookupText', null);
            }}
            className="inline-flex items-center gap-1.5 h-9 px-4 rounded-[9px] bg-[var(--ps-accent)] text-[var(--ps-accent-ink)] text-[13px] font-medium"
          >
            <BookmarkPlus className="w-4 h-4" />
            只存这一句
          </button>
        </div>
      </div>
    </div>
  );
}
