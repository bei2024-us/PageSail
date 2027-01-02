import React, { useState } from 'react';
import { AlertTriangle, CheckCircle2, ShieldAlert } from 'lucide-react';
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
          ? '已手动加入全文搜索（识别可能存在误差，查阅时请对照原图）。'
          : result.rag_status === 'pending' || result.rag_status === 'processing'
            ? '已提交，正在加入全文搜索。'
            : '已提交，当前暂未加入全文搜索。',
      );
      onOverrideSuccess?.({
        indexability_level: result.indexability_level || 'blocked',
        indexability_override: Boolean(result.indexability_override ?? true),
        rag_status: result.rag_status,
      });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '加入搜索失败，请稍后重试');
    } finally {
      setSubmitting(false);
    }
  };

  const bgVar =
    assessment.tone === 'red'
      ? 'var(--ps-danger-soft)'
      : assessment.tone === 'amber'
        ? 'var(--ps-warn-soft)'
        : 'var(--ps-success-soft)';
  const fgVar =
    assessment.tone === 'red'
      ? 'var(--ps-danger)'
      : assessment.tone === 'amber'
        ? 'var(--ps-warn)'
        : 'var(--ps-success)';

  const Icon =
    assessment.tone === 'red'
      ? ShieldAlert
      : assessment.tone === 'amber'
        ? AlertTriangle
        : CheckCircle2;

  return (
    <section
      className="mb-6 rounded-xl border px-4 py-3 font-sans text-sm leading-6"
      style={{
        backgroundColor: bgVar,
        borderColor: `color-mix(in srgb, ${fgVar} 26%, transparent)`,
        color: fgVar,
      }}
      data-testid="indexability-gate-banner"
      data-indexability-level={assessment.level}
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex items-start gap-2.5">
          <Icon className="mt-1 h-4 w-4 shrink-0" aria-hidden="true" />
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span
                className="ps-tag font-semibold"
                style={{
                  backgroundColor: `color-mix(in srgb, ${fgVar} 14%, transparent)`,
                  color: fgVar,
                }}
              >
                {assessment.label}
              </span>
            </div>
            <p className="text-xs leading-relaxed" style={{ color: 'var(--ps-ink-secondary)' }}>
              {assessment.description}
            </p>
          </div>
        </div>
        {assessment.canForceIndex && !confirmOpen && !doneMsg ? (
          <button
            type="button"
            onClick={() => setConfirmOpen(true)}
            className="ps-btn-secondary h-7 px-2.5 text-xs"
            style={{ color: 'var(--ps-danger)', borderColor: 'color-mix(in srgb, var(--ps-danger) 35%, transparent)' }}
          >
            仍要加入搜索
          </button>
        ) : null}
      </div>

      {confirmOpen ? (
        <div
          className="mt-3 rounded-lg border p-3 text-xs"
          style={{
            backgroundColor: 'var(--ps-surface)',
            borderColor: 'color-mix(in srgb, var(--ps-danger) 30%, transparent)',
            color: 'var(--ps-ink)',
          }}
        >
          <p className="font-semibold" style={{ color: 'var(--ps-danger)' }}>
            确认加入全文搜索？
          </p>
          <p className="mt-1" style={{ color: 'var(--ps-ink-secondary)' }}>
            手写或识别较模糊的页面加入搜索后，可能让以后的查找与问答出现偏差。通常更推荐保留原图，并添加「手写索引卡」。
          </p>
          <label className="mt-2.5 flex cursor-pointer items-center gap-2">
            <input
              type="checkbox"
              checked={acknowledged}
              onChange={(event) => setAcknowledged(event.target.checked)}
              className="h-3.5 w-3.5 accent-[var(--ps-danger)]"
            />
            <span>我了解识别误差可能影响搜索准确度，仍要加入</span>
          </label>
          <div className="mt-3 flex items-center gap-2">
            <button
              type="button"
              disabled={!acknowledged || submitting}
              onClick={handleForceIndex}
              className="ps-btn-primary h-7 px-3 text-xs"
              style={{ backgroundColor: 'var(--ps-danger)', color: '#fff' }}
            >
              {submitting ? '提交中…' : '确认加入'}
            </button>
            <button
              type="button"
              disabled={submitting}
              onClick={() => {
                setConfirmOpen(false);
                setAcknowledged(false);
                setErrorMsg(null);
              }}
              className="ps-btn-secondary h-7 px-3 text-xs"
            >
              取消
            </button>
          </div>
        </div>
      ) : null}

      {errorMsg ? (
        <p className="mt-2 text-xs font-medium" style={{ color: 'var(--ps-danger)' }}>
          {errorMsg}
        </p>
      ) : null}
      {doneMsg ? <p className="mt-2 text-xs font-medium">{doneMsg}</p> : null}
    </section>
  );
};
