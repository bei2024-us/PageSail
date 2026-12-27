import { AlertCircle, X } from 'lucide-react';
import { usePrototypeStore } from '../../store/usePrototypeStore';
import { BrandMark } from '../common/BrandMark';

export function DuplicateDocumentDialog() {
  const { overlays, setOverlay, openDocument, notify } = usePrototypeStore();
  if (!overlays.duplicateDialogOpen) return null;

  return (
    <div
      className="fixed inset-0 z-[70] grid place-items-center bg-black/45 p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) setOverlay('duplicateDialogOpen', false);
      }}
    >
      <div
        role="dialog"
        aria-label="重复文档检测"
        className="w-full max-w-[440px] rounded-[16px] bg-[var(--ps-surface-raised)] border border-[var(--ps-border-strong)] shadow-[var(--ps-shadow-lg)] p-6 space-y-4"
      >
        <div className="flex items-start gap-3">
          <AlertCircle className="w-5 h-5 text-[var(--ps-warn)] shrink-0 mt-0.5" />
          <div className="space-y-1.5">
            <h2 className="font-display text-[18px] font-semibold">检测到完全相同的文件</h2>
            <p className="text-[13px] text-[var(--ps-ink-secondary)] leading-[1.6]">
              SHA-256 指纹与书架中的《Attention Is All You Need》完全一致，继续上传将产生重复向量片段。
            </p>
          </div>
        </div>
        <div className="flex flex-wrap justify-end gap-2 pt-2">
          <button
            type="button"
            onClick={() => {
              setOverlay('duplicateDialogOpen', false);
              notify('已取消重复上传');
            }}
            className="h-9 px-3.5 rounded-[9px] text-[13px] text-[var(--ps-ink-secondary)] hover:bg-[var(--ps-bg-subtle)]"
          >
            取消
          </button>
          <button
            type="button"
            onClick={() => {
              setOverlay('duplicateDialogOpen', false);
              setOverlay('captureOpen', false);
              openDocument('doc-arxiv');
            }}
            className="h-9 px-4 rounded-[9px] bg-[var(--ps-accent)] text-[var(--ps-accent-ink)] text-[13px] font-medium"
          >
            打开已有文档
          </button>
        </div>
      </div>
    </div>
  );
}

export function AboutDialog() {
  const { overlays, setOverlay } = usePrototypeStore();
  if (!overlays.aboutOpen) return null;

  return (
    <div
      className="fixed inset-0 z-[70] grid place-items-center bg-black/45 p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) setOverlay('aboutOpen', false);
      }}
    >
      <div
        role="dialog"
        aria-label="关于页航"
        className="w-full max-w-[440px] rounded-[16px] bg-[var(--ps-surface-raised)] border border-[var(--ps-border-strong)] shadow-[var(--ps-shadow-lg)] p-6 space-y-4"
      >
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <BrandMark size={26} />
            <div>
              <h2 className="font-display text-[19px] font-semibold">页航 · PageSail</h2>
              <p className="text-[12px] text-[var(--ps-ink-muted)]">UI 重构交互原型 · V1.2</p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setOverlay('aboutOpen', false)}
            aria-label="关闭关于"
            className="grid place-items-center w-8 h-8 rounded-lg text-[var(--ps-ink-muted)] hover:bg-[var(--ps-bg-subtle)]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
        <p className="text-[13.5px] text-[var(--ps-ink-secondary)] leading-[1.65]">
          面向精读、溯源与个人知识航行的端云协同阅读器。本机采用 MiniLM 向量模型与词面混合检索，云端支持按需语义检索、渐进翻译与多协议 BYOK 问答。
        </p>
        <p className="text-[12px] text-[var(--ps-ink-muted)]">
          当前运行环境为独立 UI 原型（React 19 + Vite + Tailwind v4），全部数据为本地学术示例 Mock。
        </p>
      </div>
    </div>
  );
}
