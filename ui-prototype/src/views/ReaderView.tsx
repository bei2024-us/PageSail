import {
  AlertTriangle,
  ArrowRight,
  BookmarkPlus,
  Languages,
  MessageSquareText,
  Pause,
  Play,
  Search,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { MathText } from '../components/common/MathText';
import { ReaderDualPaneView } from '../components/reader/ReaderDualPaneView';
import { ReaderHandwrittenView } from '../components/reader/ReaderHandwrittenView';
import { ReaderStructureRail } from '../components/reader/ReaderStructureRail';
import { ReaderStudyInspector } from '../components/reader/ReaderStudyInspector';
import { ReaderTopBar } from '../components/reader/ReaderTopBar';
import { usePrototypeStore } from '../store/usePrototypeStore';
import { cn } from '../utils/cn';

export function ReaderView() {
  const {
    activeDoc,
    readerViewMode,
    setReaderViewMode,
    textFoldLevel,
    setTextFoldLevel,
    translationMode,
    readerFontSize,
    readerSerifBody,
    readingMode,
    wormholeTargetId,
    clearWormholeTarget,
    addAnnotation,
    setInspectorOpen,
    setInspectorTab,
    setOverlay,
    ragClues,
  } = usePrototypeStore();

  const [voicePlaying, setVoicePlaying] = useState(false);
  const [noteParagraphId, setNoteParagraphId] = useState<string | null>(null);
  const [noteDraft, setNoteDraft] = useState('');

  useEffect(() => {
    if (!wormholeTargetId) return;
    const t = window.setTimeout(() => clearWormholeTarget(), 2700);
    return () => window.clearTimeout(t);
  }, [wormholeTargetId, clearWormholeTarget]);

  const visibleParagraphs =
    textFoldLevel === 'L2'
      ? activeDoc.paragraphs.filter((p) => p.isKeySentence || p.isDifficult)
      : activeDoc.paragraphs;

  const handleSaveParaNote = (paraId: string, quote: string) => {
    addAnnotation({
      docId: activeDoc.id,
      docTitle: activeDoc.title,
      paragraphId: paraId,
      quote: quote.slice(0, 96),
      note: noteDraft.trim(),
    });
    setNoteDraft('');
    setNoteParagraphId(null);
  };

  return (
    <div className="min-h-dvh flex flex-col bg-[var(--ps-bg)]">
      <ReaderTopBar />

      {readerViewMode === 'dual-pane' ? (
        <ReaderDualPaneView />
      ) : readerViewMode === 'handwritten' ? (
        <ReaderHandwrittenView />
      ) : (
        <div className="flex-1 flex min-w-0">
          <ReaderStructureRail />

          {/* Clean Reading Canvas */}
          <article className="flex-1 min-w-0 px-5 sm:px-8 lg:px-12 py-8 lg:py-12">
            <div className="ps-reader-measure space-y-7">
              {/* Mobile TextFold & View quick row */}
              <div className="flex md:hidden flex-wrap items-center gap-2 pb-2">
                {(['L1', 'L2', 'L3'] as const).map((lvl) => (
                  <button
                    key={lvl}
                    type="button"
                    onClick={() => setTextFoldLevel(lvl)}
                    className={cn(
                      'h-8 px-3 rounded-full text-[12px] font-medium border',
                      textFoldLevel === lvl
                        ? 'border-[var(--ps-accent)] bg-[var(--ps-accent-soft)] text-[var(--ps-accent)]'
                        : 'border-[var(--ps-border)] text-[var(--ps-ink-secondary)]',
                    )}
                  >
                    {lvl === 'L1' ? 'L1 地图' : lvl === 'L2' ? 'L2 主干' : 'L3 原文'}
                  </button>
                ))}
                {activeDoc.hasPdfDualPane && (
                  <button
                    type="button"
                    onClick={() => setReaderViewMode('dual-pane')}
                    className="h-8 px-3 rounded-full text-[12px] border border-[var(--ps-border)] text-[var(--ps-ink-secondary)]"
                  >
                    双栏原页
                  </button>
                )}
              </div>

              {/* Document Title Block */}
              <header className="space-y-3 pb-6 border-b border-[var(--ps-border)]">
                <h1 className="font-display text-[26px] sm:text-[32px] font-semibold leading-[1.24] tracking-[-0.02em] text-[var(--ps-ink)]">
                  <MathText text={activeDoc.title} inline />
                </h1>
                <p className="text-[15px] text-[var(--ps-ink-secondary)] leading-[1.6] text-pretty">
                  {activeDoc.subtitle}
                </p>
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[12.5px] text-[var(--ps-ink-muted)] tabular-nums pt-1">
                  <span>{activeDoc.sourceLabel}</span>
                  <span>{activeDoc.purpose === 'study' ? '学习主材料' : '参考记录'}</span>
                  <span>{activeDoc.wordCount} 字 · 约 {activeDoc.readingMinutes} 分钟</span>
                  <span>{activeDoc.ragStatus === 'ready' ? `${activeDoc.vectorChunks} 段已建索引` : '待人工核验入库'}</span>
                </div>
              </header>

              {/* Low-Indexability Gate Banner */}
              {activeDoc.indexability !== 'green' && (
                <div className="flex items-start justify-between gap-3 px-4 py-3.5 rounded-[12px] bg-[var(--ps-warn-soft)] text-[var(--ps-warn)] text-[13.5px]">
                  <div className="flex items-start gap-2.5">
                    <AlertTriangle className="w-4 h-4 shrink-0 mt-1" />
                    <p className="leading-[1.55]">{activeDoc.indexabilityReason}</p>
                  </div>
                  {activeDoc.handwrittenCard && (
                    <button
                      type="button"
                      onClick={() => setReaderViewMode('handwritten')}
                      className="shrink-0 font-medium underline whitespace-nowrap"
                    >
                      去核验
                    </button>
                  )}
                </div>
              )}

              {/* Voice Note Audio Card */}
              {activeDoc.voiceNote && (
                <section className="ps-card p-4 sm:p-5 space-y-3">
                  <div className="flex items-center justify-between gap-3">
                    <div className="flex items-center gap-3 min-w-0">
                      <button
                        type="button"
                        onClick={() => setVoicePlaying((v) => !v)}
                        aria-label={voicePlaying ? '暂停语音速记' : '播放语音速记'}
                        className="grid place-items-center w-10 h-10 rounded-full bg-[var(--ps-accent)] text-[var(--ps-accent-ink)] shrink-0"
                      >
                        {voicePlaying ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4 ml-0.5" />}
                      </button>
                      <div className="min-w-0">
                        <p className="text-[14px] font-medium">原始语音速记 · 2:48</p>
                        <p className="text-[12px] text-[var(--ps-ink-muted)] tabular-nums">{activeDoc.voiceNote.recordedAt}</p>
                      </div>
                    </div>
                  </div>
                  <div className="flex items-end gap-[3px] h-10 px-1">
                    {activeDoc.voiceNote.waveform.map((h, i) => (
                      <span
                        key={i}
                        className={cn(
                          'flex-1 rounded-full transition-colors',
                          voicePlaying && i < 16 ? 'bg-[var(--ps-accent)] ps-wave-bar' : 'bg-[var(--ps-border-strong)]',
                        )}
                        style={{ height: `${Math.max(16, h)}%`, animationDelay: `${(i % 6) * 0.08}s` }}
                      />
                    ))}
                  </div>
                  <p className="text-[13px] text-[var(--ps-ink-secondary)] leading-[1.6] pt-2 border-t border-[var(--ps-border)]">
                    <strong>摘要：</strong>{activeDoc.voiceNote.summary}
                  </p>
                </section>
              )}

              {/* L1 Study Map View */}
              {textFoldLevel === 'L1' ? (
                <section className="space-y-6">
                  <div className="ps-card p-5 sm:p-6 space-y-3">
                    <h2 className="font-display text-[20px] font-semibold">全局导读地图</h2>
                    <p className="text-[15px] leading-[1.7] text-[var(--ps-ink-secondary)]">
                      {activeDoc.studyMapSummary.overview}
                    </p>
                    <div className="flex flex-wrap gap-2 pt-2">
                      {activeDoc.studyMapSummary.keyConcepts.map((c) => (
                        <span
                          key={c}
                          className="px-3 py-1 rounded-full text-[12.5px] font-medium bg-[var(--ps-accent-soft)] text-[var(--ps-accent)]"
                        >
                          {c}
                        </span>
                      ))}
                    </div>
                  </div>

                  {activeDoc.studyMapSummary.hardPoints.length > 0 && (
                    <div className="space-y-3">
                      <h3 className="text-[16px] font-semibold">重点难点定位</h3>
                      {activeDoc.studyMapSummary.hardPoints.map((hp) => (
                        <button
                          key={hp.paragraphId}
                          type="button"
                          onClick={() => {
                            setTextFoldLevel('L3');
                            window.setTimeout(() => {
                              document.getElementById(`para-${hp.paragraphId}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
                            }, 80);
                          }}
                          className="w-full ps-card p-4 flex items-center justify-between gap-4 text-left hover:border-[var(--ps-accent)] transition-colors"
                        >
                          <div className="space-y-1">
                            <p className="text-[15px] font-medium text-[var(--ps-ink)]">{hp.title}</p>
                            <p className="text-[13.5px] text-[var(--ps-ink-secondary)] leading-[1.55]">{hp.note}</p>
                          </div>
                          <ArrowRight className="w-4 h-4 text-[var(--ps-accent)] shrink-0" />
                        </button>
                      ))}
                    </div>
                  )}
                </section>
              ) : (
                /* L2 Key Sentences / L3 Full Original */
                <div className="space-y-7">
                  {textFoldLevel === 'L2' && (
                    <p className="text-[12.5px] text-[var(--ps-ink-muted)] px-3 py-2 rounded-lg bg-[var(--ps-bg-subtle)]">
                      当前为 L2 主干视图，仅呈现核心关键句与难点段落；切换左侧 L3 可展开完整原文。
                    </p>
                  )}

                  {visibleParagraphs.map((para) => {
                    const isWormhole = wormholeTargetId === para.id;
                    const showSource = translationMode !== 'translated';
                    const showTranslation = translationMode !== 'source' && Boolean(para.translation);

                    return (
                      <section
                        key={para.id}
                        id={`para-${para.id}`}
                        className={cn(
                          'group relative space-y-2.5 p-2 -mx-2 rounded-[10px] transition-colors',
                          isWormhole && 'ps-wormhole-hit',
                        )}
                      >
                        {para.heading && (
                          <h2
                            className={cn(
                              'font-display font-semibold text-[var(--ps-ink)] pt-3',
                              para.level === 3 ? 'text-[18px]' : 'text-[22px]',
                            )}
                          >
                            {para.heading}
                          </h2>
                        )}

                        {showSource && (
                          <p
                            style={{ fontSize: `${readerFontSize}px` }}
                            className={cn(
                              'leading-[1.82] text-[var(--ps-ink)]',
                              readerSerifBody && 'font-display',
                            )}
                          >
                            <MathText text={para.text} />
                          </p>
                        )}

                        {showTranslation && (
                          <p className="text-[14.5px] leading-[1.72] text-[var(--ps-ink-secondary)] pt-2 border-t border-dashed border-[var(--ps-border-strong)]">
                            <span className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--ps-accent)] mr-2">
                              <Languages className="w-3 h-3" />译文
                            </span>
                            <MathText text={para.translation ?? ''} />
                          </p>
                        )}

                        {para.figureCaption && (
                          <p className="text-[12.5px] text-[var(--ps-ink-muted)] pt-1">{para.figureCaption}</p>
                        )}

                        {para.isDifficult && para.difficultyNote && (
                          <p className="text-[12.5px] text-[var(--ps-warm-ink)] bg-[var(--ps-warm-soft)] px-3 py-2 rounded-lg">
                            提示：{para.difficultyNote}
                          </p>
                        )}

                        {/* Hover/Focus discrete paragraph actions */}
                        <div className="opacity-0 group-hover:opacity-100 focus-within:opacity-100 flex flex-wrap items-center gap-1 pt-1 transition-opacity text-[12px]">
                          <button
                            type="button"
                            onClick={() => {
                              setNoteParagraphId(noteParagraphId === para.id ? null : para.id);
                              setNoteDraft('');
                            }}
                            className="inline-flex items-center gap-1 h-7 px-2 rounded-md text-[var(--ps-ink-muted)] hover:bg-[var(--ps-bg-subtle)] hover:text-[var(--ps-ink)]"
                          >
                            <BookmarkPlus className="w-3.5 h-3.5" /> 记一句
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setInspectorTab('qa');
                              setInspectorOpen(true);
                            }}
                            className="inline-flex items-center gap-1 h-7 px-2 rounded-md text-[var(--ps-ink-muted)] hover:bg-[var(--ps-bg-subtle)] hover:text-[var(--ps-accent)]"
                          >
                            <MessageSquareText className="w-3.5 h-3.5" /> 问这段
                          </button>
                          <button
                            type="button"
                            onClick={() => setOverlay('quickLookupText', para.text.slice(0, 80))}
                            className="inline-flex items-center gap-1 h-7 px-2 rounded-md text-[var(--ps-ink-muted)] hover:bg-[var(--ps-bg-subtle)] hover:text-[var(--ps-accent)]"
                          >
                            <Search className="w-3.5 h-3.5" /> 查旧库
                          </button>
                        </div>

                        {noteParagraphId === para.id && (
                          <div className="flex items-center gap-2 pt-1">
                            <input
                              autoFocus
                              type="text"
                              value={noteDraft}
                              onChange={(e) => setNoteDraft(e.target.value)}
                              placeholder="写一句本机笔记…"
                              className="flex-1 h-9 px-3 rounded-lg border border-[var(--ps-border-strong)] bg-[var(--ps-surface)] text-base sm:text-[13px]"
                            />
                            <button
                              type="button"
                              onClick={() => handleSaveParaNote(para.id, para.text)}
                              className="h-9 px-3 rounded-lg bg-[var(--ps-accent)] text-[var(--ps-accent-ink)] text-[12.5px] font-medium"
                            >
                              保存
                            </button>
                          </div>
                        )}
                      </section>
                    );
                  })}

                  {/* Non-intrusive Sky Mode Whisper Cue (inline at bottom of reading column, never covering prose) */}
                  {readingMode === 'sky' && ragClues[0] && (
                    <button
                      type="button"
                      onClick={() => {
                        setInspectorTab('clues');
                        setInspectorOpen(true);
                      }}
                      className="w-full p-4 rounded-[12px] bg-[var(--ps-accent-soft)] flex items-center justify-between gap-4 text-left hover:opacity-95 transition-opacity"
                    >
                      <div className="min-w-0 space-y-1">
                        <p className="text-[12.5px] font-semibold text-[var(--ps-accent)]">
                          思跃模式发现 {ragClues.length} 条相关旧资料线索
                        </p>
                        <p className="text-[13px] text-[var(--ps-ink-secondary)] truncate">
                          《{ragClues[0].sourceDocTitle}》· {ragClues[0].reason}
                        </p>
                      </div>
                      <ArrowRight className="w-4 h-4 text-[var(--ps-accent)] shrink-0" />
                    </button>
                  )}
                </div>
              )}
            </div>
          </article>

          <ReaderStudyInspector />
        </div>
      )}
    </div>
  );
}
