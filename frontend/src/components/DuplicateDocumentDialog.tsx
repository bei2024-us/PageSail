import { AlertTriangle, FileText, X } from 'lucide-react';
import { cn } from '../lib/utils';
import type { DocumentDuplicateCheckResponse, DocumentDuplicateMatch } from '../api/documentSource';

type Props = {
  fileName: string;
  duplicates: DocumentDuplicateCheckResponse;
  isDarkMode: boolean;
  onOpenExisting: (docId: string) => void;
  onSaveCopy: () => void;
  onCancel: () => void;
};

export function DuplicateDocumentDialog({
  fileName,
  duplicates,
  isDarkMode,
  onOpenExisting,
  onSaveCopy,
  onCancel,
}: Props) {
  const hasExact = duplicates.exact_matches.length > 0;
  const items: DocumentDuplicateMatch[] = hasExact
    ? duplicates.exact_matches
    : duplicates.name_matches;

  if (items.length === 0) return null;

  return (
    <div className="fixed inset-0 z-[210] grid place-items-center bg-slate-950/45 p-4 backdrop-blur-sm">
      <section
        role="dialog"
        aria-modal="true"
        aria-label="重复文件提示"
        className={cn(
          'w-full max-w-md space-y-4 rounded-3xl border p-5 shadow-2xl',
          isDarkMode ? 'border-white/10 bg-[#222227] text-gray-100' : 'border-black/10 bg-white text-slate-800',
        )}
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <span className="rounded-xl bg-amber-500/15 p-2 text-amber-500">
              <AlertTriangle className="h-5 w-5" />
            </span>
            <div>
              <h2 className="text-base font-semibold">
                {hasExact ? '发现内容完全相同的资料' : '发现同名但内容不同的资料'}
              </h2>
              <p className="text-xs opacity-70">{fileName}</p>
            </div>
          </div>
          <button type="button" aria-label="关闭" onClick={onCancel} className="rounded-full p-1 opacity-70 hover:opacity-100">
            <X className="h-4 w-4" />
          </button>
        </div>

        <p className="text-xs leading-5 opacity-80">
          {hasExact
            ? '书架中已存在 SHA-256 内容完全一致的文件。您可以直接继续阅读已有资料，避免重复导入。'
            : '书架中存在同名文件，但内容指纹不同（可能是修订版）。系统不会静默覆盖原有资料或批注。'}
        </p>

        <div className="max-h-40 space-y-2 overflow-y-auto">
          {items.map((match) => (
            <div
              key={match.doc_id}
              className={cn(
                'flex items-center justify-between gap-2 rounded-xl border px-3 py-2 text-xs',
                isDarkMode ? 'border-white/10 bg-white/[0.04]' : 'border-black/8 bg-slate-50',
              )}
            >
              <div className="flex min-w-0 items-center gap-2">
                <FileText className="h-4 w-4 shrink-0 opacity-60" />
                <div className="min-w-0">
                  <p className="truncate font-medium">{match.title}</p>
                  {match.file_name && <p className="truncate text-[11px] opacity-65">{match.file_name}</p>}
                </div>
              </div>
              <button
                type="button"
                onClick={() => onOpenExisting(match.doc_id)}
                className="shrink-0 rounded-lg bg-[#6B46C1] px-2.5 py-1 text-[11px] font-medium text-white"
              >
                打开已有
              </button>
            </div>
          ))}
        </div>

        <div className="flex items-center justify-end gap-2 pt-1">
          <button
            type="button"
            onClick={onCancel}
            className={cn(
              'rounded-full border px-4 py-1.5 text-xs font-medium',
              isDarkMode ? 'border-white/15 text-gray-300' : 'border-black/15 text-gray-600',
            )}
          >
            取消
          </button>
          <button
            type="button"
            onClick={onSaveCopy}
            className="rounded-full bg-[#6B46C1] px-4 py-1.5 text-xs font-medium text-white"
          >
            {hasExact ? '仍另存一份' : '保留两份（另存新版本）'}
          </button>
        </div>
      </section>
    </div>
  );
}
