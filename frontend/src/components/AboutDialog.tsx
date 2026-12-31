import { useEffect, useRef } from 'react';
import { X } from 'lucide-react';

export function AboutDialog({
  open,
  onClose,
  onReplaySplash,
}: {
  open: boolean;
  isDarkMode: boolean;
  onClose: () => void;
  onReplaySplash?: () => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog || dialog.open === open) return;
    if (typeof dialog.showModal !== 'function') {
      dialog.toggleAttribute('open', open);
    } else if (open) {
      dialog.showModal();
    } else {
      dialog.close();
    }
  }, [open]);

  return (
    <dialog
      ref={dialogRef}
      aria-label="关于页航"
      aria-modal="true"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
      className="ps-card-elevated fixed inset-0 m-auto max-h-[90vh] w-[min(520px,92vw)] overflow-y-auto p-0 font-sans text-[color:var(--ps-ink)] backdrop:bg-black/30"
    >
      <div className="p-5">
        <div className="flex items-start justify-between gap-4">
          <div>
            <div className="text-[11px] font-medium uppercase tracking-[0.16em] text-[color:var(--ps-ink-muted)]">
              About PageSail
            </div>
            <h2 className="mt-2 font-display text-2xl font-semibold">关于页航</h2>
            <p className="mt-2 text-sm leading-6 text-[color:var(--ps-ink-secondary)]">
              页航 PageSail 是面向长文阅读、知识沉淀和音频伴读的个人阅读空间。
            </p>
          </div>
          <button
            type="button"
            onClick={() => onClose()}
            className="ps-btn-ghost size-10 shrink-0"
            aria-label="关闭关于页航"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="mt-5 grid gap-3">
          <div className="ps-card-subtle px-4 py-3">
            <h3 className="text-sm font-semibold">核心能力</h3>
            <p className="mt-1 text-sm leading-6 text-[color:var(--ps-ink-secondary)]">
              多源导入、Reader 阅读联想、AI 问答、单篇播客、思想织锦、知识图谱，以及本地缓存和向量治理。
            </p>
          </div>
          <div className="ps-card-subtle px-4 py-3">
            <h3 className="text-sm font-semibold">使用流程</h3>
            <p className="mt-1 text-sm leading-6 text-[color:var(--ps-ink-secondary)]">
              导入内容 → 阅读与联想 → 提问或生成播客 → 复盘归档 → 资源治理。
            </p>
          </div>
          <div className="ps-card-subtle px-4 py-3">
            <h3 className="text-sm font-semibold">隐私说明</h3>
            <p className="mt-1 text-sm leading-6 text-[color:var(--ps-ink-secondary)]">
              本机缓存和本地向量用于离线阅读与加速；云端文章可在资源管理中按需清理。
            </p>
          </div>
        </div>

        <div className="mt-5 flex flex-col gap-2 sm:flex-row">
          {onReplaySplash && (
            <button
              type="button"
              onClick={() => {
                onClose();
                onReplaySplash();
              }}
              className="ps-btn-secondary min-h-[44px] flex-1 px-4 py-2.5 text-sm"
            >
              重播开屏动画
            </button>
          )}
          <button
            type="button"
            onClick={() => onClose()}
            className="ps-btn-primary min-h-[44px] flex-1 px-4 py-2.5 text-sm"
          >
            我知道了
          </button>
        </div>
      </div>
    </dialog>
  );
}
