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
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      className="ps-card group mb-8 block px-4 py-3.5 transition-colors hover:border-[var(--ps-accent)]"
      style={{
        backgroundColor: 'var(--ps-surface)',
        color: 'var(--ps-ink)',
      }}
    >
      <div className="flex items-center gap-3">
        <div
          className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border"
          style={{
            borderColor: 'var(--ps-border)',
            backgroundColor: 'var(--ps-bg-subtle)',
            color: 'var(--ps-accent)',
          }}
        >
          <Globe2 className="h-5 w-5" />
        </div>
        <div className="min-w-0 flex-1">
          <div
            className="flex items-center gap-2 text-[10px] font-semibold uppercase tracking-[0.16em]"
            style={{ color: 'var(--ps-accent)' }}
          >
            原文来源
            {statusMeta && (
              <span
                className={cn(
                  'ps-tag normal-case tracking-normal border',
                  isDarkMode ? statusMeta.dark : statusMeta.light,
                )}
              >
                {statusMeta.label}
              </span>
            )}
          </div>
          <div className="mt-0.5 flex min-w-0 items-center gap-1.5">
            <span className="truncate text-sm font-semibold" style={{ color: 'var(--ps-ink)' }}>
              {host}
            </span>
            <ExternalLink className="h-3.5 w-3.5 shrink-0 opacity-60 transition-transform group-hover:translate-x-0.5" />
          </div>
          <p className="mt-0.5 truncate text-xs" style={{ color: 'var(--ps-ink-muted)' }}>
            {sourceUrl}
          </p>
        </div>
        <button
          type="button"
          aria-label="复制原文链接"
          onClick={handleCopySourceUrl}
          className="ps-btn-secondary h-8 shrink-0 px-2.5 text-xs"
          style={
            copyState === 'copied'
              ? { borderColor: 'var(--ps-success)', color: 'var(--ps-success)' }
              : undefined
          }
        >
          {copyState === 'copied' ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
          {copyState === 'copied' ? '已复制' : copyState === 'failed' ? '复制失败' : '复制链接'}
        </button>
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
    <div
      className="ps-card -mt-5 mb-8 flex items-center justify-between gap-3 px-4 py-2.5 font-sans text-xs"
      style={{
        backgroundColor: 'var(--ps-bg-subtle)',
        color: 'var(--ps-ink-secondary)',
      }}
    >
      <span>这次网页导入结果准确吗？</span>
      <span className="inline-flex shrink-0 items-center gap-1.5">
        <button
          type="button"
          onClick={() => onFeedback('helpful')}
          className="ps-btn-secondary h-7 px-2.5 text-xs"
          style={
            selected === 'helpful'
              ? { borderColor: 'var(--ps-success)', backgroundColor: 'var(--ps-success-soft)', color: 'var(--ps-success)' }
              : undefined
          }
        >
          <ThumbsUp className="h-3 w-3" />
          有帮助
        </button>
        <button
          type="button"
          onClick={() => onFeedback('not_helpful')}
          className="ps-btn-secondary h-7 px-2.5 text-xs"
          style={
            selected === 'not_helpful'
              ? { borderColor: 'var(--ps-warn)', backgroundColor: 'var(--ps-warn-soft)', color: 'var(--ps-warn)' }
              : undefined
          }
        >
          <ThumbsDown className="h-3 w-3" />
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
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      className="ps-card mb-8 px-5 py-4"
      style={{
        backgroundColor: 'var(--ps-warn-soft)',
        borderColor: 'color-mix(in srgb, var(--ps-warn) 28%, transparent)',
      }}
    >
      <div
        className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.16em]"
        style={{ color: 'var(--ps-warn)' }}
      >
        <AlertTriangle className="h-3.5 w-3.5" />
        网页导入已降级保存
      </div>
      <p className="mt-2 text-[13px] leading-6" style={{ color: 'var(--ps-ink)' }}>
        {notice.friendlyLabel}。下方内容是降级占位说明，不是原网页正文，不会作为知识库正文参与 AI 联想检索。
      </p>
      <p className="mt-1 text-xs leading-5" style={{ color: 'var(--ps-ink-secondary)' }}>
        {sourceUrl
          ? '建议打开原网页确认内容后重新导入，或改用文本速记手动保存正文。'
          : '建议确认原网页内容后重新导入，或改用文本速记手动保存正文。'}
        {notice.reasonCode ? `（原因码：${notice.reasonCode}）` : null}
      </p>
    </motion.section>
  );
}
