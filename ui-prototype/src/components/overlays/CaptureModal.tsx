import { ClipboardPaste, FileText, Link2, Mic, Upload, X } from 'lucide-react';
import { useState } from 'react';
import { usePrototypeStore } from '../../store/usePrototypeStore';
import { cn } from '../../utils/cn';

export function CaptureModal() {
  const { overlays, setOverlay, notify } = usePrototypeStore();
  const [purpose, setPurpose] = useState<'study' | 'record'>('study');
  const [autoExplore, setAutoExplore] = useState(false);
  const [content, setContent] = useState('');
  const [recording, setRecording] = useState(false);

  if (!overlays.captureOpen) return null;

  const tab = overlays.captureTab;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setOverlay('captureOpen', false);
    setContent('');
    setRecording(false);
    notify(`已加入导入队列（用途：${purpose === 'study' ? '学习主材料' : '参考记录'}）`);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) setOverlay('captureOpen', false);
      }}
    >
      <div
        role="dialog"
        aria-label="采集新资料"
        className="w-full max-w-[560px] rounded-[18px] bg-[var(--ps-surface-raised)] border border-[var(--ps-border-strong)] shadow-[var(--ps-shadow-lg)] overflow-hidden"
      >
        <div className="flex items-center justify-between px-5 h-14 border-b border-[var(--ps-border)]">
          <h2 className="font-display text-[19px] font-semibold">采集资料</h2>
          <button
            type="button"
            onClick={() => setOverlay('captureOpen', false)}
            aria-label="关闭采集"
            className="grid place-items-center w-8 h-8 rounded-lg text-[var(--ps-ink-muted)] hover:bg-[var(--ps-bg-subtle)]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Channel tabs */}
        <div className="flex gap-1 p-2.5 bg-[var(--ps-bg-subtle)] border-b border-[var(--ps-border)] overflow-x-auto no-scrollbar">
          {(
            [
              ['paste', '快速粘贴', ClipboardPaste],
              ['file', '上传文件', Upload],
              ['link', '网页 / arXiv', Link2],
              ['note', '写笔记', FileText],
              ['voice', '语音速记', Mic],
            ] as const
          ).map(([id, label, Icon]) => (
            <button
              key={id}
              type="button"
              onClick={() => setOverlay('captureTab', id)}
              className={cn(
                'inline-flex items-center gap-1.5 h-8 px-3 rounded-[8px] text-[12.5px] font-medium whitespace-nowrap transition-colors',
                tab === id
                  ? 'bg-[var(--ps-surface)] text-[var(--ps-accent)] shadow-[var(--ps-shadow-sm)]'
                  : 'text-[var(--ps-ink-secondary)] hover:text-[var(--ps-ink)]',
              )}
            >
              <Icon className="w-3.5 h-3.5" />
              {label}
            </button>
          ))}
        </div>

        <form onSubmit={handleSubmit} className="p-5 space-y-4">
          {tab === 'file' ? (
            <div className="border border-dashed border-[var(--ps-border-strong)] rounded-[14px] p-8 text-center space-y-3 bg-[var(--ps-bg-subtle)]/50">
              <Upload className="w-7 h-7 mx-auto text-[var(--ps-accent)]" />
              <div className="space-y-1">
                <p className="text-[14px] font-medium">拖入或选择 PDF / Markdown / TXT / 图片</p>
                <p className="text-[12px] text-[var(--ps-ink-muted)]">单文件 ≤ 25 MB，上传前自动执行 SHA-256 重复校验</p>
              </div>
              <button
                type="button"
                onClick={() => setOverlay('duplicateDialogOpen', true)}
                className="inline-flex items-center h-8 px-3.5 rounded-full bg-[var(--ps-surface)] border border-[var(--ps-border-strong)] text-[12px] font-medium hover:border-[var(--ps-accent)]"
              >
                演示重复 PDF 拦截弹窗
              </button>
            </div>
          ) : tab === 'voice' ? (
            <div className="py-6 flex flex-col items-center gap-4">
              <button
                type="button"
                onClick={() => setRecording((r) => !r)}
                className="relative grid place-items-center w-20 h-20 rounded-full bg-[var(--ps-accent)] text-[var(--ps-accent-ink)]"
              >
                {recording && (
                  <>
                    <span className="absolute inset-0 rounded-full border-2 border-[var(--ps-accent)] ps-ripple-ring" />
                    <span
                      className="absolute inset-0 rounded-full border-2 border-[var(--ps-accent)] ps-ripple-ring"
                      style={{ animationDelay: '0.8s' }}
                    />
                  </>
                )}
                <Mic className="w-7 h-7 relative z-10" />
              </button>
              <p className="text-[13.5px] font-medium">
                {recording ? '正在录音（模拟波形）· 点击停止' : '点击开始录制口述速记'}
              </p>
            </div>
          ) : (
            <textarea
              rows={tab === 'link' ? 2 : 5}
              value={content}
              onChange={(e) => setContent(e.target.value)}
              placeholder={
                tab === 'link'
                  ? '粘贴文章 URL 或 arXiv 论文链接，例如 https://arxiv.org/abs/1706.03762'
                  : '粘贴摘录文字、灵感片段或 Markdown 笔记…'
              }
              className="w-full p-3.5 rounded-[12px] border border-[var(--ps-border-strong)] bg-[var(--ps-surface)] text-base sm:text-[14px] leading-[1.6]"
            />
          )}

          {/* Purpose & Exploration toggle */}
          <div className="pt-2 border-t border-[var(--ps-border)] space-y-3 text-[13px]">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[var(--ps-ink-muted)]">资料用途：</span>
              {(['study', 'record'] as const).map((p) => (
                <button
                  key={p}
                  type="button"
                  onClick={() => setPurpose(p)}
                  className={cn(
                    'h-7 px-3 rounded-full text-[12px] font-medium border transition-colors',
                    purpose === p
                      ? 'border-[var(--ps-accent)] bg-[var(--ps-accent-soft)] text-[var(--ps-accent)]'
                      : 'border-[var(--ps-border)] text-[var(--ps-ink-secondary)]',
                  )}
                >
                  {p === 'study' ? '学习主材料' : '参考记录'}
                </button>
              ))}
            </div>
            <label className="flex items-center gap-2 text-[12.5px] text-[var(--ps-ink-secondary)]">
              <input
                type="checkbox"
                checked={autoExplore}
                onChange={(e) => setAutoExplore(e.target.checked)}
                className="accent-[var(--ps-accent)]"
              />
              保存后生成跨文档探索方向（仅将摘要片段发至云端）
            </label>
          </div>

          <div className="flex justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={() => setOverlay('captureOpen', false)}
              className="h-9 px-4 rounded-[9px] text-[13px] text-[var(--ps-ink-secondary)] hover:bg-[var(--ps-bg-subtle)]"
            >
              取消
            </button>
            <button
              type="submit"
              className="h-9 px-5 rounded-[9px] bg-[var(--ps-accent)] text-[var(--ps-accent-ink)] text-[13px] font-medium hover:bg-[var(--ps-accent-hover)]"
            >
              存入待整理
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
