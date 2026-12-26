import { useEffect, useRef } from 'react';
import { X } from 'lucide-react';
import { cn } from '../lib/utils';

export function AboutDialog({ open, isDarkMode, onClose }: { open: boolean; isDarkMode: boolean; onClose: () => void }) {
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
      className={cn(
        "fixed inset-x-4 bottom-5 z-[96] mx-auto max-w-[520px] rounded-[30px] border p-0 shadow-[0_24px_80px_rgba(0,0,0,0.28)] font-sans",
        isDarkMode ? "border-white/10 bg-[#1C1C1E] text-gray-100" : "border-white/70 bg-white text-gray-900"
      )}
    >
      <div className="p-5">
        <div className="flex items-start justify-between gap-4">
          <div>
            <div className={cn("text-[11px] uppercase tracking-[0.28em]", isDarkMode ? "text-gray-500" : "text-gray-400")}>
              About PageSail
            </div>
            <h2 className="mt-2 text-xl font-semibold">关于页航</h2>
            <p className={cn("mt-2 text-sm leading-6", isDarkMode ? "text-gray-400" : "text-gray-600")}>
              页航 PageSail 是面向长文阅读、知识沉淀和音频伴读的个人阅读空间。
            </p>
          </div>
          <button
            type="button"
            onClick={() => onClose()}
            className={cn("rounded-full p-2 transition-colors", isDarkMode ? "hover:bg-white/10" : "hover:bg-black/5")}
            aria-label="关闭关于页航"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="mt-5 grid gap-3">
          <div className={cn("rounded-2xl border px-4 py-3", isDarkMode ? "border-white/8 bg-white/[0.03]" : "border-black/5 bg-[#FAFAFC]")}>
            <h3 className="text-sm font-semibold">核心能力</h3>
            <p className={cn("mt-1 text-sm leading-6", isDarkMode ? "text-gray-400" : "text-gray-600")}>
              多源导入、Reader 阅读联想、AI 问答、单篇播客、思想织锦、知识图谱，以及本地缓存和向量治理。
            </p>
          </div>
          <div className={cn("rounded-2xl border px-4 py-3", isDarkMode ? "border-white/8 bg-white/[0.03]" : "border-black/5 bg-[#FAFAFC]")}>
            <h3 className="text-sm font-semibold">使用流程</h3>
            <p className={cn("mt-1 text-sm leading-6", isDarkMode ? "text-gray-400" : "text-gray-600")}>
              导入内容 → 阅读与联想 → 提问或生成播客 → 复盘归档 → 资源治理。
            </p>
          </div>
          <div className={cn("rounded-2xl border px-4 py-3", isDarkMode ? "border-white/8 bg-white/[0.03]" : "border-black/5 bg-[#FAFAFC]")}>
            <h3 className="text-sm font-semibold">隐私说明</h3>
            <p className={cn("mt-1 text-sm leading-6", isDarkMode ? "text-gray-400" : "text-gray-600")}>
              本机缓存和本地向量用于离线阅读与加速；云端文章可在资源管理中按需清理。
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={() => onClose()}
          className="mt-5 w-full rounded-2xl bg-[#6B46C1] px-4 py-3 text-sm font-semibold text-white transition-colors hover:bg-[#5B3AAE]"
        >
          我知道了
        </button>
      </div>
    </dialog>
  );
}
