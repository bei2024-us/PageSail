import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  fetchStudyGuide,
  generateParagraphFolds,
  generateStudyGuide,
  type StudyGuideItem,
} from '../api/studyGuides';
import {
  mergeParagraphFoldsForBlocks,
  toParagraphFoldLevel,
  type FoldReaderBlock,
  type ParagraphFoldLevel,
  type TextFoldLevel,
} from '../lib/textFold';

type UseReaderTextFoldParams = {
  docId: string | undefined;
  blocks: FoldReaderBlock[];
  /** Passive cache fetch allowed (non-immersive library mode). */
  allowPassiveFetch: boolean;
  /** Explicit user-initiated fold view fetch & AI generation allowed (library mode, ready doc). */
  allowManualFetch: boolean;
  shortcutsEnabled?: boolean;
};

const SHORTCUT_LEVEL_MAP: Record<string, TextFoldLevel> = {
  '1': 'l1_map',
  '2': 'l2_takeaway',
  '3': 'l3_brief',
  '4': 'l4_full',
};

const isEditableTarget = (target: EventTarget | null): boolean => {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName.toLowerCase();
  if (tag === 'input' || tag === 'textarea' || tag === 'select') return true;
  if (target.isContentEditable) return true;
  return Boolean(target.closest('[contenteditable="true"]'));
};

const hasVisibleDialog = (): boolean => {
  if (typeof document === 'undefined') return false;
  const nodes = document.querySelectorAll('dialog[open], [role="dialog"][aria-modal="true"]');
  for (const node of nodes) {
    if (node instanceof HTMLElement && node.getClientRects().length > 0) {
      return true;
    }
  }
  return false;
};

export function useReaderTextFold({
  docId,
  blocks,
  allowPassiveFetch,
  allowManualFetch,
  shortcutsEnabled = true,
}: UseReaderTextFoldParams) {
  const [textFoldLevel, setTextFoldLevelState] = useState<TextFoldLevel>('l4_full');
  const [paragraphFoldOverrides, setParagraphFoldOverrides] = useState<
    Record<string, ParagraphFoldLevel>
  >({});
  const [studyGuide, setStudyGuide] = useState<StudyGuideItem | null>(null);
  const [loadingGuide, setLoadingGuide] = useState(false);
  const [generatingMap, setGeneratingMap] = useState(false);
  const [generatingFolds, setGeneratingFolds] = useState(false);
  const [foldError, setFoldError] = useState<string | null>(null);
  const [userOpenedFoldView, setUserOpenedFoldView] = useState(false);

  // Independent sequence counters per operation + doc generation token prevent stuck spinners.
  const docGenRef = useRef(0);
  const fetchSeqRef = useRef(0);
  const mapSeqRef = useRef(0);
  const foldsSeqRef = useRef(0);
  const loadedDocIdRef = useRef<string | null>(null);
  const fetchedForDocRef = useRef<string | null>(null);
  const textFoldLevelRef = useRef<TextFoldLevel>(textFoldLevel);
  textFoldLevelRef.current = textFoldLevel;

  useEffect(() => {
    const normalizedDocId = docId || null;
    if (loadedDocIdRef.current !== normalizedDocId) {
      loadedDocIdRef.current = normalizedDocId;
      fetchedForDocRef.current = null;
      docGenRef.current += 1;
      fetchSeqRef.current += 1;
      mapSeqRef.current += 1;
      foldsSeqRef.current += 1;
      setTextFoldLevelState('l4_full');
      setParagraphFoldOverrides({});
      setStudyGuide(null);
      setFoldError(null);
      setGeneratingMap(false);
      setGeneratingFolds(false);
      setLoadingGuide(false);
      setUserOpenedFoldView(false);
    }
  }, [docId]);

  const shouldFetchCache =
    Boolean(docId) &&
    ((allowPassiveFetch) || (allowManualFetch && userOpenedFoldView)) &&
    fetchedForDocRef.current !== docId;

  useEffect(() => {
    if (!shouldFetchCache || !docId) {
      return;
    }
    const requestedDocId = docId;
    const docGen = docGenRef.current;
    const seq = ++fetchSeqRef.current;
    const controller = new AbortController();
    setLoadingGuide(true);

    fetchStudyGuide(requestedDocId, { signal: controller.signal })
      .then((res) => {
        if (!controller.signal.aborted && docGenRef.current === docGen && fetchSeqRef.current === seq) {
          fetchedForDocRef.current = requestedDocId;
          setStudyGuide(res);
        }
      })
      .catch(() => {
        // Only mark settled when NOT aborted (so React StrictMode remounts cleanly retry).
        if (!controller.signal.aborted && docGenRef.current === docGen && fetchSeqRef.current === seq) {
          fetchedForDocRef.current = requestedDocId;
        }
      })
      .finally(() => {
        if (!controller.signal.aborted && docGenRef.current === docGen && fetchSeqRef.current === seq) {
          setLoadingGuide(false);
        }
      });

    return () => {
      controller.abort();
      if (docGenRef.current === docGen && fetchSeqRef.current === seq) {
        setLoadingGuide(false);
      }
    };
  }, [docId, shouldFetchCache]);

  const setGlobalFoldLevel = useCallback((next: TextFoldLevel) => {
    setTextFoldLevelState(next);
    setParagraphFoldOverrides({});
    if (next !== 'l4_full') {
      setUserOpenedFoldView(true);
    }
  }, []);

  const setParagraphFoldLevel = useCallback((blockId: string, next: ParagraphFoldLevel) => {
    if (next !== 'l4_full') {
      setUserOpenedFoldView(true);
    }
    const globalParagraphLevel = toParagraphFoldLevel(textFoldLevelRef.current);
    setParagraphFoldOverrides((prev) => {
      if (next === globalParagraphLevel) {
        if (!(blockId in prev)) return prev;
        const copy = { ...prev };
        delete copy[blockId];
        return copy;
      }
      if (prev[blockId] === next) return prev;
      return { ...prev, [blockId]: next };
    });
  }, []);

  const expandParagraphToFull = useCallback((blockId: string) => {
    if (!blockId) return;
    setParagraphFoldOverrides((prev) => {
      if (textFoldLevelRef.current === 'l4_full') {
        if (!(blockId in prev)) return prev;
        const copy = { ...prev };
        delete copy[blockId];
        return copy;
      }
      if (prev[blockId] === 'l4_full') return prev;
      return { ...prev, [blockId]: 'l4_full' };
    });
  }, []);

  const resetParagraphOverrides = useCallback(() => {
    setParagraphFoldOverrides({});
  }, []);

  const triggerStudyMapGenerate = useCallback(
    async (useAi: boolean) => {
      if (!docId || !allowManualFetch) return;
      const requestedDocId = docId;
      const docGen = docGenRef.current;
      const seq = ++mapSeqRef.current;
      setGeneratingMap(true);
      setFoldError(null);
      try {
        const created = await generateStudyGuide(requestedDocId, {
          useAi,
          forceRegenerate: true,
        });
        if (docGenRef.current === docGen && mapSeqRef.current === seq) {
          fetchedForDocRef.current = requestedDocId;
          setStudyGuide((prev) =>
            prev
              ? {
                  ...created,
                  paragraph_folds:
                    created.paragraph_folds && created.paragraph_folds.length > 0
                      ? created.paragraph_folds
                      : prev.paragraph_folds,
                }
              : created,
          );
        }
      } catch (err) {
        if (docGenRef.current === docGen && mapSeqRef.current === seq) {
          setFoldError(err instanceof Error ? err.message : '生成导读失败，已保留本地骨架');
        }
      } finally {
        if (docGenRef.current === docGen && mapSeqRef.current === seq) {
          setGeneratingMap(false);
        }
      }
    },
    [docId, allowManualFetch],
  );

  const triggerAiFoldAnalysis = useCallback(
    async (forceRegenerate = false) => {
      if (!docId || !allowManualFetch) return;
      const requestedDocId = docId;
      const docGen = docGenRef.current;
      const seq = ++foldsSeqRef.current;
      setGeneratingFolds(true);
      setFoldError(null);
      try {
        const updated = await generateParagraphFolds(requestedDocId, {
          forceRegenerate,
        });
        if (docGenRef.current === docGen && foldsSeqRef.current === seq) {
          fetchedForDocRef.current = requestedDocId;
          setStudyGuide(updated);
        }
      } catch (err) {
        if (docGenRef.current === docGen && foldsSeqRef.current === seq) {
          setFoldError(err instanceof Error ? err.message : 'AI 语义缩放分析失败，已保留规则预览');
        }
      } finally {
        if (docGenRef.current === docGen && foldsSeqRef.current === seq) {
          setGeneratingFolds(false);
        }
      }
    },
    [docId, allowManualFetch],
  );

  useEffect(() => {
    if (!shortcutsEnabled || typeof window === 'undefined') return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        event.isComposing ||
        event.repeat ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        event.shiftKey
      ) {
        return;
      }
      const nextLevel = SHORTCUT_LEVEL_MAP[event.key];
      if (!nextLevel) return;
      if (isEditableTarget(event.target) || hasVisibleDialog()) return;
      event.preventDefault();
      setGlobalFoldLevel(nextLevel);
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [shortcutsEnabled, setGlobalFoldLevel]);

  const mergedFolds = useMemo(
    () => mergeParagraphFoldsForBlocks(blocks, studyGuide),
    [blocks, studyGuide],
  );

  const overrideCount = useMemo(
    () => Object.keys(paragraphFoldOverrides).length,
    [paragraphFoldOverrides],
  );

  return {
    textFoldLevel,
    setGlobalFoldLevel,
    paragraphFoldOverrides,
    overrideCount,
    setParagraphFoldLevel,
    expandParagraphToFull,
    resetParagraphOverrides,
    studyGuide,
    loadingGuide,
    generatingMap,
    generatingFolds,
    foldError,
    mergedFolds,
    triggerStudyMapGenerate,
    triggerAiFoldAnalysis,
  };
}
