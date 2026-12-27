import {
  ArrowRight,
  BookmarkPlus,
  CheckSquare,
  ChevronLeft,
  ChevronRight,
  FolderPlus,
  Languages,
  Search,
  ShieldCheck,
  Square,
  Trash2,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import { usePrototypeStore } from '../store/usePrototypeStore';
import { cn } from '../utils/cn';

export function TempWorkbenchView() {
  const {
    readLaterFiles,
    activeTempFileId,
    openTempFile,
    removeReadLaterFile,
    promoteReadLaterToLibrary,
    documents,
    folders,
    addAnnotation,
    checklist,
    toggleChecklistItem,
    addChecklistItem,
    resolveArtwork,
    notify,
  } = usePrototypeStore();

  const activeFile = readLaterFiles.find((f) => f.id === activeTempFileId) ?? readLaterFiles[0] ?? null;
  const [pageIdx, setPageIdx] = useState(0);
  const [lookupQuery, setLookupQuery] = useState('PEFT');
  const [scopeFolderId, setScopeFolderId] = useState('all');
  const [excerptNote, setExcerptNote] = useState('');
  const [newTaskDraft, setNewTaskDraft] = useState('');
  const [ephemeralConfirmOpen, setEphemeralConfirmOpen] = useState(false);
  const [ephemeralResult, setEphemeralResult] = useState<string | null>(null);

  const safePageIdx = activeFile ? Math.min(pageIdx, Math.max(0, activeFile.samplePages.length - 1)) : 0;
  const currentPage = activeFile?.samplePages[safePageIdx];

  const localHits = useMemo(() => {
    const q = lookupQuery.trim().toLowerCase();
    if (!q) return [];
    const results: { docId: string; title: string; snippet: string }[] = [];
    for (const d of documents) {
      if (scopeFolderId !== 'all' && d.folderId !== scopeFolderId) continue;
      for (const p of d.paragraphs) {
        if (p.text.toLowerCase().includes(q) || d.title.toLowerCase().includes(q)) {
          results.push({ docId: d.id, title: d.title, snippet: p.text.slice(0, 110) });
          break;
        }
      }
    }
    return results;
  }, [documents, lookupQuery, scopeFolderId]);

  const handleSaveExcerpt = () => {
    if (!activeFile || !currentPage) return;
    addAnnotation({
      quote: currentPage.body.slice(0, 100),
      note: excerptNote.trim() || '临时阅览关键摘录',
      sourceUnarchived: true,
      sourceProvenance: `${activeFile.fileName} · 第 ${currentPage.page} 页（原件未保存）`,
    });
    setExcerptNote('');
  };

  return (
    <div className="max-w-[1200px] mx-auto px-4 sm:px-6 lg:px-8 py-6 lg:py-8 space-y-6">
      {/* Header with subtle artwork banner */}
      <section className="relative overflow-hidden rounded-[var(--ps-radius-card)] border border-[var(--ps-border)] p-6 bg-[var(--ps-surface)]">
        <img
          src={resolveArtwork('exploreHeader')}
          alt=""
          className="absolute inset-0 w-full h-full object-cover ps-artwork-adaptive pointer-events-none select-none opacity-65"
        />
        <div className="absolute inset-0 ps-hero-scrim pointer-events-none" />
        <div className="relative z-10 flex flex-wrap items-center justify-between gap-4">
          <div className="space-y-1.5 max-w-xl">
            <h1 className="font-display text-[24px] font-semibold leading-tight">
              本机收件箱与临时阅览
            </h1>
            <p className="text-[13.5px] text-[var(--ps-ink-secondary)] leading-[1.55]">
              外部微信 / QQ 分享的文件在此独立存放，与正式书架严格隔离。对照查旧库默认零外发，仅查询本机已存资料。
            </p>
          </div>
          <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-[var(--ps-success-soft)] text-[var(--ps-success)] text-[12.5px] font-medium whitespace-nowrap">
            <ShieldCheck className="w-4 h-4" />
            零外发 · 仅查本机
          </span>
        </div>
      </section>

      {/* Inbox strip */}
      <section className="space-y-3">
        <h2 className="text-[15px] font-semibold">稍后处理收件箱（{readLaterFiles.length}）</h2>
        {readLaterFiles.length === 0 ? (
          <div className="ps-card p-6 text-center text-[13.5px] text-[var(--ps-ink-muted)]">
            收件箱已清空。你可以从右下角「视觉验收台 → 边界态演示」模拟一份微信/QQ 分享文件。
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            {readLaterFiles.map((file) => {
              const active = activeFile?.id === file.id;
              return (
                <div
                  key={file.id}
                  className={cn(
                    'p-4 rounded-[14px] border flex flex-col justify-between gap-3 transition-colors',
                    active
                      ? 'border-[var(--ps-accent)] bg-[var(--ps-accent-soft)]/60'
                      : 'border-[var(--ps-border)] bg-[var(--ps-surface)] hover:border-[var(--ps-border-strong)]',
                  )}
                >
                  <button
                    type="button"
                    onClick={() => {
                      openTempFile(file.id);
                      setPageIdx(0);
                      setEphemeralResult(null);
                    }}
                    className="text-left space-y-1.5"
                  >
                    <p className="text-[14px] font-medium line-clamp-2 leading-[1.35]">{file.fileName}</p>
                    <p className="text-[12px] text-[var(--ps-ink-muted)] tabular-nums">
                      来自{file.receivedFrom} · {file.pages} 页 · {file.sizeMB} MB · {file.receivedAt}
                    </p>
                  </button>
                  <div className="flex items-center justify-between pt-2 border-t border-[var(--ps-border)] text-[12px]">
                    <button
                      type="button"
                      onClick={() => promoteReadLaterToLibrary(file.id)}
                      className="inline-flex items-center gap-1 font-medium text-[var(--ps-accent)] hover:underline"
                    >
                      <FolderPlus className="w-3.5 h-3.5" />
                      转入书架
                    </button>
                    <button
                      type="button"
                      onClick={() => removeReadLaterFile(file.id)}
                      aria-label={`删除 ${file.fileName}`}
                      className="inline-flex items-center gap-1 text-[var(--ps-ink-muted)] hover:text-[var(--ps-danger)]"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      清理
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Split Temp Reading Workbench */}
      {activeFile && currentPage && (
        <section className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
          {/* Left: Local Temp PDF / Image Viewer */}
          <div className="lg:col-span-7 ps-card overflow-hidden">
            <div className="flex items-center justify-between gap-2 px-4 h-12 border-b border-[var(--ps-border)] bg-[var(--ps-bg-subtle)] text-[13px]">
              <span className="font-medium truncate">{activeFile.fileName}</span>
              <div className="flex items-center gap-1 shrink-0 tabular-nums">
                <button
                  type="button"
                  disabled={safePageIdx <= 0}
                  onClick={() => setPageIdx((p) => Math.max(0, p - 1))}
                  className="grid place-items-center w-7 h-7 rounded-md hover:bg-[var(--ps-surface)]"
                  aria-label="上一页"
                >
                  <ChevronLeft className="w-4 h-4" />
                </button>
                <span className="text-[12px]">
                  {currentPage.page} / {activeFile.samplePages.length}
                </span>
                <button
                  type="button"
                  disabled={safePageIdx >= activeFile.samplePages.length - 1}
                  onClick={() => setPageIdx((p) => Math.min(activeFile.samplePages.length - 1, p + 1))}
                  className="grid place-items-center w-7 h-7 rounded-md hover:bg-[var(--ps-surface)]"
                  aria-label="下一页"
                >
                  <ChevronRight className="w-4 h-4" />
                </button>
              </div>
            </div>

            <div className="p-6 sm:p-8 space-y-5 bg-[var(--ps-surface)]">
              <div className="space-y-3">
                <h3 className="font-display text-[20px] font-semibold">{currentPage.heading}</h3>
                <p className="text-[15px] leading-[1.8] text-[var(--ps-ink)]">{currentPage.body}</p>
              </div>

              {ephemeralResult && (
                <div className="p-3.5 rounded-[10px] bg-[var(--ps-accent-soft)] text-[13px] space-y-1">
                  <p className="font-medium text-[var(--ps-accent)]">临时译文结果（内存态 · 零落盘）</p>
                  <p className="text-[var(--ps-ink-secondary)] leading-[1.6]">{ephemeralResult}</p>
                </div>
              )}

              {/* Explicit Actions */}
              <div className="pt-4 border-t border-[var(--ps-border)] space-y-3">
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => setEphemeralConfirmOpen(true)}
                    className="inline-flex items-center gap-1.5 h-9 px-3.5 rounded-[9px] border border-[var(--ps-border-strong)] text-[13px] font-medium hover:border-[var(--ps-accent)] hover:text-[var(--ps-accent)]"
                  >
                    <Languages className="w-4 h-4" />
                    临时翻译当前选段（需披露）
                  </button>
                </div>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={excerptNote}
                    onChange={(e) => setExcerptNote(e.target.value)}
                    placeholder="可选：为「只存这一句」补充备注…"
                    className="flex-1 h-9 px-3 rounded-[9px] border border-[var(--ps-border-strong)] bg-[var(--ps-surface)] text-base sm:text-[13px]"
                  />
                  <button
                    type="button"
                    onClick={handleSaveExcerpt}
                    className="inline-flex items-center gap-1.5 h-9 px-3.5 rounded-[9px] bg-[var(--ps-accent)] text-[var(--ps-accent-ink)] text-[13px] font-medium shrink-0"
                  >
                    <BookmarkPlus className="w-4 h-4" />
                    只存这一句
                  </button>
                </div>
              </div>
            </div>
          </div>

          {/* Right: Local-only Lookup + Action Checklist */}
          <div className="lg:col-span-5 space-y-5">
            <section className="ps-card p-5 space-y-4">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-[15px] font-semibold">对照本机旧资料</h3>
                <select
                  value={scopeFolderId}
                  onChange={(e) => setScopeFolderId(e.target.value)}
                  aria-label="本机对照范围"
                  className="h-8 px-2 rounded-lg border border-[var(--ps-border)] bg-[var(--ps-surface)] text-[12px]"
                >
                  <option value="all">全部本机库</option>
                  {folders.map((f) => (
                    <option key={f.id} value={f.id}>
                      {f.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="flex items-center gap-2 h-10 px-3 rounded-[10px] border border-[var(--ps-border-strong)] bg-[var(--ps-bg)]">
                <Search className="w-4 h-4 text-[var(--ps-ink-muted)] shrink-0" />
                <input
                  type="text"
                  value={lookupQuery}
                  onChange={(e) => setLookupQuery(e.target.value)}
                  placeholder="输入关键词查询本机已存资料…"
                  className="flex-1 bg-transparent outline-none text-base sm:text-[13.5px]"
                />
              </div>
              <div className="space-y-2.5">
                {localHits.length === 0 ? (
                  <p className="text-[13px] text-[var(--ps-ink-muted)] py-3 text-center">
                    本机当前范围内没有命中记录。
                  </p>
                ) : (
                  localHits.map((hit) => (
                    <div key={hit.docId} className="p-3 rounded-[10px] bg-[var(--ps-bg-subtle)] space-y-1">
                      <p className="text-[13px] font-medium flex items-center justify-between gap-2">
                        <span className="truncate">{hit.title}</span>
                        <ArrowRight className="w-3.5 h-3.5 text-[var(--ps-accent)] shrink-0" />
                      </p>
                      <p className="text-[12px] text-[var(--ps-ink-secondary)] line-clamp-2 leading-[1.5]">
                        {hit.snippet}
                      </p>
                    </div>
                  ))
                )}
              </div>
            </section>

            {/* Action Checklist */}
            <section className="ps-card p-5 space-y-3.5">
              <h3 className="text-[15px] font-semibold">临时行动清单</h3>
              <div className="space-y-2">
                {checklist.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => toggleChecklistItem(item.id)}
                    className="w-full flex items-start gap-2.5 text-left py-1.5"
                  >
                    {item.done ? (
                      <CheckSquare className="w-4 h-4 text-[var(--ps-success)] shrink-0 mt-0.5" />
                    ) : (
                      <Square className="w-4 h-4 text-[var(--ps-ink-muted)] shrink-0 mt-0.5" />
                    )}
                    <div className="min-w-0">
                      <p className={cn('text-[13px] leading-[1.45]', item.done && 'line-through text-[var(--ps-ink-muted)]')}>
                        {item.text}
                      </p>
                      <p className="text-[11px] text-[var(--ps-ink-muted)] truncate mt-0.5">{item.origin}</p>
                    </div>
                  </button>
                ))}
              </div>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  addChecklistItem(newTaskDraft, activeFile.fileName);
                  setNewTaskDraft('');
                }}
                className="flex gap-2 pt-2 border-t border-[var(--ps-border)]"
              >
                <input
                  type="text"
                  value={newTaskDraft}
                  onChange={(e) => setNewTaskDraft(e.target.value)}
                  placeholder="补充一条待查问题或任务…"
                  className="flex-1 h-9 px-3 rounded-[9px] border border-[var(--ps-border-strong)] bg-[var(--ps-surface)] text-base sm:text-[13px]"
                />
                <button
                  type="submit"
                  disabled={!newTaskDraft.trim()}
                  className="h-9 px-3 rounded-[9px] bg-[var(--ps-bg-subtle)] text-[13px] font-medium hover:bg-[var(--ps-accent-soft)] hover:text-[var(--ps-accent)]"
                >
                  添加
                </button>
              </form>
            </section>
          </div>
        </section>
      )}

      {/* Explicit Disclosure Ephemeral Translation Dialog */}
      {ephemeralConfirmOpen && (
        <div className="fixed inset-0 z-50 grid place-items-center bg-black/45 p-4">
          <div className="w-full max-w-md p-6 rounded-[16px] bg-[var(--ps-surface-raised)] border border-[var(--ps-border-strong)] shadow-[var(--ps-shadow-lg)] space-y-4">
            <h3 className="font-display text-[19px] font-semibold">临时选区翻译 · 隐私显式披露</h3>
            <p className="text-[13.5px] text-[var(--ps-ink-secondary)] leading-[1.65]">
              本次操作仅将当前选中的段落文本发送至翻译接口，<strong>不会上传原 PDF 文件</strong>，译文结果仅保留在当前内存会话中，关闭即销毁且不写入个人库或向量索引。
            </p>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setEphemeralConfirmOpen(false)}
                className="h-9 px-4 rounded-[9px] text-[13px] text-[var(--ps-ink-secondary)] hover:bg-[var(--ps-bg-subtle)]"
              >
                取消
              </button>
              <button
                type="button"
                onClick={() => {
                  setEphemeralConfirmOpen(false);
                  setEphemeralResult(
                    'We evaluated on-device MiniLM hybrid retrieval and cloud reranking on 35 golden evaluation queries (including 8 negative cases). Top-1 hit rate improved to 86% with significantly fewer false positives.',
                  );
                  notify('临时选区翻译完成（零落盘内存态）');
                }}
                className="h-9 px-4 rounded-[9px] bg-[var(--ps-accent)] text-[var(--ps-accent-ink)] text-[13px] font-medium"
              >
                确认仅发送选段
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
