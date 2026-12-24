import React, { useState } from 'react';
import { AlertTriangle, CheckCircle2, ShieldAlert } from 'lucide-react';
import { cn } from '../lib/utils';
import type { DocumentItem } from '../types/document';
import type { OpenMode } from '../lib/readerRagLocalFirst';
import { resolveDocumentIndexability } from '../lib/indexabilityGate';
import { revectorizeDocumentWithOverride } from '../api/handwrittenCards';

type IndexabilityGateBannerProps = {
  document: DocumentItem;
  openMode?: OpenMode;
  isDarkMode?: boolean;
  onOverrideSuccess?: (next: { indexability_level: string; indexability_override: boolean; rag_status: string }) => void;
};

export const IndexabilityGateBanner: React.FC<IndexabilityGateBannerProps> = ({
  document,
  openMode = 'library',
  isDarkMode = false,
  onOverrideSuccess,
}) => {
  const assessment = resolveDocumentIndexability(document, openMode);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [acknowledged, setAcknowledged] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [doneMsg, setDoneMsg] = useState<string | null>(null);

  if (assessment.level === 'recommended' && !assessment.isOverridden && openMode === 'library') {
    return null;
  }

  const handleForceIndex = async () => {
    if (!acknowledged || submitting) return;
    setSubmitting(true);
    setErrorMsg(null);
    setDoneMsg(null);
    try {
      const result = await revectorizeDocumentWithOverride(document.id, {
        forceIndex: true,
        confirmLowConfidence: true,
      });
      setConfirmOpen(false);
      setAcknowledged(false);
      setDoneMsg(
        result.rag_status === 'ready'
          ? '已按你的确认强制加入向量库（低置信度，检索时请核对原文）。'
          : `已提交强制入库，当前状态：${result.rag_status}`,
      );
      onOverrideSuccess?.({
        indexability_level: result.indexability_level || 'blocked',
        indexability_override: Boolean(result.indexability_override ?? true),
        rag_status: result.rag_status,
      });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '强制入库失败，请稍后重试');
    } finally {
      setSubmitting(false);
    }
  };

  const toneClasses =
    assessment.tone === 'red'
      ? isDarkMode
        ? 'border-red-400/30 bg-red-500/10 text-red-100'
        : 'border-red-200 bg-red-50/90 text-red-900'
      : assessment.tone === 'amber'
        ? isDarkMode
          ? 'border-amber-400/30 bg-amber-500/10 text-amber-100'
          : 'border-amber-200 bg-amber-50/90 text-amber-900'
        : isDarkMode
          ? 'border-emerald-400/30 bg-emerald-500/10 text-emerald-100'
          : 'border-emerald-200 bg-emerald-50/90 text-emerald-900';

  const badgeClasses =
    assessment.tone === 'red'
      ? isDarkMode
        ? 'bg-red-500/25 text-red-200'
        : 'bg-red-100 text-red-800'
      : assessment.tone === 'amber'
        ? isDarkMode
          ? 'bg-amber-500/25 text-amber-200'
          : 'bg-amber-100 text-amber-800'
        : isDarkMode
          ? 'bg-emerald-500/25 text-emerald-200'
          : 'bg-emerald-100 text-emerald-800';

  const Icon =
    assessment.tone === 'red'
      ? ShieldAlert
      : assessment.tone === 'amber'
        ? AlertTriangle
        : CheckCircle2;

  return (
    <section
      className={cn(
        'mb-6 rounded-2xl border px-4 py-3 font-sans text-sm leading-6',
        toneClasses,
      )}
      data-testid="indexability-gate-banner"
      data-indexability-level={assessment.level}
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex items-start gap-2.5">
          <Icon className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className={cn('rounded-full px-2 py-0.5 text-xs font-semibold', badgeClasses)}>
                {assessment.label}
              </span>
            </div>
            <p className="text-xs opacity-90">{assessment.description}</p>
          </div>
        </div>
        {assessment.canForceIndex && !confirmOpen && !doneMsg ? (
          <button
            type="button"
            onClick={() => setConfirmOpen(true)}
            className={cn(
              'rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors',
              isDarkMode
                ? 'border-red-300/40 bg-red-500/20 text-red-100 hover:bg-red-500/30'
                : 'border-red-300 bg-white text-red-800 hover:bg-red-100',
            )}
          >
            坚持强制入库
          </button>
        ) : null}
      </div>

      {confirmOpen ? (
        <div
          className={cn(
            'mt-3 rounded-xl border p-3 text-xs',
            isDarkMode ? 'border-red-300/30 bg-black/25' : 'border-red-200 bg-white',
          )}
        >
          <p className="font-semibold text-red-600 dark:text-red-300">
            二次确认：低置信度，可能污染向量库
          </p>
          <p className="mt-1 opacity-85">
            手写连笔、草稿或低置信度 OCR 内容进入向量库后，可能干扰后续所有检索与问答。通常更推荐保留原图并添加「手写索引卡」。
          </p>
          <label className="mt-2.5 flex cursor-pointer items-center gap-2">
            <input
              type="checkbox"
              checked={acknowledged}
              onChange={(event) => setAcknowledged(event.target.checked)}
              className="h-3.5 w-3.5 rounded border-red-300"
            />
            <span>我已知晓低置信度内容可能污染向量库，仍确认强制入库</span>
          </label>
          <div className="mt-3 flex items-center gap-2">
            <button
              type="button"
              disabled={!acknowledged || submitting}
              onClick={handleForceIndex}
              className="rounded-lg bg-red-600 px-3 py-1.5 text-xs font-medium text-white transition-opacity disabled:cursor-not-allowed disabled:opacity-50"
            >
              {submitting ? '提交中…' : '确认强制入库'}
            </button>
            <button
              type="button"
              disabled={submitting}
              onClick={() => {
                setConfirmOpen(false);
                setAcknowledged(false);
                setErrorMsg(null);
              }}
              className="rounded-lg border px-3 py-1.5 text-xs font-medium opacity-80 hover:opacity-100"
            >
              取消
            </button>
          </div>
        </div>
      ) : null}

      {errorMsg ? <p className="mt-2 text-xs font-medium text-red-600 dark:text-red-300">{errorMsg}</p> : null}
      {doneMsg ? <p className="mt-2 text-xs font-medium">{doneMsg}</p> : null}
    </section>
  );
};
