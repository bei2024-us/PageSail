import {
  ArrowUpRight,
  Languages,
  Send,
  Sparkles,
  ThumbsDown,
  ThumbsUp,
  Trash2,
  Type,
  X,
} from 'lucide-react';
import { useState } from 'react';
import { usePrototypeStore } from '../../store/usePrototypeStore';
import type { InspectorTab, QaDepth, QaScope, TranslationMode } from '../../types/models';
import { cn } from '../../utils/cn';
import { MathText } from '../common/MathText';

const SCOPE_OPTIONS: { id: QaScope; label: string }[] = [
  { id: 'document', label: '仅当前文档' },
  { id: 'folder', label: '当前文件夹' },
  { id: 'library', label: '全部个人库' },
  { id: 'general', label: '通用补充' },
];

const DEPTH_OPTIONS: { id: QaDepth; label: string }[] = [
  { id: 'quick', label: '速答' },
  { id: 'guided', label: '精讲' },
  { id: 'deep', label: '深度溯源' },
];

export function ReaderStudyInspector() {
  const {
    inspectorOpen,
    setInspectorOpen,
    inspectorTab,
    setInspectorTab,
    ragClues,
    setClueFeedback,
    openDocument,
    readingMode,
    setReadingMode,
    qaScope,
    setQaScope,
    qaDepth,
    setQaDepth,
    qaMessages,
    qaStreaming,
    askQuestion,
    clearQaMessages,
    translationMode,
    setTranslationMode,
    targetLang,
    setTargetLang,
    readerFontSize,
    setReaderFontSize,
    readerSerifBody,
    setReaderSerifBody,
    activeDoc,
    setDocumentPurpose,
    annotations,
    removeAnnotation,
    notify,
  } = usePrototypeStore();

  const [questionDraft, setQuestionDraft] = useState('');
  const [translating, setTranslating] = useState(false);

  if (!inspectorOpen) return null;

  const docAnnotations = annotations.filter((a) => a.docId === activeDoc.id);

  const handleAsk = (e: React.FormEvent) => {
    e.preventDefault();
    if (!questionDraft.trim()) return;
    askQuestion(questionDraft);
    setQuestionDraft('');
  };

  const triggerBatchTranslate = () => {
    setTranslating(true);
    window.setTimeout(() => {
      setTranslating(false);
      setTranslationMode('bilingual');
      notify('已完成当前文档按节异步翻译（原型模拟）');
    }, 850);
  };

  return (
    <>
      {/* Mobile backdrop */}
      <button
        type="button"
        aria-label="关闭研读面板"
        onClick={() => setInspectorOpen(false)}
        className="lg:hidden fixed inset-0 z-40 bg-black/35"
      />
      <aside
        aria-label="研读辅助抽屉"
        className="fixed inset-x-0 bottom-0 h-[76dvh] lg:static lg:h-[calc(100dvh-56px)] lg:w-[376px] lg:sticky lg:top-14 z-50 flex flex-col shrink-0 bg-[var(--ps-surface)] border-t lg:border-t-0 lg:border-l border-[var(--ps-border)] rounded-t-[20px] lg:rounded-none overflow-hidden"
      >
        {/* Header & Unified 3 Tabs */}
        <div className="px-4 pt-3 pb-2.5 border-b border-[var(--ps-border)] space-y-2.5">
          <div className="flex items-center justify-between">
            <h2 className="text-[14.5px] font-semibold">研读辅助</h2>
            <button
              type="button"
              onClick={() => setInspectorOpen(false)}
              aria-label="收起研读辅助"
              className="grid place-items-center w-8 h-8 rounded-lg text-[var(--ps-ink-muted)] hover:bg-[var(--ps-bg-subtle)] hover:text-[var(--ps-ink)]"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
          <div className="grid grid-cols-3 gap-1 p-1 rounded-[10px] bg-[var(--ps-bg-subtle)]">
            {(
              [
                ['clues', '思跃联想'],
                ['qa', 'AI 问答'],
                ['tools', '译文与工具'],
              ] as [InspectorTab, string][]
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => setInspectorTab(id)}
                className={cn(
                  'h-8 rounded-[7px] text-[12.5px] font-medium transition-colors whitespace-nowrap',
                  inspectorTab === id
                    ? 'bg-[var(--ps-surface)] text-[var(--ps-accent)] shadow-[var(--ps-shadow-sm)]'
                    : 'text-[var(--ps-ink-secondary)] hover:text-[var(--ps-ink)]',
                )}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-4 space-y-4 text-[13.5px]">
          {inspectorTab === 'clues' && (
            <>
              <div className="flex items-center justify-between gap-2 px-3 py-2.5 rounded-[10px] bg-[var(--ps-bg-subtle)] text-[12.5px]">
                <span className="text-[var(--ps-ink-secondary)]">
                  {readingMode === 'sky' ? '思跃模式已开启 · 按需联想' : '沉浸模式 · 零被动云端外发'}
                </span>
                <button
                  type="button"
                  onClick={() => setReadingMode(readingMode === 'sky' ? 'immersive' : 'sky')}
                  className="text-[var(--ps-accent)] font-medium shrink-0"
                >
                  {readingMode === 'sky' ? '切回沉浸' : '开启思跃'}
                </button>
              </div>

              <div className="space-y-3">
                {ragClues.map((clue) => (
                  <article
                    key={clue.id}
                    className="p-3.5 rounded-[12px] border border-[var(--ps-border)] bg-[var(--ps-surface-raised)] space-y-2.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span
                        className={cn(
                          'text-[11px] font-medium px-2 py-0.5 rounded-full whitespace-nowrap',
                          clue.channel === 'local_minilm'
                            ? 'bg-[var(--ps-success-soft)] text-[var(--ps-success)]'
                            : 'bg-[var(--ps-accent-soft)] text-[var(--ps-accent)]',
                        )}
                      >
                        {clue.channel === 'local_minilm' ? '本地 MiniLM' : '云端语义'} · {Math.round(clue.score * 100)}%
                      </span>
                      <button
                        type="button"
                        onClick={() => openDocument(clue.sourceDocId, clue.targetParagraphId)}
                        className="inline-flex items-center gap-0.5 text-[12px] font-medium text-[var(--ps-accent)] hover:underline"
                      >
                        <span>跳至原文</span>
                        <ArrowUpRight className="w-3.5 h-3.5" />
                      </button>
                    </div>
                    <p className="text-[13px] font-medium text-[var(--ps-ink)]">{clue.sourceDocTitle}</p>
                    <p className="text-[13px] text-[var(--ps-ink-secondary)] leading-[1.7] overflow-x-auto">
                      <MathText text={clue.excerpt} inline />
                    </p>
                    <div className="flex items-center justify-between gap-2 pt-2 border-t border-[var(--ps-border)] text-[11.5px] text-[var(--ps-ink-muted)]">
                      <span className="truncate">{clue.provenance}</span>
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() => setClueFeedback(clue.id, 'helpful')}
                          aria-label="标记为有帮助"
                          className={cn(
                            'grid place-items-center w-7 h-7 rounded-md transition-colors',
                            clue.feedback === 'helpful'
                              ? 'bg-[var(--ps-success-soft)] text-[var(--ps-success)]'
                              : 'hover:bg-[var(--ps-bg-subtle)]',
                          )}
                        >
                          <ThumbsUp className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setClueFeedback(clue.id, 'inaccurate')}
                          aria-label="标记为不准确"
                          className={cn(
                            'grid place-items-center w-7 h-7 rounded-md transition-colors',
                            clue.feedback === 'inaccurate'
                              ? 'bg-[var(--ps-danger-soft)] text-[var(--ps-danger)]'
                              : 'hover:bg-[var(--ps-bg-subtle)]',
                          )}
                        >
                          <ThumbsDown className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  </article>
                ))}
              </div>
            </>
          )}

          {inspectorTab === 'qa' && (
            <div className="flex flex-col h-full min-h-[380px] gap-3">
              {/* 4-tier Scope & 3-tier Depth */}
              <div className="space-y-2.5 pb-3 border-b border-[var(--ps-border)]">
                <div className="space-y-1.5">
                  <span className="text-[11.5px] font-medium text-[var(--ps-ink-muted)]">检索范围（4 档）</span>
                  <div className="flex flex-wrap gap-1.5">
                    {SCOPE_OPTIONS.map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setQaScope(opt.id)}
                        className={cn(
                          'h-7 px-2.5 rounded-full text-[11.5px] font-medium border transition-colors',
                          qaScope === opt.id
                            ? 'border-[var(--ps-accent)] bg-[var(--ps-accent-soft)] text-[var(--ps-accent)]'
                            : 'border-[var(--ps-border)] text-[var(--ps-ink-secondary)] hover:border-[var(--ps-border-strong)]',
                        )}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <span className="text-[11.5px] font-medium text-[var(--ps-ink-muted)]">回答深度（3 档）</span>
                    {qaMessages.length > 0 && (
                      <button
                        type="button"
                        onClick={clearQaMessages}
                        className="text-[11.5px] text-[var(--ps-ink-muted)] hover:text-[var(--ps-danger)]"
                      >
                        清空
                      </button>
                    )}
                  </div>
                  <div className="grid grid-cols-3 gap-1 p-0.5 rounded-lg bg-[var(--ps-bg-subtle)]">
                    {DEPTH_OPTIONS.map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setQaDepth(opt.id)}
                        className={cn(
                          'h-7 rounded-md text-[12px] font-medium transition-colors',
                          qaDepth === opt.id
                            ? 'bg-[var(--ps-surface)] text-[var(--ps-ink)] shadow-[var(--ps-shadow-sm)]'
                            : 'text-[var(--ps-ink-muted)]',
                        )}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              {/* Conversation list */}
              <div className="flex-1 overflow-y-auto space-y-3 pr-0.5">
                {qaMessages.map((msg) => (
                  <div
                    key={msg.id}
                    className={cn(
                      'p-3 rounded-[12px] text-[13px] leading-[1.6]',
                      msg.role === 'user'
                        ? 'bg-[var(--ps-accent-soft)] text-[var(--ps-ink)] ml-6'
                        : 'bg-[var(--ps-bg-subtle)] text-[var(--ps-ink)] mr-2 space-y-2',
                    )}
                  >
                    <MathText text={msg.content} />
                    {msg.citations && msg.citations.length > 0 && (
                      <div className="pt-2 border-t border-[var(--ps-border)] space-y-1.5">
                        {msg.citations.map((cit, i) => (
                          <button
                            key={i}
                            type="button"
                            onClick={() => openDocument(cit.docId, cit.paragraphId)}
                            className="w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-[var(--ps-surface)] border border-[var(--ps-border)] text-left text-[11.5px] hover:border-[var(--ps-accent)]"
                          >
                            <span className="truncate text-[var(--ps-ink-secondary)]">
                              引用：{cit.docTitle} {cit.pageIndex ? `· P${cit.pageIndex}` : ''}
                            </span>
                            <ArrowUpRight className="w-3 h-3 text-[var(--ps-accent)] shrink-0" />
                          </button>
                        ))}
                      </div>
                    )}
                    {msg.providerLabel && (
                      <p className="text-[11px] text-[var(--ps-ink-muted)] flex items-center gap-1">
                        <Sparkles className="w-3 h-3" />
                        {msg.providerLabel}
                      </p>
                    )}
                  </div>
                ))}
                {qaStreaming && (
                  <div className="p-3 rounded-[12px] bg-[var(--ps-bg-subtle)] text-[12.5px] text-[var(--ps-ink-muted)]">
                    正在检索证据并生成回答…
                  </div>
                )}
              </div>

              {/* Input */}
              <form onSubmit={handleAsk} className="pt-2 border-t border-[var(--ps-border)] flex gap-2">
                <input
                  type="text"
                  value={questionDraft}
                  onChange={(e) => setQuestionDraft(e.target.value)}
                  placeholder="追问当前段落或跨文档证据…"
                  className="flex-1 h-10 px-3 rounded-[10px] border border-[var(--ps-border-strong)] bg-[var(--ps-surface)] text-base sm:text-[13px]"
                />
                <button
                  type="submit"
                  disabled={!questionDraft.trim() || qaStreaming}
                  aria-label="发送问题"
                  className="grid place-items-center w-10 h-10 rounded-[10px] bg-[var(--ps-accent)] text-[var(--ps-accent-ink)] shrink-0"
                >
                  <Send className="w-4 h-4" />
                </button>
              </form>
            </div>
          )}

          {inspectorTab === 'tools' && (
            <div className="space-y-5">
              {/* Progressive Async Translation */}
              <section className="space-y-2.5">
                <h3 className="flex items-center gap-1.5 text-[13px] font-semibold">
                  <Languages className="w-4 h-4 text-[var(--ps-accent)]" />
                  渐进多语翻译
                </h3>
                <div className="grid grid-cols-3 gap-1 p-1 rounded-[10px] bg-[var(--ps-bg-subtle)]">
                  {(
                    [
                      ['source', '原文'],
                      ['translated', '译文'],
                      ['bilingual', '双语对照'],
                    ] as [TranslationMode, string][]
                  ).map(([id, label]) => (
                    <button
                      key={id}
                      type="button"
                      onClick={() => setTranslationMode(id)}
                      className={cn(
                        'h-7.5 rounded-[7px] text-[12px] font-medium',
                        translationMode === id
                          ? 'bg-[var(--ps-surface)] text-[var(--ps-accent)] shadow-[var(--ps-shadow-sm)]'
                          : 'text-[var(--ps-ink-secondary)]',
                      )}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <div className="flex items-center gap-2">
                  <select
                    value={targetLang}
                    onChange={(e) => setTargetLang(e.target.value as 'zh-CN' | 'en' | 'ja')}
                    aria-label="目标语言"
                    className="h-9 px-2.5 rounded-[9px] border border-[var(--ps-border)] bg-[var(--ps-surface)] text-[13px] flex-1"
                  >
                    <option value="zh-CN">简体中文</option>
                    <option value="en">English</option>
                    <option value="ja">日本語</option>
                  </select>
                  <button
                    type="button"
                    onClick={triggerBatchTranslate}
                    disabled={translating}
                    className="h-9 px-3 rounded-[9px] bg-[var(--ps-accent)] text-[var(--ps-accent-ink)] text-[12.5px] font-medium whitespace-nowrap"
                  >
                    {translating ? '翻译中…' : '按节翻译'}
                  </button>
                </div>
                <p className="text-[11.5px] text-[var(--ps-ink-muted)]">
                  始终保留单份权威原文向量，译文仅作阅读展示与字面层检索。
                </p>
              </section>

              {/* Typography & Purpose */}
              <section className="pt-4 border-t border-[var(--ps-border)] space-y-3">
                <h3 className="flex items-center gap-1.5 text-[13px] font-semibold">
                  <Type className="w-4 h-4 text-[var(--ps-accent)]" />
                  排版与资料用途
                </h3>
                <div className="flex items-center justify-between">
                  <span className="text-[12.5px] text-[var(--ps-ink-secondary)]">正文字号</span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setReaderFontSize(Math.max(14, readerFontSize - 1))}
                      className="w-8 h-8 rounded-lg border border-[var(--ps-border)]"
                    >
                      A-
                    </button>
                    <span className="w-9 text-center tabular-nums text-[12.5px]">{readerFontSize}</span>
                    <button
                      type="button"
                      onClick={() => setReaderFontSize(Math.min(22, readerFontSize + 1))}
                      className="w-8 h-8 rounded-lg border border-[var(--ps-border)]"
                    >
                      A+
                    </button>
                  </div>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-[12.5px] text-[var(--ps-ink-secondary)]">正文字体</span>
                  <div className="flex gap-1 p-0.5 rounded-lg bg-[var(--ps-bg-subtle)]">
                    <button
                      type="button"
                      onClick={() => setReaderSerifBody(false)}
                      className={cn(
                        'h-7 px-2.5 rounded-md text-[12px]',
                        !readerSerifBody && 'bg-[var(--ps-surface)] font-medium shadow-[var(--ps-shadow-sm)]',
                      )}
                    >
                      无衬线
                    </button>
                    <button
                      type="button"
                      onClick={() => setReaderSerifBody(true)}
                      className={cn(
                        'h-7 px-2.5 rounded-md text-[12px] font-display',
                        readerSerifBody && 'bg-[var(--ps-surface)] font-medium shadow-[var(--ps-shadow-sm)]',
                      )}
                    >
                      衬线书卷
                    </button>
                  </div>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-[12.5px] text-[var(--ps-ink-secondary)]">资料用途</span>
                  <div className="flex gap-1 p-0.5 rounded-lg bg-[var(--ps-bg-subtle)]">
                    {(['study', 'record'] as const).map((p) => (
                      <button
                        key={p}
                        type="button"
                        onClick={() => setDocumentPurpose(activeDoc.id, p)}
                        className={cn(
                          'h-7 px-2.5 rounded-md text-[12px]',
                          activeDoc.purpose === p && 'bg-[var(--ps-surface)] text-[var(--ps-accent)] font-medium shadow-[var(--ps-shadow-sm)]',
                        )}
                      >
                        {p === 'study' ? '学习主材料' : '参考记录'}
                      </button>
                    ))}
                  </div>
                </div>
              </section>

              {/* Local Notes */}
              <section className="pt-4 border-t border-[var(--ps-border)] space-y-2.5">
                <h3 className="text-[13px] font-semibold">本机摘录笔记（{docAnnotations.length}）</h3>
                {docAnnotations.length === 0 ? (
                  <p className="text-[12.5px] text-[var(--ps-ink-muted)]">
                    在正文中点击段落快捷按钮即可添加本机划线笔记。
                  </p>
                ) : (
                  <div className="space-y-2">
                    {docAnnotations.map((a) => (
                      <div key={a.id} className="p-3 rounded-[10px] bg-[var(--ps-bg-subtle)] space-y-1.5">
                        <p className="text-[12.5px] text-[var(--ps-ink)]">{a.quote}</p>
                        {a.note && <p className="text-[12px] text-[var(--ps-ink-secondary)]">{a.note}</p>}
                        <div className="flex items-center justify-between text-[11px] text-[var(--ps-ink-muted)]">
                          <span>{a.createdAt}</span>
                          <button
                            type="button"
                            onClick={() => removeAnnotation(a.id)}
                            aria-label="删除笔记"
                            className="hover:text-[var(--ps-danger)]"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </section>
            </div>
          )}
        </div>
      </aside>
    </>
  );
}
