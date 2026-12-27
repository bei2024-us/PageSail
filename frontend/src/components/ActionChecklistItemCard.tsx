import { MathRichText } from './MathRichText';

export type ActionChecklistStatusMeta = {
  label: string;
  className: string;
};

export type ActionChecklistItemCardProps = {
  task: string;
  due_date?: string | null;
  due_date_status?: string | null;
  due_date_note?: string | null;
  format_requirement?: string | null;
  submission_method?: string | null;
  quote?: string | null;
  source_page?: number | null;
  statusMeta: ActionChecklistStatusMeta;
  checked?: boolean;
  onToggle?: () => void;
  onJumpToPage?: (page: number) => void;
  onSaveExcerpt?: () => void;
};

export function ActionChecklistItemCard({
  task,
  due_date,
  due_date_note,
  format_requirement,
  submission_method,
  quote,
  source_page,
  statusMeta,
  checked,
  onToggle,
  onJumpToPage,
  onSaveExcerpt,
}: ActionChecklistItemCardProps) {
  return (
    <div
      className="space-y-1.5 rounded-lg border p-2.5"
      style={{
        borderColor: 'var(--ps-border)',
        backgroundColor: 'var(--ps-surface)',
      }}
    >
      <div className="flex items-start justify-between gap-2">
        <label className="flex min-w-0 flex-1 cursor-pointer items-start gap-1.5 font-semibold">
          {onToggle ? (
            <input
              type="checkbox"
              checked={Boolean(checked)}
              onChange={onToggle}
              className="mt-0.5 accent-[var(--ps-accent)]"
            />
          ) : null}
          <span className="break-words"><MathRichText text={task} inline compact /></span>
        </label>
        <span className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium ${statusMeta.className}`}>
          {statusMeta.label}
        </span>
      </div>
      <div className="space-y-0.5 text-[11px] opacity-90">
        <p>截止时间：<MathRichText text={due_date || '原文未写明'} inline compact /></p>
        {due_date_note && (
          <p className="text-amber-800 dark:text-amber-200">
            歧义提示：<MathRichText text={due_date_note} inline compact />
          </p>
        )}
        <p>格式要求：<MathRichText text={format_requirement || '原文未写明'} inline compact /></p>
        <p>提交方式：<MathRichText text={submission_method || '原文未写明'} inline compact /></p>
      </div>
      {quote && (
        <p className="border-l-2 border-current/20 pl-2 opacity-75">
          “<MathRichText text={quote} inline compact />”
        </p>
      )}
      {(onJumpToPage || onSaveExcerpt) && (
        <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5 text-[10px]">
          {onJumpToPage && typeof source_page === 'number' ? (
            <button
              type="button"
              onClick={() => onJumpToPage(source_page)}
              className="font-medium text-sky-700 hover:underline dark:text-sky-300"
            >
              跳到第 {source_page} 页 ↗
            </button>
          ) : <span />}
          {onSaveExcerpt && (
            <button
              type="button"
              onClick={onSaveExcerpt}
              className="font-medium hover:underline"
              style={{ color: 'var(--ps-accent)' }}
            >
              确认存为摘录
            </button>
          )}
        </div>
      )}
    </div>
  );
}
