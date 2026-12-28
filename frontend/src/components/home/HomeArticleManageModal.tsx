import { AnimatePresence, motion } from 'motion/react';
import { AlertCircle, EyeOff, X } from 'lucide-react';
import type { CSSProperties } from 'react';
import { formatReadableDocumentTitle } from '../../lib/documentTitle';
import type { DocumentItem } from '../../types/document';
import { LazyMathText } from '../LazyMathText';

export function HomeArticleManageModal({
  managedDocument,
  manageAnchor,
  renameDraftTitle,
  setRenameDraftTitle,
  isRenamingTitle,
  renameTitleMessage,
  isDocumentActionLoading,
  documentActionMessage,
  onClose,
  onRename,
  onLocalRemove,
  onRemoteDelete,
}: {
  managedDocument: DocumentItem | null;
  manageAnchor: DOMRect | null;
  renameDraftTitle: string;
  setRenameDraftTitle: (value: string) => void;
  isRenamingTitle: boolean;
  renameTitleMessage: string | null;
  isDocumentActionLoading: boolean;
  documentActionMessage: string | null;
  onClose: () => void;
  onRename: () => void;
  onLocalRemove: (doc: DocumentItem) => void;
  onRemoteDelete: (doc: DocumentItem) => void;
}) {
  return (
    <AnimatePresence>
      {managedDocument && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          onClick={onClose}
          className="fixed inset-0 z-[110] grid place-items-center bg-black/40 p-4 backdrop-blur-[2px]"
        >
          <motion.div
            initial={{ opacity: 0, y: 12, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 12, scale: 0.98 }}
            transition={{ duration: 0.16, ease: 'easeOut' }}
            role="dialog"
            aria-modal="true"
            aria-label="资料管理"
            onClick={(e) => e.stopPropagation()}
            style={
              manageAnchor
                ? ({
                    '--anchor-x': `${manageAnchor.right}px`,
                    '--anchor-y': `${manageAnchor.bottom}px`,
                    backgroundColor: 'var(--ps-surface-raised)',
                    color: 'var(--ps-ink)',
                  } as CSSProperties)
                : { backgroundColor: 'var(--ps-surface-raised)', color: 'var(--ps-ink)' }
            }
            className="ps-card-elevated w-full max-w-md max-h-[90dvh] overflow-y-auto p-5 space-y-4"
          >
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p
                  className="text-[11px] font-medium uppercase tracking-[0.16em]"
                  style={{ color: 'var(--ps-ink-muted)' }}
                >
                  资料管理
                </p>
                <h3 className="font-display mt-1 line-clamp-2 text-base font-semibold leading-snug">
                  <LazyMathText
                    text={formatReadableDocumentTitle(managedDocument.title, managedDocument.source_url)}
                    inline
                    compact
                  />
                </h3>
              </div>
              <button
                type="button"
                onClick={onClose}
                className="ps-btn-ghost h-8 w-8 p-0 shrink-0"
                aria-label="关闭文章管理"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <p
              className="rounded-lg border px-3.5 py-2.5 text-xs leading-relaxed"
              style={{
                borderColor: 'var(--ps-border)',
                backgroundColor: 'var(--ps-bg-subtle)',
                color: 'var(--ps-ink-secondary)',
              }}
            >
              仅清理本机资源会移除本机正文、向量、问答历史和音频缓存；云端原文与播客仍保留，可在「资源管理 → 本机已移除文章」恢复。删除云端文章将同步永久删除云端数据。
            </p>

            <div className="space-y-2">
              <label className="block text-xs font-medium" style={{ color: 'var(--ps-ink-secondary)' }}>
                修改标题
              </label>
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  value={renameDraftTitle}
                  onChange={(event) => setRenameDraftTitle(event.target.value)}
                  maxLength={200}
                  placeholder="输入新标题"
                  className="min-w-0 flex-1 rounded-lg border px-3 py-2 text-base sm:text-sm outline-none"
                  style={{
                    backgroundColor: 'var(--ps-bg)',
                    borderColor: 'var(--ps-border-strong)',
                    color: 'var(--ps-ink)',
                  }}
                />
                <button
                  type="button"
                  onClick={onRename}
                  disabled={isRenamingTitle}
                  className="ps-btn-primary h-9 px-3.5 text-xs shrink-0"
                >
                  {isRenamingTitle ? '保存中…' : '保存'}
                </button>
              </div>
              {renameTitleMessage && (
                <p className="text-xs" style={{ color: 'var(--ps-ink-muted)' }}>
                  {renameTitleMessage}
                </p>
              )}
            </div>

            <div className="grid gap-2 pt-1 border-t" style={{ borderColor: 'var(--ps-border)' }}>
              <button
                type="button"
                onClick={() => onLocalRemove(managedDocument)}
                disabled={isDocumentActionLoading}
                className="ps-btn-secondary h-9 px-4 text-sm justify-center"
              >
                <EyeOff className="h-4 w-4" />
                {isDocumentActionLoading ? '处理中…' : '仅清理本机资源'}
              </button>
              <button
                type="button"
                onClick={() => onRemoteDelete(managedDocument)}
                disabled={isDocumentActionLoading}
                className="ps-btn-secondary h-9 px-4 text-sm justify-center"
                style={{
                  color: 'var(--ps-danger)',
                  borderColor: 'color-mix(in srgb, var(--ps-danger) 35%, transparent)',
                }}
              >
                <AlertCircle className="h-4 w-4" />
                删除云端文章
              </button>
              {documentActionMessage && (
                <p role="alert" className="text-xs" style={{ color: 'var(--ps-danger)' }}>
                  {documentActionMessage}
                </p>
              )}
              <button
                type="button"
                onClick={onClose}
                className="ps-btn-ghost h-8 px-4 text-xs"
              >
                取消
              </button>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
