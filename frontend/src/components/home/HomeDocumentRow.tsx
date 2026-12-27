import { Check, Ellipsis, FileText, FolderInput, Link2, Mic } from 'lucide-react';
import type { DocumentItem } from '../../types/document';
import { formatReadableDocumentTitle } from '../../lib/documentTitle';
import { getDocumentReadBlockReason, getParseStatusLabel } from '../../lib/documentReadiness';
import { isDegradedDocument } from '../../lib/degradedDocument';
import { resolveDocumentCategory } from '../../lib/document-category';
import { formatReadSeconds, type ReadingProgressEntry } from '../../offline/readingProgress';
import { MathRichText } from '../MathRichText';
import { cn } from '../../lib/utils';

interface HomeDocumentRowProps {
  doc: DocumentItem;
  folderName: string;
  progress?: ReadingProgressEntry | null;
  selecting: boolean;
  selected: boolean;
  onSelectToggle: (id: string) => void;
  onOpen: (id: string) => void;
  onMove: (id: string) => void;
  onManage: (doc: DocumentItem, anchor: DOMRect) => void;
}

export function HomeDocumentRow({
  doc,
  folderName,
  progress,
  selecting,
  selected,
  onSelectToggle,
  onOpen,
  onMove,
  onManage,
}: HomeDocumentRowProps) {
  const title = formatReadableDocumentTitle(doc.title, doc.source_url);
  const category = resolveDocumentCategory(doc);
  const isDegraded = isDegradedDocument(doc);
  const readBlockReason = getDocumentReadBlockReason(doc);
  const parseLabel = isDegraded ? '降级保存' : getParseStatusLabel(doc.parse_status);
  const rawLen = doc.raw_content_length ?? doc.raw_content.length;
  const estMinutes = Math.max(1, Math.ceil(rawLen / 400));
  const dateLabel = doc.created_at
    ? new Date(doc.created_at).toLocaleDateString('zh-CN', { month: 'short', day: 'numeric' })
    : '';

  const Icon =
    doc.document_type === 'voice_note' ? Mic : doc.source_url ? Link2 : FileText;

  return (
    <div
      className={cn(
        'group flex items-center gap-3 px-4 py-3.5 transition-colors border-b last:border-b-0',
      )}
      style={{
        borderColor: 'var(--ps-border)',
        backgroundColor: selected ? 'var(--ps-accent-soft)' : 'transparent',
      }}
    >
      <button
        type="button"
        aria-pressed={selecting ? selected : undefined}
        onClick={() => (selecting ? onSelectToggle(doc.id) : onOpen(doc.id))}
        className="flex flex-1 min-w-0 items-start gap-3 text-left"
      >
        <span
          className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border transition-colors"
          style={{
            borderColor: selected ? 'var(--ps-accent)' : 'var(--ps-border)',
            backgroundColor: selected ? 'var(--ps-accent)' : 'var(--ps-bg-subtle)',
            color: selected ? 'var(--ps-accent-ink)' : 'var(--ps-ink-secondary)',
          }}
        >
          {selecting ? selected ? <Check size={15} /> : null : <Icon size={16} />}
        </span>

        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-center gap-2">
            <span
              className="font-display text-[15px] font-medium leading-snug line-clamp-1"
              style={{ color: 'var(--ps-ink)' }}
            >
              <MathRichText text={title} inline compact />
            </span>
            {parseLabel && (
              <span
                className="ps-tag"
                style={{
                  backgroundColor: isDegraded || readBlockReason
                    ? 'var(--ps-warn-soft)'
                    : 'var(--ps-surface-tint)',
                  color: isDegraded || readBlockReason
                    ? 'var(--ps-warn)'
                    : 'var(--ps-ink-secondary)',
                }}
              >
                {parseLabel}
              </span>
            )}
          </span>

          <span
            className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-xs tabular-nums"
            style={{ color: 'var(--ps-ink-muted)' }}
          >
            <span>{folderName}</span>
            <span>{category}</span>
            <span>约 {estMinutes} 分钟</span>
            {progress && progress.readSeconds > 0 && (
              <span style={{ color: 'var(--ps-accent)' }}>
                已读 {formatReadSeconds(progress.readSeconds)}
              </span>
            )}
            {dateLabel && <span>{dateLabel}</span>}
          </span>
        </span>
      </button>

      {!selecting && (
        <div className="flex items-center gap-1 shrink-0 opacity-85 sm:opacity-60 sm:group-hover:opacity-100 transition-opacity">
          <button
            type="button"
            aria-label={`移动 ${title}`}
            title="移动到文件夹"
            onClick={() => onMove(doc.id)}
            className="ps-btn-ghost h-8 w-8 p-0"
          >
            <FolderInput size={15} />
          </button>
          <button
            type="button"
            aria-label={`管理 ${title}`}
            title="管理资料"
            onClick={(e) => onManage(doc, e.currentTarget.getBoundingClientRect())}
            className="ps-btn-ghost h-8 w-8 p-0"
          >
            <Ellipsis size={16} />
          </button>
        </div>
      )}
    </div>
  );
}
