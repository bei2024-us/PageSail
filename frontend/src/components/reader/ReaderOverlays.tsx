import { AnimatePresence, motion } from 'motion/react';
import { Compass, FileText, Headphones, Highlighter, Pause, PenLine, Play, X } from 'lucide-react';
import type { CSSProperties, Dispatch, SetStateAction } from 'react';
import type { Connection } from '../../offline/connections';
import { sheetMotion } from '../../lib/sheetMotion';
import { selectSkyWhisperHits } from '../../lib/readerTieredQa';
import { cn } from '../../lib/utils';
import { addReaderAnnotation, isReaderAnnotationLimitReached } from '../../offline/readerAnnotations';
import type { DocumentItem } from '../../types/document';
import type { RagInlineHit } from '../../types/rag';
import { MathRichText } from '../MathRichText';
import { RecallPicker } from '../RecallPicker';
import { SkyModeWhisperCard } from '../SkyModeWhisperCard';

export function ReaderOverlays({
  isDarkMode,
  currentReadingDocumentId,
  documents,
  pendingSelection,
  isRecallOpen,
  setRecallOpen,
  isNoteInputOpen,
  setIsNoteInputOpen,
  noteDraft,
  setNoteDraft,
  nearby,
  readingTextByParagraphId,
  resolveParagraphIndex,
  saveConnection,
  saveIdea,
  refreshAnnotations,
  clearPendingSelection,
  handleSaveHighlight,
  handleSaveNote,
  sourceJumpNotice,
  showSourceJumpNotice,
  isInsightOpen,
  currentInsight,
  closeInsight,
  insightAnchor,
  handleOpenRagSourceDoc,
  effectiveReadingMode,
  inspectorOpen,
  effectiveLayoutMode,
  ragHits,
  dismissedSkyKeys,
  setDismissedSkyKeys,
  readerTitleByDocId,
  currentAudioKind,
  isPlaying,
  currentTime,
  togglePlay,
  podcastModalOpen,
  dismissPodcastModal,
  podcastModalTitle,
  podcastModalMessage,
  podcastModalCanGenerate,
  isClientPodcast,
  podcastDescription,
  checkingPodcast,
  isPodcastLoading,
  onOpenPodcastStudio,
  handleConfirmGeneratePodcast,
}: {
  isDarkMode: boolean;
  currentReadingDocumentId: string | null;
  documents: DocumentItem[];
  pendingSelection: { paragraphId: string; text: string } | null;
  isRecallOpen: boolean;
  setRecallOpen: (open: boolean) => void;
  isNoteInputOpen: boolean;
  setIsNoteInputOpen: (open: boolean) => void;
  noteDraft: string;
  setNoteDraft: (value: string) => void;
  nearby: ((text: string) => Connection[]) | null;
  readingTextByParagraphId: Map<string, string>;
  resolveParagraphIndex: (paragraphId: string | null) => number;
  saveConnection: (id: string, question: string, hit: Connection, selection?: string) => boolean;
  saveIdea: (paragraphId: string, question: string, idea: string, selectedText?: string) => boolean;
  refreshAnnotations: () => void;
  clearPendingSelection: () => void;
  handleSaveHighlight: () => void;
  handleSaveNote: () => void;
  sourceJumpNotice: string | null;
  showSourceJumpNotice: (message: string) => void;
  isInsightOpen: boolean;
  currentInsight: { text: string; citations: { id: string; title: string; docId?: string; content?: string }[] } | null;
  closeInsight: () => void;
  insightAnchor: DOMRect | null;
  handleOpenRagSourceDoc: (docId: string, snippet: string | null | undefined) => Promise<void>;
  effectiveReadingMode: string;
  inspectorOpen: boolean;
  effectiveLayoutMode: string;
  ragHits: RagInlineHit[];
  dismissedSkyKeys: Set<string>;
  setDismissedSkyKeys: Dispatch<SetStateAction<Set<string>>>;
  readerTitleByDocId: Map<string, string>;
  currentAudioKind: string | null;
  isPlaying: boolean;
  currentTime: number;
  togglePlay: () => void;
  podcastModalOpen: boolean;
  dismissPodcastModal: () => void;
  podcastModalTitle: string;
  podcastModalMessage: string;
  podcastModalCanGenerate: boolean;
  isClientPodcast: boolean;
  podcastDescription: string;
  checkingPodcast: boolean;
  isPodcastLoading: boolean;
  onOpenPodcastStudio: () => void;
  handleConfirmGeneratePodcast: () => Promise<void>;
}) {
  return (
    <>
      <AnimatePresence>
        {pendingSelection && (
          <motion.div
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 20 }}
            className={cn(
              'fixed bottom-24 left-5 right-5 z-[58] mx-auto max-h-[65dvh] overflow-y-auto max-w-[456px] rounded-[20px] border p-3 font-sans shadow-[0_16px_48px_rgba(0,0,0,0.18)] backdrop-blur-2xl',
              isDarkMode ? 'bg-[#1B1D22]/92 text-gray-100 border-[#5C6683]/28' : 'bg-white/95 text-gray-800 border-[#A9B5C8]/40',
            )}
          >
            <div className="flex items-start gap-2">
              <p className={cn('min-w-0 flex-1 truncate text-xs leading-5', isDarkMode ? 'text-gray-300' : 'text-gray-600')}>
                「{pendingSelection.text}」
              </p>
              <button
                type="button"
                aria-label="取消选区"
                onClick={clearPendingSelection}
                className={cn('shrink-0 rounded-full p-1 transition-colors', isDarkMode ? 'hover:bg-white/10 text-gray-400' : 'hover:bg-black/5 text-gray-500')}
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
            {isRecallOpen && currentReadingDocumentId ? (
              <RecallPicker
                nearby={nearby}
                onConnect={(question, hit) => {
                  const ok = saveConnection(pendingSelection.paragraphId, question, hit, pendingSelection.text);
                  if (ok) clearPendingSelection();
                  return ok;
                }}
                key={pendingSelection.paragraphId + pendingSelection.text}
                onQuestion={(question) => {
                  const saved = addReaderAnnotation({
                    kind: 'qa_excerpt',
                    docId: currentReadingDocumentId,
                    paragraphId: pendingSelection.paragraphId,
                    paragraphIndex: resolveParagraphIndex(pendingSelection.paragraphId),
                    paragraphPreview: readingTextByParagraphId.get(pendingSelection.paragraphId),
                    selectedText: pendingSelection.text,
                    question,
                    note: '待补原文',
                  });
                  if (!saved) return showSourceJumpNotice('问题保存失败，请检查批注数量和本机空间');
                  refreshAnnotations();
                  clearPendingSelection();
                  showSourceJumpNotice('已记下问题，可在书架的联想记录中补充原文');
                }}
                onIdea={(question, idea) => saveIdea(pendingSelection.paragraphId, question || pendingSelection.text, idea, pendingSelection.text)}
                documents={documents}
                docId={currentReadingDocumentId}
                text={pendingSelection.text}
                onSave={(question, source) => {
                  const saved = addReaderAnnotation({
                    kind: 'recall',
                    docId: currentReadingDocumentId,
                    paragraphId: pendingSelection.paragraphId,
                    paragraphIndex: resolveParagraphIndex(pendingSelection.paragraphId),
                    paragraphPreview: readingTextByParagraphId.get(pendingSelection.paragraphId),
                    selectedText: pendingSelection.text,
                    question,
                    sourceDocId: source.docId,
                    sourceTitle: source.title,
                    note: source.excerpt,
                  });
                  if (!saved) {
                    showSourceJumpNotice(
                      isReaderAnnotationLimitReached(currentReadingDocumentId)
                        ? '本文批注已满' : '联想保存失败，请检查本机存储空间',
                    );
                    return;
                  }
                  refreshAnnotations();
                  clearPendingSelection();
                  showSourceJumpNotice('联想已保存在原段落下方');
                }}
              />
            ) : isNoteInputOpen ? (
              <div className="mt-2 flex items-center gap-2">
                <input
                  autoFocus
                  value={noteDraft}
                  onChange={(event) => setNoteDraft(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') handleSaveNote();
                  }}
                  placeholder="一句话笔记（仅保存在本机）"
                  className={cn(
                    'h-9 min-w-0 flex-1 rounded-xl border px-3 text-base sm:text-sm outline-none',
                    isDarkMode
                      ? 'border-white/10 bg-black/20 text-gray-200 placeholder:text-gray-600'
                      : 'border-[#C7D2E2] bg-white text-gray-800 placeholder:text-gray-400',
                  )}
                />
                <button
                  type="button"
                  onClick={handleSaveNote}
                  disabled={!noteDraft.trim()}
                  className="ps-btn-primary h-9 shrink-0 px-3 text-xs"
                >
                  保存
                </button>
              </div>
            ) : (
              <div className="mt-2 flex items-center gap-2">
                <button type="button" onClick={() => setRecallOpen(true)} className="ps-btn-primary h-9 flex-1 text-xs">
                  联想
                </button>
                <button
                  type="button"
                  onClick={handleSaveHighlight}
                  className="ps-btn-secondary h-9 flex-1 text-xs"
                  style={{ color: 'var(--ps-warm-ink)', backgroundColor: 'var(--ps-warm-soft)' }}
                >
                  <Highlighter className="h-3.5 w-3.5" />
                  高亮
                </button>
                <button type="button" onClick={() => setIsNoteInputOpen(true)} className="ps-btn-secondary h-9 flex-1 text-xs">
                  <PenLine className="h-3.5 w-3.5" />
                  一句话笔记
                </button>
              </div>
            )}
          </motion.div>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {sourceJumpNotice && (
          <motion.div
            initial={{ opacity: 0, y: 16 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 16 }}
            className={cn(
              'fixed bottom-24 left-1/2 z-[90] -translate-x-1/2 rounded-full border px-4 py-2 text-xs font-medium shadow-[0_12px_32px_rgba(0,0,0,0.18)] backdrop-blur-xl',
              isDarkMode ? 'border-white/12 bg-[#1C1C1E]/92 text-gray-200' : 'border-black/8 bg-white/95 text-gray-700',
            )}
          >
            {sourceJumpNotice}
          </motion.div>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {isInsightOpen && currentInsight && (
          <>
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.15 }}
              onClick={closeInsight}
              className="fixed inset-0 bg-black/20 z-[60]"
            />
            <motion.div
              {...sheetMotion(matchMedia('(min-width: 1000px) and (orientation: landscape)').matches)}
              style={insightAnchor ? ({ '--insight-left': `${insightAnchor.right + 12}px`, '--insight-top': `${insightAnchor.top}px` } as CSSProperties) : undefined}
              className={`reader-insight fixed bottom-0 left-0 right-0 max-w-[480px] mx-auto h-[55vh] backdrop-blur-2xl rounded-t-[32px] z-[61] shadow-[0_-10px_40px_rgba(0,0,0,0.08)] flex flex-col font-sans border transition-colors duration-700 ${isDarkMode ? 'bg-[#1C1C1E]/90 border-gray-800' : 'bg-white/90 border-white/50'}`}
            >
              <div className="flex justify-center pt-4 pb-2">
                <div className={`w-12 h-1.5 rounded-full ${isDarkMode ? 'bg-gray-600' : 'bg-gray-300/80'}`} />
              </div>
              <div className="px-6 py-4 flex-1 overflow-y-auto hide-scrollbar">
                <div className="flex items-center gap-2 mb-5">
                  <Compass className="w-4 h-4" style={{ color: 'var(--ps-accent)' }} />
                  <h3 className="text-xs font-semibold uppercase tracking-[0.16em]" style={{ color: 'var(--ps-accent)' }}>
                    关联洞察
                  </h3>
                </div>
                <div className={`leading-[1.7] text-[15px] mb-8 transition-colors duration-700 ${isDarkMode ? 'text-gray-300' : 'text-gray-700'}`}>
                  <MathRichText text={currentInsight.text} />
                </div>
                <div className={`mt-auto pt-5 border-t transition-colors duration-700 ${isDarkMode ? 'border-gray-800' : 'border-gray-200/60'}`}>
                  <h4 className={`text-[11px] font-bold mb-3 uppercase tracking-widest ${isDarkMode ? 'text-gray-500' : 'text-gray-400'}`}>溯源参考</h4>
                  <div className="flex flex-wrap gap-2">
                    {currentInsight.citations.map((citation) => (
                      <button
                        key={citation.id}
                        onClick={() => {
                          if (citation.docId) {
                            void handleOpenRagSourceDoc(citation.docId, citation.content);
                          } else {
                            showSourceJumpNotice('该来源未携带文档信息，无法打开');
                          }
                        }}
                        className={`flex items-center gap-1.5 px-3.5 py-2 rounded-full text-[13px] font-medium shadow-sm border transition-all ${isDarkMode ? 'bg-gray-800/60 hover:bg-gray-800 text-gray-300 border-gray-700' : 'bg-white/60 hover:bg-white text-gray-700 border-gray-100'}`}
                      >
                        <FileText className={`w-3.5 h-3.5 ${isDarkMode ? 'text-gray-500' : 'text-gray-400'}`} />
                        {citation.title}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            </motion.div>
          </>
        )}
      </AnimatePresence>

      {effectiveReadingMode === 'sky' && !inspectorOpen && effectiveLayoutMode !== 'original_pdf' && (
        <SkyModeWhisperCard
          hits={selectSkyWhisperHits(ragHits, dismissedSkyKeys, 2, currentReadingDocumentId ?? undefined)}
          titleByDocId={readerTitleByDocId}
          isDarkMode={isDarkMode}
          placement={effectiveLayoutMode === 'split' ? 'left' : 'right'}
          onOpenHit={(hit) => void handleOpenRagSourceDoc(hit.doc_id, hit.content)}
          onDismissHit={(key) =>
            setDismissedSkyKeys((prev) => {
              const next = new Set(prev);
              next.add(key);
              return next;
            })
          }
        />
      )}

      <AnimatePresence>
        {currentAudioKind === 'document' && (isPlaying || currentTime > 0) && (
          <motion.div
            initial={{ opacity: 0, y: 20, scale: 0.9 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 20, scale: 0.9 }}
            className="fixed bottom-8 right-6 z-40"
          >
            <div
              className={cn(
                'flex items-center gap-3 px-4 py-2.5 rounded-full cursor-pointer backdrop-blur-xl shadow-[0_8px_24px_rgba(0,0,0,0.12)] border transition-colors duration-700',
                isDarkMode ? 'bg-[#2C2C2E]/80 border-gray-700/50' : 'bg-white/80 border-gray-200/50',
              )}
              onClick={() => togglePlay()}
            >
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  togglePlay();
                }}
                className={cn(
                  'w-7 h-7 rounded-full flex items-center justify-center transition-colors',
                  isDarkMode ? 'bg-white text-black' : 'bg-black text-white',
                )}
              >
                {isPlaying ? <Pause className="w-3 h-3 fill-current" /> : <Play className="w-3 h-3 fill-current ml-0.5" />}
              </button>
              <div className="flex items-center gap-1 h-4">
                {[...Array(4)].map((_, i) => (
                  <motion.div
                    key={i}
                    animate={{ height: isPlaying ? ['20%', '100%', '20%'] : '20%' }}
                    transition={{ duration: 0.8, repeat: Infinity, delay: i * 0.15, ease: 'easeInOut' }}
                    className={cn('w-0.5 rounded-full', isDarkMode ? 'bg-gray-300' : 'bg-gray-600')}
                  />
                ))}
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {podcastModalOpen && (
          <>
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={dismissPodcastModal}
              className="fixed inset-0 bg-black/35 z-[70] backdrop-blur-[2px]"
            />
            <motion.div
              initial={{ opacity: 0, y: 24, scale: 0.96 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 16, scale: 0.96 }}
              transition={{ type: 'spring', stiffness: 220, damping: 24 }}
              className="podcast-confirm fixed left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 z-[71] w-[88%] max-w-[420px] rounded-2xl border p-6 shadow-2xl"
              style={{
                backgroundColor: 'var(--ps-surface-raised)',
                borderColor: 'var(--ps-border-strong)',
                color: 'var(--ps-ink)',
              }}
            >
              <div className="relative">
                <div className="mb-3 flex items-center gap-2" style={{ color: 'var(--ps-accent)' }}>
                  <Headphones className="h-4 w-4" />
                  <span className="text-[11px] tracking-[0.16em] uppercase font-semibold">伴读播客</span>
                </div>
                <h3 className="font-display text-lg font-semibold" style={{ color: 'var(--ps-ink)' }}>
                  {podcastModalTitle}
                </h3>
                <p className="mt-2.5 text-sm leading-7" style={{ color: 'var(--ps-ink-secondary)' }}>
                  {isClientPodcast && podcastModalCanGenerate && podcastModalTitle !== '生成请求失败' ? podcastDescription : podcastModalMessage}
                </p>
                <div className="mt-6 flex flex-wrap items-center justify-end gap-2">
                  <button onClick={dismissPodcastModal} className="ps-btn-secondary min-h-11 sm:min-h-9 px-4 text-sm">
                    {checkingPodcast || podcastModalCanGenerate ? '取消' : '我知道了'}
                  </button>
                  {podcastModalCanGenerate && currentReadingDocumentId && !isClientPodcast && (
                    <button
                      type="button"
                      onClick={() => {
                        dismissPodcastModal();
                        onOpenPodcastStudio();
                      }}
                      className="ps-btn-secondary min-h-11 sm:min-h-9 px-4 text-sm"
                    >
                      自定义编排
                    </button>
                  )}
                  {podcastModalCanGenerate && (
                    <button
                      onClick={() => void handleConfirmGeneratePodcast()}
                      disabled={isPodcastLoading}
                      className="ps-btn-primary min-h-11 sm:min-h-9 px-4 text-sm"
                    >
                      {isPodcastLoading ? '生成中…' : '立即生成'}
                    </button>
                  )}
                </div>
              </div>
            </motion.div>
          </>
        )}
      </AnimatePresence>
    </>
  );
}
