import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Connection } from '../offline/connections';
import {
  addReaderAnnotation,
  isReaderAnnotationLimitReached,
  removeReaderAnnotation,
  type ReaderAnnotation,
} from '../offline/readerAnnotations';
import type { ReaderQaHistoryItem } from '../types/readerQa';

export function useReaderAnnotations({
  currentReadingDocumentId,
  readingBlocksLength,
  readingParagraphs,
  annotations,
  readingTextByParagraphId,
  activeParagraphId,
  activeParagraphText,
  resolveParagraphIndex,
  resolveStoredParagraphId,
  refreshAnnotations,
  showSourceJumpNotice,
}: {
  currentReadingDocumentId: string | null;
  readingBlocksLength: number;
  readingParagraphs: string[];
  annotations: ReaderAnnotation[];
  readingTextByParagraphId: Map<string, string>;
  activeParagraphId: string | null;
  activeParagraphText: string;
  resolveParagraphIndex: (paragraphId: string | null) => number;
  resolveStoredParagraphId: (item: ReaderAnnotation) => string | null;
  refreshAnnotations: () => void;
  showSourceJumpNotice: (message: string) => void;
}) {
  const [pendingSelection, setPendingSelection] = useState<{
    paragraphId: string;
    text: string;
  } | null>(null);
  const [isRecallOpen, setRecallOpen] = useState(false);
  const [isNoteInputOpen, setIsNoteInputOpen] = useState(false);
  const [noteDraft, setNoteDraft] = useState('');

  useEffect(() => {
    setRecallOpen(false);
    setPendingSelection(null);
    setIsNoteInputOpen(false);
    setNoteDraft('');
  }, [currentReadingDocumentId]);

  const saveConnection = (id: string, question: string, hit: Connection, selection?: string) => {
    if (!currentReadingDocumentId) return false;
    const preview = readingTextByParagraphId.get(id) || '';
    const saved = addReaderAnnotation({
      kind: 'recall',
      docId: currentReadingDocumentId,
      paragraphId: id,
      paragraphIndex: resolveParagraphIndex(id),
      paragraphPreview: preview,
      selectedText: selection || preview.slice(0, 65),
      question,
      note: hit.excerpt,
      sourceDocId: hit.docId,
      sourceTitle: hit.title,
      via: hit.via ? hit.reason + ' · ' + hit.via.title : undefined,
    });
    if (saved) {
      refreshAnnotations();
      showSourceJumpNotice('已连接两篇资料。展开问题，去原文看看另一端。');
    }
    return Boolean(saved);
  };

  const misalignedAnnotationCount = useMemo(() => {
    if (readingBlocksLength === 0) return 0;
    return annotations.filter((item) => !resolveStoredParagraphId(item)).length;
  }, [annotations, readingBlocksLength, readingParagraphs]);

  const misalignNoticeDocRef = useRef<string | null>(null);
  useEffect(() => {
    if (!currentReadingDocumentId || readingBlocksLength === 0) return;
    if (
      misalignedAnnotationCount > 0 &&
      misalignNoticeDocRef.current !== currentReadingDocumentId
    ) {
      misalignNoticeDocRef.current = currentReadingDocumentId;
      showSourceJumpNotice(`原文可能已变化，${misalignedAnnotationCount} 条批注位置可能错位`);
    }
  }, [currentReadingDocumentId, misalignedAnnotationCount, readingBlocksLength, showSourceJumpNotice]);

  const handleReaderTextSelection = () => {
    window.setTimeout(() => {
      const selection = window.getSelection();
      if (!selection || selection.isCollapsed) return;
      const text = selection.toString().replace(/\s+/g, ' ').trim();
      if (text.length < 2) return;
      const anchorNode = selection.anchorNode;
      const element =
        anchorNode instanceof Element ? anchorNode : anchorNode?.parentElement || null;
      const paragraphId = element
        ?.closest('[data-rag-paragraph]')
        ?.getAttribute('data-rag-paragraph');
      if (!paragraphId) return;
      setRecallOpen(false);
      setPendingSelection({ paragraphId, text: text.slice(0, 300) });
      setIsNoteInputOpen(false);
      setNoteDraft('');
    }, 0);
  };

  const clearPendingSelection = () => {
    setRecallOpen(false);
    setPendingSelection(null);
    setIsNoteInputOpen(false);
    setNoteDraft('');
    window.getSelection()?.removeAllRanges();
  };

  const handleSaveHighlight = () => {
    if (!pendingSelection || !currentReadingDocumentId) return;
    const created = addReaderAnnotation({
      docId: currentReadingDocumentId,
      paragraphId: pendingSelection.paragraphId,
      paragraphIndex: resolveParagraphIndex(pendingSelection.paragraphId),
      paragraphPreview: readingTextByParagraphId.get(pendingSelection.paragraphId) || pendingSelection.text,
      kind: 'highlight',
      selectedText: pendingSelection.text,
    });
    clearPendingSelection();
    if (created) {
      refreshAnnotations();
      showSourceJumpNotice('已保存高亮（仅本机）');
    } else if (isReaderAnnotationLimitReached(currentReadingDocumentId)) {
      showSourceJumpNotice('已达本文批注上限（200 条），高亮未能保存');
    } else {
      showSourceJumpNotice('本机存储已满，高亮未能保存');
    }
  };

  const handleSaveNote = () => {
    if (!pendingSelection || !currentReadingDocumentId || !noteDraft.trim()) return;
    const created = addReaderAnnotation({
      docId: currentReadingDocumentId,
      paragraphId: pendingSelection.paragraphId,
      paragraphIndex: resolveParagraphIndex(pendingSelection.paragraphId),
      paragraphPreview: readingTextByParagraphId.get(pendingSelection.paragraphId) || pendingSelection.text,
      kind: 'note',
      selectedText: pendingSelection.text,
      note: noteDraft,
    });
    clearPendingSelection();
    if (created) {
      refreshAnnotations();
      showSourceJumpNotice('已保存笔记（仅本机）');
    } else if (isReaderAnnotationLimitReached(currentReadingDocumentId)) {
      showSourceJumpNotice('已达本文批注上限（200 条），笔记未能保存');
    } else {
      showSourceJumpNotice('本机存储已满，笔记未能保存');
    }
  };

  const saveIdea = (paragraphId: string, question: string, idea: string, selectedText?: string) => {
    if (!currentReadingDocumentId) return false;
    const saved = addReaderAnnotation({
      docId: currentReadingDocumentId,
      paragraphId,
      paragraphIndex: resolveParagraphIndex(paragraphId),
      paragraphPreview: readingTextByParagraphId.get(paragraphId),
      kind: 'qa_excerpt',
      selectedText,
      question: (import.meta.env.VITE_READER_LAB === 'true'
        ? '本地对照 · ' : 'AI 探索 · 待查证 · ') + question,
      note: idea,
    });
    if (saved) refreshAnnotations();
    return Boolean(saved);
  };

  const handleSaveQaExcerpt = (item: ReaderQaHistoryItem) => {
    if (!currentReadingDocumentId || !item.answer.trim()) return;
    const anchoredParagraphId =
      item.ragContext && item.ragContext.documentId === currentReadingDocumentId
        ? item.ragContext.paragraphId
        : activeParagraphId;
    const created = addReaderAnnotation({
      docId: currentReadingDocumentId,
      paragraphId: anchoredParagraphId,
      paragraphIndex: resolveParagraphIndex(anchoredParagraphId),
      paragraphPreview:
        (anchoredParagraphId && readingTextByParagraphId.get(anchoredParagraphId)) ||
        item.ragContext?.paragraphPreview ||
        activeParagraphText,
      kind: 'qa_excerpt',
      question: item.question,
      note: item.answer,
    });
    if (created) {
      refreshAnnotations();
      showSourceJumpNotice('已把问答摘录保存到对应段落（仅本机）');
    } else if (isReaderAnnotationLimitReached(currentReadingDocumentId)) {
      showSourceJumpNotice('已达本文批注上限（200 条），摘录未能保存');
    } else {
      showSourceJumpNotice('本机存储已满，摘录未能保存');
    }
  };

  const handleRemoveAnnotation = useCallback((annotationId: string) => {
    removeReaderAnnotation(annotationId);
    refreshAnnotations();
  }, [refreshAnnotations]);

  return {
    pendingSelection,
    setPendingSelection,
    isRecallOpen,
    setRecallOpen,
    isNoteInputOpen,
    setIsNoteInputOpen,
    noteDraft,
    setNoteDraft,
    saveConnection,
    handleReaderTextSelection,
    clearPendingSelection,
    handleSaveHighlight,
    handleSaveNote,
    saveIdea,
    handleSaveQaExcerpt,
    handleRemoveAnnotation,
  };
}
