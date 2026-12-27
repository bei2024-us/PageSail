import { AlertTriangle, CheckCircle2, RotateCcw, ZoomIn, ZoomOut } from 'lucide-react';
import { useState } from 'react';
import { HANDWRITTEN_SCAN_PATH } from '../../data/artworks';
import { usePrototypeStore } from '../../store/usePrototypeStore';

export function ReaderHandwrittenView() {
  const { activeDoc, saveHandwrittenCard } = usePrototypeStore();
  const card = activeDoc.handwrittenCard;
  const [zoom, setZoom] = useState(100);
  const [title, setTitle] = useState(card?.title ?? activeDoc.title);
  const [topicPrompt, setTopicPrompt] = useState(card?.topicPrompt ?? '');
  const [tagsText, setTagsText] = useState((card?.tags ?? []).join(', '));
  const [summary, setSummary] = useState(card?.summary ?? '');

  const handleSave = (status: 'draft' | 'confirmed') => {
    saveHandwrittenCard(activeDoc.id, {
      id: card?.id ?? `hc-${Date.now()}`,
      title: title.trim() || activeDoc.title,
      topicPrompt: topicPrompt.trim(),
      tags: tagsText
        .split(/[,，]/)
        .map((s) => s.trim())
        .filter(Boolean),
      summary: summary.trim(),
      status,
      updatedAt: '刚刚',
    });
  };

  return (
    <div className="max-w-[1160px] mx-auto px-4 sm:px-6 py-6 space-y-5">
      {/* Indexability Gate Banner */}
      {activeDoc.indexability !== 'green' ? (
        <div className="flex items-start gap-3 px-4 py-3.5 rounded-[12px] bg-[var(--ps-warn-soft)] text-[var(--ps-warn)] text-[13.5px]">
          <AlertTriangle className="w-5 h-5 shrink-0 mt-0.5" />
          <div className="space-y-1">
            <p className="font-semibold">低可索引门禁提示（黄色拦截）</p>
            <p className="opacity-90 leading-[1.5]">{activeDoc.indexabilityReason}</p>
          </div>
        </div>
      ) : (
        <div className="flex items-center gap-2.5 px-4 py-3 rounded-[12px] bg-[var(--ps-success-soft)] text-[var(--ps-success)] text-[13.5px]">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span className="font-medium">手写索引卡已人工确认，现已安全纳入本机书架检索。</span>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left: Zoomable handwritten scan */}
        <section className="lg:col-span-7 ps-card overflow-hidden">
          <div className="flex items-center justify-between px-4 h-11 border-b border-[var(--ps-border)] text-[12.5px]">
            <span className="font-medium">手写原图扫描件</span>
            <div className="flex items-center gap-1 tabular-nums">
              <button
                type="button"
                onClick={() => setZoom((z) => Math.max(80, z - 15))}
                aria-label="缩小原图"
                className="grid place-items-center w-7 h-7 rounded-md hover:bg-[var(--ps-bg-subtle)]"
              >
                <ZoomOut className="w-4 h-4" />
              </button>
              <span className="w-11 text-center">{zoom}%</span>
              <button
                type="button"
                onClick={() => setZoom((z) => Math.min(180, z + 15))}
                aria-label="放大原图"
                className="grid place-items-center w-7 h-7 rounded-md hover:bg-[var(--ps-bg-subtle)]"
              >
                <ZoomIn className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => setZoom(100)}
                aria-label="重置缩放"
                className="grid place-items-center w-7 h-7 rounded-md hover:bg-[var(--ps-bg-subtle)]"
              >
                <RotateCcw className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
          <div className="bg-[var(--ps-bg-subtle)] p-4 overflow-auto max-h-[68dvh] flex justify-center">
            <img
              src={HANDWRITTEN_SCAN_PATH}
              alt="手写梯度下降与动量学习笔记扫描件"
              style={{ width: `${zoom}%`, maxWidth: 'none' }}
              className="rounded-lg shadow-[var(--ps-shadow-sm)] object-contain"
            />
          </div>
        </section>

        {/* Right: Editable Handwritten Index Card */}
        <section className="lg:col-span-5 ps-card p-5 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <h2 className="font-display text-[19px] font-semibold">手写索引卡审核</h2>
            <span className="ps-tag bg-[var(--ps-bg-subtle)] text-[var(--ps-ink-secondary)] border border-[var(--ps-border)]">
              {card?.status === 'confirmed' ? '已确认' : '草稿待审'}
            </span>
          </div>

          <div className="space-y-3.5 text-[13.5px]">
            <label className="block space-y-1.5">
              <span className="text-[12.5px] font-medium text-[var(--ps-ink-secondary)]">索引卡标题</span>
              <input
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                className="w-full h-10 px-3 rounded-[10px] border border-[var(--ps-border-strong)] bg-[var(--ps-surface)] text-base sm:text-[13.5px]"
              />
            </label>
            <label className="block space-y-1.5">
              <span className="text-[12.5px] font-medium text-[var(--ps-ink-secondary)]">主题提示（可选）</span>
              <input
                type="text"
                value={topicPrompt}
                onChange={(e) => setTopicPrompt(e.target.value)}
                placeholder="这页手写笔记主要解决什么问题？"
                className="w-full h-10 px-3 rounded-[10px] border border-[var(--ps-border-strong)] bg-[var(--ps-surface)] text-base sm:text-[13.5px]"
              />
            </label>
            <label className="block space-y-1.5">
              <span className="text-[12.5px] font-medium text-[var(--ps-ink-secondary)]">关键词（逗号分隔）</span>
              <input
                type="text"
                value={tagsText}
                onChange={(e) => setTagsText(e.target.value)}
                className="w-full h-10 px-3 rounded-[10px] border border-[var(--ps-border-strong)] bg-[var(--ps-surface)] text-base sm:text-[13.5px]"
              />
            </label>
            <label className="block space-y-1.5">
              <span className="text-[12.5px] font-medium text-[var(--ps-ink-secondary)]">人工核验核心结论</span>
              <textarea
                rows={4}
                value={summary}
                onChange={(e) => setSummary(e.target.value)}
                className="w-full p-3 rounded-[10px] border border-[var(--ps-border-strong)] bg-[var(--ps-surface)] text-base sm:text-[13.5px] leading-[1.6]"
              />
            </label>
          </div>

          <div className="flex flex-wrap gap-2.5 pt-2">
            <button
              type="button"
              onClick={() => handleSave('confirmed')}
              className="flex-1 h-10 px-4 rounded-[var(--ps-radius-control)] bg-[var(--ps-accent)] text-[var(--ps-accent-ink)] text-[13.5px] font-medium hover:bg-[var(--ps-accent-hover)]"
            >
              确认并纳入检索
            </button>
            <button
              type="button"
              onClick={() => handleSave('draft')}
              className="h-10 px-4 rounded-[var(--ps-radius-control)] border border-[var(--ps-border-strong)] text-[13.5px] font-medium hover:bg-[var(--ps-bg-subtle)]"
            >
              存为草稿
            </button>
          </div>
        </section>
      </div>
    </div>
  );
}
