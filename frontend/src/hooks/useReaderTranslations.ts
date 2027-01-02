import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  deleteDocumentTranslations,
  fetchDocumentTranslations,
  translateDocumentBatch,
  type TargetLang,
  type TranslationItem,
} from '../api/translations';
import type { ReaderTranslationStatus } from '../components/ReaderTranslationBar';
import { isPassiveCloudBlocked } from '../lib/outboundPolicy';
import type { ReaderBlock } from '../lib/readerBlocks';
import type { OpenMode } from '../lib/readerRagLocalFirst';
import {
  buildDocTitleAnchorId,
  buildTranslationBatches,
  computeTranslationProgress,
  detectDominantDocumentLang,
  findMatchingSingleHeadingBlock,
  isSkippableForTargetLang,
  MAX_TRANSLATION_SEGMENT_CHARS,
  pickDefaultTargetLang,
  resolveBlockTranslationText,
  splitTranslationBlockSegments,
  type TranslationViewMode,
} from '../lib/progressiveTranslation';
import {
  clearDocumentTranslationCache,
  clearDocumentTranslationPendingDelete,
  flushPendingDocumentTranslationDeletes,
  isDocumentTranslationPendingDelete,
  listPendingDocumentTranslationDeletes,
  markDocumentTranslationPendingDelete,
  mergeDocumentTranslations,
  readDocumentTranslationCache,
} from '../offline/translationCache';
import { getOrCreateDeviceUUID } from '../utils/device';

export function useReaderTranslations({
  currentReadingDocumentId,
  parseStatus,
  readingBlocks,
  readingTitle,
  activeParagraphIndex,
  isTranslationFoldActive,
  effectiveOpenMode,
}: {
  currentReadingDocumentId: string | null;
  parseStatus?: string | null;
  readingBlocks: ReaderBlock[];
  readingTitle?: string;
  activeParagraphIndex: number;
  isTranslationFoldActive: boolean;
  effectiveOpenMode: OpenMode;
}) {
  const [translationViewMode, setTranslationViewMode] = useState<TranslationViewMode>('original');
  const [translationTargetLang, setTranslationTargetLang] = useState<TargetLang>('zh-CN');
  const [translationsByAnchor, setTranslationsByAnchor] = useState<Record<string, TranslationItem>>({});
  const [translationStatus, setTranslationStatus] = useState<ReaderTranslationStatus>('idle');
  const [translationError, setTranslationError] = useState<string | null>(null);
  const [translationRetryNonce, setTranslationRetryNonce] = useState(0);
  const [confirmedSameLangKey, setConfirmedSameLangKey] = useState<string | null>(null);
  const userPickedLangForDocRef = useRef<string | null>(null);
  const activeParagraphIndexRef = useRef(activeParagraphIndex);
  activeParagraphIndexRef.current = activeParagraphIndex;
  const translationAbortRef = useRef<AbortController | null>(null);
  const translationRunSeqRef = useRef(0);

  const detectedSourceLang = useMemo(
    () => detectDominantDocumentLang(readingBlocks),
    [readingBlocks],
  );
  const suggestedTargetLang = pickDefaultTargetLang(detectedSourceLang);
  const sameLangKey = currentReadingDocumentId ? `${currentReadingDocumentId}:${translationTargetLang}` : null;
  const isSameLanguageBlocked = Boolean(
    detectedSourceLang &&
      detectedSourceLang === translationTargetLang &&
      confirmedSameLangKey !== sameLangKey,
  );

  const translationProgress = useMemo(
    () => computeTranslationProgress(readingBlocks, translationsByAnchor, translationTargetLang, readingTitle),
    [readingBlocks, translationsByAnchor, translationTargetLang, readingTitle],
  );

  const translatedDocumentTitle = useMemo(() => {
    const trimmed = (readingTitle || '').trim();
    if (!trimmed || trimmed.length > MAX_TRANSLATION_SEGMENT_CHARS) {
      return null;
    }
    const matchingHeading = findMatchingSingleHeadingBlock(readingBlocks, trimmed);
    const raw = matchingHeading
      ? resolveBlockTranslationText(matchingHeading, translationsByAnchor, translationTargetLang)
      : (() => {
          if (isSkippableForTargetLang(trimmed, translationTargetLang)) return null;
          const item = translationsByAnchor[buildDocTitleAnchorId(trimmed)];
          return item && !item.skipped && item.translated_text?.trim() ? item.translated_text : null;
        })();
    if (!raw) return null;
    const cleaned = raw.trim().replace(/^#{1,6}\s+/, '').trim();
    return cleaned || null;
  }, [readingBlocks, readingTitle, translationTargetLang, translationsByAnchor]);

  const cancelActiveTranslation = useCallback(() => {
    translationRunSeqRef.current += 1;
    translationAbortRef.current?.abort();
    translationAbortRef.current = null;
  }, []);

  useEffect(() => {
    userPickedLangForDocRef.current = null;
    setConfirmedSameLangKey(null);
    setTranslationViewMode('original');
  }, [currentReadingDocumentId]);

  useEffect(() => {
    if (!currentReadingDocumentId) return;
    if (userPickedLangForDocRef.current === currentReadingDocumentId) return;
    if (translationViewMode !== 'original') return;
    setTranslationTargetLang(suggestedTargetLang);
  }, [currentReadingDocumentId, suggestedTargetLang, translationViewMode]);

  useEffect(() => {
    cancelActiveTranslation();
    setTranslationsByAnchor({});
    setTranslationStatus('idle');
    setTranslationError(null);
  }, [currentReadingDocumentId, translationTargetLang, cancelActiveTranslation]);

  useEffect(() => () => cancelActiveTranslation(), [cancelActiveTranslation]);

  useEffect(() => {
    if (
      translationViewMode === 'original' ||
      !isTranslationFoldActive ||
      effectiveOpenMode !== 'library' ||
      !currentReadingDocumentId ||
      (parseStatus && parseStatus !== 'ready') ||
      readingBlocks.length === 0
    ) {
      cancelActiveTranslation();
      return;
    }
    if (translationStatus === 'paused') {
      cancelActiveTranslation();
      return;
    }
    if (isSameLanguageBlocked) {
      cancelActiveTranslation();
      setTranslationStatus('confirm_same_lang');
      return;
    }

    const docId = currentReadingDocumentId;
    const lang = translationTargetLang;
    const seq = translationRunSeqRef.current + 1;
    translationRunSeqRef.current = seq;
    translationAbortRef.current?.abort();
    const controller = new AbortController();
    translationAbortRef.current = controller;

    const originalByAnchor = new Map<string, string>();
    const trimmedTitle = (readingTitle || '').trim();
    if (
      trimmedTitle &&
      trimmedTitle.length <= MAX_TRANSLATION_SEGMENT_CHARS &&
      !findMatchingSingleHeadingBlock(readingBlocks, trimmedTitle)
    ) {
      originalByAnchor.set(buildDocTitleAnchorId(trimmedTitle), trimmedTitle);
    }
    for (const block of readingBlocks) {
      originalByAnchor.set(block.id, block.markdown);
      for (const seg of splitTranslationBlockSegments(block, undefined, lang)) {
        originalByAnchor.set(seg.anchor_id, seg.text);
      }
    }

    const run = async () => {
      setTranslationError(null);
      setTranslationStatus('loading_cache');

      const deviceUuid = getOrCreateDeviceUUID();
      const pendingMarkedAt = listPendingDocumentTranslationDeletes(deviceUuid).find(
        (entry) => entry.docId === docId && entry.targetLang === lang,
      )?.markedAt;
      if (isDocumentTranslationPendingDelete(docId, lang, deviceUuid)) {
        try {
          await deleteDocumentTranslations(docId, lang);
          if (controller.signal.aborted || translationRunSeqRef.current !== seq) return;
          clearDocumentTranslationPendingDelete(docId, lang, deviceUuid, undefined, pendingMarkedAt);
        } catch {
          if (controller.signal.aborted || translationRunSeqRef.current !== seq) return;
          setTranslationError('云端旧译文尚未同步清除，请联网后重试。');
          setTranslationStatus('error');
          return;
        }
      }

      const merged: Record<string, TranslationItem> = {
        ...readDocumentTranslationCache(docId, lang, deviceUuid),
      };
      if (Object.keys(merged).length > 0 && translationRunSeqRef.current === seq) {
        setTranslationsByAnchor({ ...merged });
      }

      try {
        const remote = await fetchDocumentTranslations(docId, lang, { signal: controller.signal });
        if (controller.signal.aborted || translationRunSeqRef.current !== seq) return;
        if (remote.items.length > 0) {
          for (const item of remote.items) {
            merged[item.anchor_id] = item;
          }
          mergeDocumentTranslations(docId, lang, remote.items, { originalByAnchor, deviceUuid });
          setTranslationsByAnchor({ ...merged });
        }
      } catch {
        // Keep local cache and proceed to attempt batch translation if network allows.
      }

      if (controller.signal.aborted || translationRunSeqRef.current !== seq) return;
      const batches = buildTranslationBatches({
        blocks: readingBlocks,
        activeIndex: activeParagraphIndexRef.current,
        cachedAnchorIds: new Set(Object.keys(merged)),
        batchSize: 4,
        targetLang: lang,
        prioritizeHeadings: true,
        documentTitle: readingTitle,
      });

      if (batches.length === 0) {
        setTranslationStatus('completed');
        return;
      }

      setTranslationStatus('translating');
      for (const anchors of batches) {
        if (controller.signal.aborted || translationRunSeqRef.current !== seq) return;
        try {
          const res = await translateDocumentBatch(
            docId,
            { target_lang: lang, anchors },
            { signal: controller.signal },
          );
          if (controller.signal.aborted || translationRunSeqRef.current !== seq) return;
          for (const item of res.items) {
            merged[item.anchor_id] = item;
          }
          mergeDocumentTranslations(docId, lang, res.items, { originalByAnchor, deviceUuid });
          setTranslationsByAnchor({ ...merged });
        } catch (err) {
          if (controller.signal.aborted || translationRunSeqRef.current !== seq) return;
          const message = err instanceof Error ? err.message : '渐进翻译失败，已保留已译内容';
          setTranslationError(message);
          setTranslationStatus('error');
          return;
        }
      }

      if (!controller.signal.aborted && translationRunSeqRef.current === seq) {
        setTranslationStatus('completed');
      }
    };

    void run();
    return () => {
      controller.abort();
    };
  }, [
    translationViewMode,
    translationTargetLang,
    isTranslationFoldActive,
    effectiveOpenMode,
    currentReadingDocumentId,
    parseStatus,
    readingBlocks,
    readingTitle,
    translationStatus === 'paused',
    isSameLanguageBlocked,
    translationRetryNonce,
  ]);

  const selectTranslationTargetLang = useCallback(
    (nextLang: TargetLang) => {
      userPickedLangForDocRef.current = currentReadingDocumentId;
      setConfirmedSameLangKey(null);
      setTranslationError(null);
      setTranslationStatus('idle');
      setTranslationTargetLang(nextLang);
    },
    [currentReadingDocumentId],
  );

  const confirmSameLanguageTranslation = useCallback(() => {
    if (!currentReadingDocumentId) return;
    setConfirmedSameLangKey(`${currentReadingDocumentId}:${translationTargetLang}`);
    setTranslationError(null);
    setTranslationStatus('idle');
    setTranslationRetryNonce((n) => n + 1);
  }, [currentReadingDocumentId, translationTargetLang]);

  const handleToggleTranslationPause = useCallback(() => {
    setTranslationStatus((prev) => (prev === 'paused' ? 'idle' : 'paused'));
    setTranslationRetryNonce((n) => n + 1);
  }, []);

  const handleClearCurrentTranslations = useCallback(() => {
    if (!currentReadingDocumentId || effectiveOpenMode !== 'library') return;
    const docId = currentReadingDocumentId;
    const lang = translationTargetLang;
    const deviceUuid = getOrCreateDeviceUUID();
    cancelActiveTranslation();
    clearDocumentTranslationCache(docId, lang, deviceUuid);
    const markedAt = markDocumentTranslationPendingDelete(docId, lang, deviceUuid);
    setTranslationsByAnchor({});
    setTranslationError(null);
    setTranslationStatus('paused');
    void deleteDocumentTranslations(docId, lang)
      .then(() => {
        clearDocumentTranslationPendingDelete(docId, lang, deviceUuid, undefined, markedAt);
      })
      .catch(() => {
        if (currentReadingDocumentId === docId && translationTargetLang === lang) {
          setTranslationError('已清除本机译文，但云端删除失败；联网后将自动重试同步删除。');
        }
      });
  }, [currentReadingDocumentId, translationTargetLang, cancelActiveTranslation, effectiveOpenMode]);

  useEffect(() => {
    if (!currentReadingDocumentId) return;
    let active = true;
    const flush = () => {
      if (isPassiveCloudBlocked() || effectiveOpenMode !== 'library') return;
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
      const deviceUuid = getOrCreateDeviceUUID();
      void flushPendingDocumentTranslationDeletes(
        (docId, targetLang) => deleteDocumentTranslations(docId, targetLang),
        { deviceUuid, isOnline: true },
      ).then((stats) => {
        if (!active) return;
        if (stats.flushed > 0 && stats.failed === 0) {
          setTranslationError((prev) => (prev && prev.includes('云端删除失败') ? null : prev));
        }
      });
    };
    flush();
    window.addEventListener('online', flush);
    return () => {
      active = false;
      window.removeEventListener('online', flush);
    };
  }, [currentReadingDocumentId, effectiveOpenMode]);

  return {
    translationViewMode,
    setTranslationViewMode,
    translationTargetLang,
    setTranslationTargetLang,
    detectedSourceLang,
    suggestedTargetLang,
    selectTranslationTargetLang,
    confirmSameLanguageTranslation,
    translationsByAnchor,
    translatedDocumentTitle,
    translationStatus,
    setTranslationStatus,
    translationError,
    setTranslationError,
    setTranslationRetryNonce,
    translationProgress,
    handleToggleTranslationPause,
    handleClearCurrentTranslations,
  };
}
