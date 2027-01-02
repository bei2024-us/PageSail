import { Check, Ellipsis, FileText, FolderInput, Link2, Mic } from 'lucide-react';
import type { DocumentItem } from '../../types/document';
import { formatReadableDocumentTitle } from '../../lib/documentTitle';
import { getDocumentReadBlockReason, getParseStatusLabel } from '../../lib/documentReadiness';
import { isDegradedDocument } from '../../lib/degradedDocument';
import { resolveDocumentCategory } from '../../lib/document-category';
import type { ReadingProgressEntry } from '../../offline/readingProgress';
import { LazyMathText } from '../LazyMathText';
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
  const parseLabel = isDegraded ? '正文待补充' : getParseStatusLabel(doc.parse_status);
  const rawLen = doc.raw_content_length ?? doc.raw_content.length;
  const estMinutes = Math.max(1, Math.ceil(rawLen / 400));
  const dateLabel = doc.created_at
    ? new Date(doc.created_at).toLocaleDateString('zh-CN', { month: 'short', day: 'numeric' })
    : '';
  const percent =
    progress && progress.totalParagraphs > 0
      ? Math.max(4, Math.min(100, Math.round(((progress.paragraphIndex + 1) / progress.totalParagraphs) * 100)))
      : null;

  const isWebLink = Boolean(doc.source_url && /^https?:\/\//i.test(doc.source_url));
  const Icon =
    doc.document_type === 'voice_note' ? Mic : isWebLink ? Link2 : FileText;

  return (
    <div
      className={cn(
        'group flex items-center gap-3 px-4 py-3.5 transition-colors hover:bg-[var(--ps-bg-subtle)]/60',
        selected && 'bg-[var(--ps-accent-soft)]/60',
      )}
    >
      <button
        type="button"
        aria-pressed={selecting ? selected : undefined}
        onClick={() => (selecting ? onSelectToggle(doc.id) : onOpen(doc.id))}
        className="flex flex-1 min-w-0 items-center gap-3.5 text-left motion-safe:transition-transform motion-safe:duration-150 motion-safe:active:scale-[0.99]"
      >
        <span
          className={cn(
            'grid place-items-center w-8 h-8 rounded-lg shrink-0 transition-colors',
            selecting
              ? selected
                ? 'bg-[var(--ps-accent)] text-[var(--ps-accent-ink)]'
                : 'border border-[var(--ps-border-strong)] bg-[var(--ps-surface)]'
              : 'bg-[var(--ps-bg-subtle)] text-[var(--ps-accent)]',
          )}
        >
          {selecting ? selected ? <Check className="w-4 h-4" /> : null : <Icon className="w-4 h-4" />}
        </span>

        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-center gap-2">
            <span className="font-display text-[15.5px] font-medium leading-snug line-clamp-1 break-words [overflow-wrap:anywhere] text-[var(--ps-ink)]">
              <LazyMathText text={title} inline compact />
            </span>
            {parseLabel && (
              <span
                className={cn(
                  'ps-tag',
                  isDegraded || readBlockReason
                    ? 'bg-[var(--ps-warn-soft)] text-[var(--ps-warn)]'
                    : 'bg-[var(--ps-bg-subtle)] text-[var(--ps-ink-secondary)]',
                )}
              >
                {parseLabel}
              </span>
            )}
          </span>
          <span className="mt-0.5 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[12px] text-[var(--ps-ink-muted)] tabular-nums">
            <span>{folderName}</span>
            <span>·</span>
            <span>{category}</span>
            <span>·</span>
            <span>约 {estMinutes} 分钟</span>
            {dateLabel && (
              <>
                <span>·</span>
                <span>{dateLabel}</span>
              </>
            )}
          </span>
        </span>

        {percent !== null && (
          <span className="hidden sm:inline-flex items-center gap-2 shrink-0 text-[12px] text-[var(--ps-ink-muted)] tabular-nums pr-1">
            <span className="w-12 h-1 rounded-full bg-[var(--ps-border-strong)] overflow-hidden">
              <span
                className="block h-full rounded-full bg-[var(--ps-accent)]"
                style={{ width: `${percent}%` }}
              />
            </span>
            <span>{percent}%</span>
          </span>
        )}
      </button>

      {!selecting && (
        <div className="flex items-center gap-0.5 shrink-0 opacity-85 sm:opacity-0 sm:group-hover:opacity-100 focus-within:opacity-100 transition-opacity">
          <button
            type="button"
            aria-label={`移动 ${title}`}
            title="移动到文件夹"
            onClick={() => onMove(doc.id)}
            className="ps-btn-ghost h-11 w-11 sm:h-8 sm:w-8 p-0"
          >
            <FolderInput className="w-4 h-4" />
          </button>
          <button
            type="button"
            aria-label={`管理 ${title}`}
            title="管理资料"
            onClick={(e) => onManage(doc, e.currentTarget.getBoundingClientRect())}
            className="ps-btn-ghost h-11 w-11 sm:h-8 sm:w-8 p-0"
          >
            <Ellipsis className="w-4 h-4" />
          </button>
        </div>
      )}
    </div>
  );
}
