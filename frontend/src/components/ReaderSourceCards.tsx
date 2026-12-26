import { useEffect, useRef, useState } from 'react';
import { AlertTriangle, Check, Copy, ExternalLink, Globe2, ThumbsDown, ThumbsUp } from 'lucide-react';
import { motion } from 'motion/react';
import type { DegradedDocumentNotice } from '../lib/degradedDocument';
import { cn } from '../lib/utils';
import type { RagUserFeedbackValue } from '../offline/userRagFeedback';

const resolveSourceHost = (sourceUrl: string): string => {
  try {
    return new URL(sourceUrl).host.replace(/^www\./, '');
  } catch {
    return sourceUrl.replace(/^https?:\/\//, '').split('/')[0] || '原文链接';
  }
};

export function WebSourceCard({
  sourceUrl,
  parseStatus,
  isDarkMode,
}: {
  sourceUrl: string;
  parseStatus?: string | null;
  isDarkMode: boolean;
}) {
  const host = resolveSourceHost(sourceUrl);
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const copyResetTimerRef = useRef<number | null>(null);
  const normalizedStatus = parseStatus?.trim().toLowerCase() || '';
  const statusMeta =
    normalizedStatus === 'degraded'
      ? { label: '需处理', dark: 'border-amber-300/30 bg-amber-500/10 text-amber-200', light: 'border-amber-200 bg-amber-50 text-amber-700' }
      : normalizedStatus === 'error'
        ? { label: '解析失败', dark: 'border-red-300/30 bg-red-500/10 text-red-200', light: 'border-red-200 bg-red-50 text-red-600' }
        : normalizedStatus === 'ready'
          ? { label: '已就绪', dark: 'border-emerald-300/25 bg-emerald-500/10 text-emerald-200', light: 'border-emerald-200 bg-emerald-50 text-emerald-700' }
          : null;

  useEffect(() => {
    return () => {
      if (copyResetTimerRef.current !== null) {
        window.clearTimeout(copyResetTimerRef.current);
      }
    };
  }, []);

  const handleCopySourceUrl = async (event: React.MouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
    let copied = false;
    try {
      await navigator.clipboard.writeText(sourceUrl);
      copied = true;
    } catch {
      // WebView 下 Clipboard API 可能未授权，回退到隐藏 textarea 复制。
      try {
        const textarea = document.createElement('textarea');
        textarea.value = sourceUrl;
        textarea.setAttribute('readonly', '');
        textarea.style.position = 'fixed';
        textarea.style.opacity = '0';
        document.body.appendChild(textarea);
        textarea.select();
        copied = document.execCommand('copy');
        document.body.removeChild(textarea);
      } catch {
        copied = false;
      }
    }
    setCopyState(copied ? 'copied' : 'failed');
    if (copyResetTimerRef.current !== null) {
      window.clearTimeout(copyResetTimerRef.current);
    }
    copyResetTimerRef.current = window.setTimeout(() => setCopyState('idle'), 2000);
  };

  return (
    <motion.a
      href={sourceUrl}
      target="_blank"
      rel="noreferrer"
      initial={{ opacity: 0, y: 10, scale: 0.99 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      transition={{ type: 'spring', stiffness: 230, damping: 24 }}
      className={cn(
        'group mb-8 block overflow-hidden rounded-[24px] border shadow-[0_16px_42px_rgba(0,0,0,0.09)] backdrop-blur-2xl transition-transform hover:-translate-y-0.5',
        isDarkMode ? 'border-white/10 bg-[#1B1D22]/82' : 'border-[#D6DCE8] bg-white/84',
      )}
    >
      <div className="relative px-4 py-4">
        <div
          className={cn(
            'absolute inset-0 opacity-80',
            isDarkMode
              ? 'bg-[radial-gradient(circle_at_top_right,rgba(98,139,166,0.26),transparent_36%),linear-gradient(135deg,rgba(255,255,255,0.04),rgba(255,255,255,0))]'
              : 'bg-[radial-gradient(circle_at_top_right,rgba(98,139,166,0.15),transparent_36%),linear-gradient(135deg,rgba(107,70,193,0.04),rgba(255,255,255,0))]',
          )}
        />
        <div className="relative flex items-center gap-3">
          <div
            className={cn(
              'flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl border',
              isDarkMode
                ? 'border-white/10 bg-white/10 text-[#C8D5E6]'
                : 'border-[#C7D2E2] bg-[#F7F8FB] text-[#42536B]',
            )}
          >
            <Globe2 className="h-5 w-5" />
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.24em] text-[#6B46C1]">
              原文来源
              {statusMeta && (
                <span
                  className={cn(
                    'inline-flex rounded-full border px-2 py-0.5 text-[10px] font-semibold normal-case tracking-normal',
                    isDarkMode ? statusMeta.dark : statusMeta.light,
                  )}
                >
                  {statusMeta.label}
                </span>
              )}
            </div>
            <div className="mt-1 flex min-w-0 items-center gap-2">
              <span className={cn('truncate text-[15px] font-semibold', isDarkMode ? 'text-gray-100' : 'text-gray-900')}>
                {host}
              </span>
              <ExternalLink className={cn('h-4 w-4 shrink-0 transition-transform group-hover:translate-x-0.5', isDarkMode ? 'text-gray-400' : 'text-[#6C7D96]')} />
            </div>
            <p className={cn('mt-1 truncate text-xs', isDarkMode ? 'text-gray-400' : 'text-[#5E708B]')}>
              {sourceUrl}
            </p>
          </div>
          <button
            type="button"
            aria-label="复制原文链接"
            onClick={handleCopySourceUrl}
            className={cn(
              'flex h-9 shrink-0 items-center gap-1.5 rounded-full border px-3 text-xs font-medium transition-colors',
              copyState === 'copied'
                ? isDarkMode
                  ? 'border-emerald-300/30 bg-emerald-500/10 text-emerald-200'
                  : 'border-emerald-200 bg-emerald-50 text-emerald-700'
                : isDarkMode
                  ? 'border-white/10 bg-white/5 text-gray-300 hover:bg-white/10'
                  : 'border-[#C7D2E2] bg-white/70 text-[#42536B] hover:bg-[#F1F4F9]',
            )}
          >
            {copyState === 'copied' ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
            {copyState === 'copied' ? '已复制' : copyState === 'failed' ? '复制失败' : '复制链接'}
          </button>
        </div>
      </div>
    </motion.a>
  );
}

export function WebImportFeedback({
  selected,
  onFeedback,
  isDarkMode,
}: {
  selected?: RagUserFeedbackValue;
  onFeedback: (feedback: RagUserFeedbackValue) => void;
  isDarkMode: boolean;
}) {
  const idleClass = isDarkMode
    ? 'border-white/10 bg-white/6 text-white/72 hover:bg-white/10'
    : 'border-[#D5DCE8] bg-white text-[#5D6F8B] hover:bg-[#F7F9FC]';

  return (
    <div className={cn(
      '-mt-5 mb-8 flex items-center justify-between gap-3 rounded-2xl border px-4 py-3 font-sans text-xs',
      isDarkMode ? 'border-white/8 bg-white/[0.04] text-gray-400' : 'border-[#D9E0EA] bg-white/65 text-[#5E708B]',
    )}>
      <span>这次网页导入结果准确吗？</span>
      <span className="inline-flex shrink-0 items-center gap-1.5">
        <button
          type="button"
          onClick={() => onFeedback('helpful')}
          className={cn(
            'inline-flex h-7 items-center gap-1 rounded-full border px-2.5 font-medium transition-colors',
            selected === 'helpful'
              ? isDarkMode
                ? 'border-emerald-300/35 bg-emerald-300/14 text-emerald-100'
                : 'border-emerald-300 bg-emerald-50 text-emerald-700'
              : idleClass,
          )}
        >
          <ThumbsUp className="h-3.5 w-3.5" />
          有帮助
        </button>
        <button
          type="button"
          onClick={() => onFeedback('not_helpful')}
          className={cn(
            'inline-flex h-7 items-center gap-1 rounded-full border px-2.5 font-medium transition-colors',
            selected === 'not_helpful'
              ? isDarkMode
                ? 'border-amber-300/35 bg-amber-300/12 text-amber-100'
                : 'border-amber-300 bg-amber-50 text-amber-700'
              : idleClass,
          )}
        >
          <ThumbsDown className="h-3.5 w-3.5" />
          不准确
        </button>
      </span>
    </div>
  );
}

export function DegradedNoticeCard({
  notice,
  sourceUrl,
  isDarkMode,
}: {
  notice: DegradedDocumentNotice;
  sourceUrl: string | null;
  isDarkMode: boolean;
}) {
  return (
    <motion.section
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ type: 'spring', stiffness: 230, damping: 24 }}
      className={cn(
        'mb-8 overflow-hidden rounded-[24px] border px-5 py-4 shadow-[0_16px_42px_rgba(0,0,0,0.09)] backdrop-blur-2xl',
        isDarkMode ? 'border-amber-300/25 bg-[#2A2113]/85' : 'border-amber-200 bg-[#FFFBEB]/90',
      )}
    >
      <div className={cn('flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.24em]', isDarkMode ? 'text-amber-200' : 'text-amber-700')}>
        <AlertTriangle className="h-3.5 w-3.5" />
        网页导入已降级保存
      </div>
      <p className={cn('mt-2 text-[13px] leading-6', isDarkMode ? 'text-amber-100/90' : 'text-amber-900')}>
        {notice.friendlyLabel}。下方内容是降级占位说明，不是原网页正文，不会作为知识库正文参与 AI 联想检索。
      </p>
      <p className={cn('mt-1 text-xs leading-5', isDarkMode ? 'text-amber-200/70' : 'text-amber-700/90')}>
        {sourceUrl
          ? '建议打开原网页确认内容后重新导入，或改用文本速记手动保存正文。'
          : '建议确认原网页内容后重新导入，或改用文本速记手动保存正文。'}
        {notice.reasonCode ? `（原因码：${notice.reasonCode}）` : null}
      </p>
    </motion.section>
  );
}
