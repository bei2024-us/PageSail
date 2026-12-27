import { AlertTriangle, FileText, X } from 'lucide-react';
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
    <div className="fixed inset-0 z-[210] grid place-items-center bg-black/45 p-4 backdrop-blur-[3px]">
      <section
        role="dialog"
        aria-modal="true"
        aria-label="重复文件提示"
        className="ps-card-elevated w-full max-w-md space-y-4 p-5"
        style={{
          backgroundColor: 'var(--ps-surface-raised)',
          color: 'var(--ps-ink)',
        }}
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <span
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg"
              style={{ backgroundColor: 'var(--ps-warn-soft)', color: 'var(--ps-warn)' }}
            >
              <AlertTriangle className="h-4 w-4" />
            </span>
            <div className="min-w-0">
              <h2 className="font-display text-base font-semibold">
                {hasExact ? '发现内容完全相同的资料' : '发现同名但内容不同的资料'}
              </h2>
              <p className="truncate text-xs" style={{ color: 'var(--ps-ink-muted)' }}>
                {fileName}
              </p>
            </div>
          </div>
          <button
            type="button"
            aria-label="关闭"
            onClick={onCancel}
            className="ps-btn-ghost h-8 w-8 p-0 shrink-0"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <p className="text-xs leading-5" style={{ color: 'var(--ps-ink-secondary)' }}>
          {hasExact
            ? '书架中已存在 SHA-256 内容完全一致的文件。您可以直接继续阅读已有资料，避免重复导入。'
            : '书架中存在同名文件，但内容指纹不同（可能是修订版）。系统不会静默覆盖原有资料或批注。'}
        </p>

        <div className="max-h-44 space-y-2 overflow-y-auto">
          {items.map((match) => (
            <div
              key={match.doc_id}
              className="flex items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs"
              style={{
                borderColor: 'var(--ps-border)',
                backgroundColor: 'var(--ps-bg-subtle)',
              }}
            >
              <div className="flex min-w-0 items-center gap-2">
                <FileText className="h-4 w-4 shrink-0" style={{ color: 'var(--ps-ink-muted)' }} />
                <div className="min-w-0">
                  <p className="truncate font-medium" style={{ color: 'var(--ps-ink)' }}>
                    {match.title}
                  </p>
                  {match.file_name && (
                    <p className="truncate text-[11px]" style={{ color: 'var(--ps-ink-muted)' }}>
                      {match.file_name}
                    </p>
                  )}
                </div>
              </div>
              <button
                type="button"
                onClick={() => onOpenExisting(match.doc_id)}
                className="ps-btn-secondary h-7 px-2.5 text-[11px] shrink-0"
              >
                打开已有
              </button>
            </div>
          ))}
        </div>

        <div className="flex items-center justify-end gap-2 pt-1">
          <button type="button" onClick={onCancel} className="ps-btn-secondary h-8 px-3.5 text-xs">
            取消
          </button>
          <button type="button" onClick={onSaveCopy} className="ps-btn-primary h-8 px-3.5 text-xs">
            {hasExact ? '仍另存一份' : '保留两份（另存新版本）'}
          </button>
        </div>
      </section>
    </div>
  );
}
