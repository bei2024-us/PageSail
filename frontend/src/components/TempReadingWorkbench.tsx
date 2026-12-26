import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  BookmarkPlus,
  CheckSquare,
  Clock,
  FileText,
  HelpCircle,
  Languages,
  Search,
  ShieldCheck,
  Sparkles,
  Upload,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type { DocumentItem } from '../types/document';
import { getOrCreateDeviceUUID } from '../utils/device';
import { loadFiling, type Filing } from '../lib/folders';
import {
  SEARCH_MATCH_TYPE_LABELS,
  resolveFolderScope,
  runShelfSemanticSearch,
  type GroupedDocumentSearchResult,
  type SearchMatchType,
  type SearchScopeMode,
  type UnifiedSearchHit,
} from '../lib/libraryLookup';
import type { LocalPdfSelectionContext, LocalPdfSession } from '../lib/localPdfSession';
import {
  CHECKLIST_DATE_STATUS_META,
  MAX_EPHEMERAL_PAGES,
  MAX_EPHEMERAL_TOTAL_CHARS,
  buildChecklistExcerptInput,
  buildEphemeralPageExcerptInput,
  collectSelectedPagesText,
  parsePageSelectionSpec,
  type CollectedPagesPreview,
} from '../lib/ephemeralPageHelper';
import {
  MAX_TEMP_QUESTION_SCAN_PAGES,
  buildQuestionAnswerExcerptInput,
  extractTempPdfPageCorpus,
  listSavedQuestionsForMatching,
  matchQuestionsAgainstTempCorpus,
  type SavedQuestionItem,
  type TempPdfCorpus,
  type TempQuestionMatchResult,
} from '../lib/tempQuestionMatcher';
import {
  processEphemeralPages,
  type EphemeralPageChecklistItem,
  type EphemeralPageMode,
  type EphemeralPageResponse,
} from '../api/ephemeralPage';
import { describeNativeShareError } from '../lib/shareFile';
import {
  buildStandaloneExcerptInput,
  buildTempViewLookupOptions,
  exportSessionToFile,
  formatByteSize,
  isImageMime,
  isPdfMime,
  saveTempSessionToReadLater,
  type TempReadingSession,
} from '../lib/tempReadingBridge';
import { addReaderAnnotation } from '../offline/readerAnnotations';
import { enqueuePendingFileUpload } from '../offline/uploadQueue';
import { useAppStore } from '../store/useAppStore';
import { LocalPdfViewer } from './LocalPdfViewer';
import { MathRichText } from './MathRichText';
import {
  TARGET_LANG_OPTIONS,
  translateEphemeralSelection,
  type TargetLang,
} from '../api/translations';
import { loadByokConfig } from '../lib/byokPreferences';

export type TempReadingWorkbenchProps = {
  session: TempReadingSession;
  docs: DocumentItem[];
  dark: boolean;
  onClose: () => void;
};

const EMPTY_FILING: Filing = { folders: [], locations: {} };

const MATCH_BADGE_CLASSES: Record<SearchMatchType, string> = {
  literal: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300',
  translation_literal: 'bg-cyan-500/15 text-cyan-700 dark:text-cyan-300',
  confirmed_term: 'bg-[rgba(107,70,193,0.12)] text-[#5B35B5] dark:bg-[rgba(167,139,250,0.18)] dark:text-[#DDD6FE]',
  semantic: 'bg-sky-500/15 text-sky-700 dark:text-sky-300',
  relation: 'bg-amber-500/15 text-amber-700 dark:text-amber-300',
};

const loadSafeFiling = (device: string): Filing => {
  try {
    return loadFiling(`pagesail.folders.v1:${device}`, EMPTY_FILING);
  } catch {
    return EMPTY_FILING;
  }
};

export default function TempReadingWorkbench({
  session,
  docs,
  dark,
  onClose,
}: TempReadingWorkbenchProps) {
  const device = getOrCreateDeviceUUID();
  const filing = useMemo(() => loadSafeFiling(device), [device]);
  const visibleDocs = useMemo(() => docs.filter((d) => d.device_uuid === device), [docs, device]);
  const searchSeqRef = useRef(0);
  const pdfSessionRef = useRef<LocalPdfSession | null>(null);
  const pageProcessAbortRef = useRef<AbortController | null>(null);
  const questionScanAbortRef = useRef<AbortController | null>(null);

  const [mobilePane, setMobilePane] = useState<'source' | 'tools'>('source');
  const [currentPage, setCurrentPage] = useState(1);
  const [pageCount, setPageCount] = useState(0);
  const [jumpRequest, setJumpRequest] = useState<{ page: number; seq: number } | null>(null);
  const [imageZoom, setImageZoom] = useState(1);
  const [query, setQuery] = useState('');
  const [scopeMode, setScopeMode] = useState<SearchScopeMode>('all');
  const [folderId, setFolderId] = useState('inbox');
  const [groups, setGroups] = useState<GroupedDocumentSearchResult[]>([]);
  const [searching, setSearching] = useState(false);
  const [activeSelection, setActiveSelection] = useState<LocalPdfSelectionContext | null>(null);
  const [excerptNote, setExcerptNote] = useState('');
  const [activeHit, setActiveHit] = useState<UnifiedSearchHit | null>(null);
  const [notice, setNotice] = useState('');
  const [actionBusy, setActionBusy] = useState(false);
  const [savedToInbox, setSavedToInbox] = useState(session.openMode === 'read_later');
  const [confirmPromote, setConfirmPromote] = useState(false);
  const [ephemeralLang, setEphemeralLang] = useState<TargetLang>('zh-CN');
  const [disclosureOpen, setDisclosureOpen] = useState(false);
  const [ephemeralBusy, setEphemeralBusy] = useState(false);
  const [ephemeralResult, setEphemeralResult] = useState<{
    lang: TargetLang;
    modelVersion: string;
    translatedText: string;
  } | null>(null);
  const [ephemeralError, setEphemeralError] = useState('');
  const ephemeralAbortRef = useRef<AbortController | null>(null);

  const [pagePanelOpen, setPagePanelOpen] = useState(false);
  const [pageSpec, setPageSpec] = useState('1');
  const [pageMode, setPageMode] = useState<EphemeralPageMode>('summary');
  const [pageTargetLang, setPageTargetLang] = useState<TargetLang>('zh-CN');
  const [pagePreviewBusy, setPagePreviewBusy] = useState(false);
  const [pageProcessBusy, setPageProcessBusy] = useState(false);
  const [pageError, setPageError] = useState('');
  const [pagePreview, setPagePreview] = useState<CollectedPagesPreview | null>(null);
  const [pageResult, setPageResult] = useState<EphemeralPageResponse | null>(null);
  const [selectedChecklistIndices, setSelectedChecklistIndices] = useState<number[]>([]);

  const [questionPanelOpen, setQuestionPanelOpen] = useState(false);
  const [customQuestionInput, setCustomQuestionInput] = useState('');
  const [questionScanBusy, setQuestionScanBusy] = useState(false);
  const [questionError, setQuestionError] = useState('');
  const [questionCorpusMeta, setQuestionCorpusMeta] = useState<Pick<
    TempPdfCorpus,
    'totalPages' | 'scannedTextPages' | 'skippedScanOnlyPages' | 'truncatedByPageLimit'
  > | null>(null);
  const [questionMatches, setQuestionMatches] = useState<TempQuestionMatchResult[]>([]);
  const [questionRevision, setQuestionRevision] = useState(0);

  const visibleDocIdSet = useMemo(() => new Set(visibleDocs.map((d) => d.id)), [visibleDocs]);
  const savedQuestions = useMemo(
    () => listSavedQuestionsForMatching(visibleDocIdSet),
    [visibleDocIdSet, questionRevision],
  );

  const byokConfig = useMemo(() => loadByokConfig(undefined, device), [device]);
  const ephemeralDestinationLabel = useMemo(() => {
    if (byokConfig.enabled && byokConfig.model.trim()) {
      let host = byokConfig.baseUrl;
      try {
        host = new URL(byokConfig.baseUrl).host;
      } catch {
        // Keep raw baseUrl fallback.
      }
      return `自定义模型（${byokConfig.model} @ ${host}）`;
    }
    return '平台默认模型（如未配置则需先在设置中填写 BYOK）';
  }, [byokConfig]);

  useEffect(
    () => () => {
      ephemeralAbortRef.current?.abort();
      pageProcessAbortRef.current?.abort();
      questionScanAbortRef.current?.abort();
    },
    [],
  );

  const jumpToSourcePage = useCallback((pageNum: number) => {
    setJumpRequest((prev) => ({ page: Math.max(1, Math.floor(pageNum)), seq: (prev?.seq ?? 0) + 1 }));
    setMobilePane('source');
  }, []);

  const folderOptions = useMemo(
    () => [{ id: 'inbox', name: '待整理' }, ...filing.folders],
    [filing.folders],
  );

  const activeScope = useMemo(
    () => resolveFolderScope(visibleDocs, filing, scopeMode, folderId),
    [visibleDocs, filing, scopeMode, folderId],
  );

  const runLocalOnlySearch = useCallback(
    async (rawQuery: string) => {
      const trimmed = rawQuery.trim();
      const seq = searchSeqRef.current + 1;
      searchSeqRef.current = seq;
      if (!trimmed) {
        setGroups([]);
        setSearching(false);
        return;
      }
      setSearching(true);
      try {
        const result = await runShelfSemanticSearch(
          buildTempViewLookupOptions({
            docs: visibleDocs,
            filing,
            query: trimmed,
            mode: 'combined',
            tab: '全部',
            scopeMode,
            folderId,
            deviceUuid: device,
          }),
        );
        if (searchSeqRef.current !== seq) return;
        setGroups(result.groups);
      } finally {
        if (searchSeqRef.current === seq) {
          setSearching(false);
        }
      }
    },
    [device, filing, folderId, scopeMode, visibleDocs],
  );

  useEffect(() => {
    if (query.trim()) {
      void runLocalOnlySearch(query);
    }
  }, [scopeMode, folderId]);

  const handleTextSelect = useCallback(
    (selection: LocalPdfSelectionContext) => {
      ephemeralAbortRef.current?.abort();
      setDisclosureOpen(false);
      setEphemeralBusy(false);
      setEphemeralResult(null);
      setEphemeralError('');
      setActiveSelection(selection);
      setActiveHit(null);
      setQuery(selection.selectedText);
      void runLocalOnlySearch(selection.selectedText);
    },
    [runLocalOnlySearch],
  );

  const handleConfirmEphemeralTranslate = async () => {
    if (!activeSelection?.selectedText.trim() || ephemeralBusy) return;
    ephemeralAbortRef.current?.abort();
    const controller = new AbortController();
    ephemeralAbortRef.current = controller;
    setEphemeralBusy(true);
    setEphemeralError('');
    try {
      const res = await translateEphemeralSelection(
        {
          text: activeSelection.selectedText.slice(0, 3000),
          target_lang: ephemeralLang,
        },
        { userConfirmedDisclosure: true, signal: controller.signal },
      );
      if (controller.signal.aborted) return;
      setEphemeralResult({
        lang: res.target_lang,
        modelVersion: res.model_version,
        translatedText: res.translated_text,
      });
      setDisclosureOpen(false);
    } catch (err) {
      if (controller.signal.aborted) return;
      setEphemeralError(err instanceof Error ? err.message : '选区翻译失败，请稍后重试。');
    } finally {
      if (!controller.signal.aborted) {
        setEphemeralBusy(false);
      }
    }
  };

  const handleSaveSingleExcerpt = () => {
    if (!activeSelection?.selectedText.trim()) return;
    const saved = addReaderAnnotation(
      buildStandaloneExcerptInput(activeSelection, session, excerptNote),
    );
    if (saved) {
      setExcerptNote('');
      setNotice('已保存独立摘录（原件未保存），关闭原件后可在书架搜索找回。');
    } else {
      setNotice('未能保存摘录，请检查本机存储空间。');
    }
  };

  const handleExtractSelectedPages = async () => {
    const sessionHandle = pdfSessionRef.current;
    if (!sessionHandle || pageCount <= 0 || pagePreviewBusy) return;
    pageProcessAbortRef.current?.abort();
    setPageProcessBusy(false);
    setPageError('');
    setPagePreview(null);
    const parsed = parsePageSelectionSpec(pageSpec, pageCount, MAX_EPHEMERAL_PAGES);
    if ('error' in parsed) {
      setPageError(parsed.error);
      return;
    }
    setPagePreviewBusy(true);
    try {
      const collected = await collectSelectedPagesText(
        sessionHandle,
        parsed.pageNumbers,
        MAX_EPHEMERAL_TOTAL_CHARS,
      );
      setPagePreview(collected);
    } catch {
      setPageError('本机提取页面文字失败，请稍后重试。');
    } finally {
      setPagePreviewBusy(false);
    }
  };

  const handleConfirmProcessPages = async () => {
    if (!pagePreview || pagePreview.pages.length === 0 || pageProcessBusy) return;
    pageProcessAbortRef.current?.abort();
    const controller = new AbortController();
    pageProcessAbortRef.current = controller;
    setPageProcessBusy(true);
    setPageError('');
    try {
      const res = await processEphemeralPages(
        {
          mode: pageMode,
          pages: pagePreview.pages.map((p) => ({
            page_number: p.pageNumber,
            text: p.text,
          })),
          ...(pageMode === 'translate' ? { target_lang: pageTargetLang } : {}),
          file_name: session.fileName,
        },
        { userConfirmedDisclosure: true, signal: controller.signal },
      );
      if (controller.signal.aborted) return;
      setPageResult(res);
      setSelectedChecklistIndices([]);
      setPagePreview(null);
    } catch (err) {
      if (controller.signal.aborted) return;
      setPageError(err instanceof Error ? err.message : '选中页处理失败，请稍后重试。');
    } finally {
      if (!controller.signal.aborted) {
        setPageProcessBusy(false);
      }
    }
  };

  const handleSavePageExcerpt = (text: string, pageNumber: number, coverageLabel: string) => {
    if (!text.trim()) return;
    const saved = addReaderAnnotation(
      buildEphemeralPageExcerptInput({
        text,
        fileName: session.fileName,
        contentHash: session.contentHash,
        pageNumber,
        coverageLabel,
      }),
    );
    if (saved) {
      setNotice(`已保存摘录（原件未保存 · ${coverageLabel}），可在书架搜索找回。`);
    } else {
      setNotice('未能保存摘录，请检查本机存储空间。');
    }
  };

  const handleSaveChecklistItem = (item: EphemeralPageChecklistItem) => {
    const saved = addReaderAnnotation(
      buildChecklistExcerptInput(item, {
        fileName: session.fileName,
        contentHash: session.contentHash,
        coverageLabel: pageResult?.coverage_label,
      }),
    );
    if (saved) {
      setNotice(`已保存任务「${item.task}」（原件未保存），可在书架搜索找回。`);
    } else {
      setNotice('未能保存任务，请检查本机存储空间。');
    }
  };

  const handleSaveSelectedChecklist = () => {
    const items = pageResult?.checklist_items ?? [];
    const chosen = selectedChecklistIndices
      .filter((idx) => idx >= 0 && idx < items.length)
      .map((idx) => items[idx]);
    if (chosen.length === 0) return;
    let savedCount = 0;
    for (const item of chosen) {
      const saved = addReaderAnnotation(
        buildChecklistExcerptInput(item, {
          fileName: session.fileName,
          contentHash: session.contentHash,
          coverageLabel: pageResult?.coverage_label,
        }),
      );
      if (saved) savedCount += 1;
    }
    setSelectedChecklistIndices([]);
    setNotice(
      savedCount > 0
        ? `已保存 ${savedCount} 条行动清单摘录（原件未保存），可在书架搜索找回。`
        : '未能保存所选清单条目，请检查本机存储空间。',
    );
  };

  const handleScanOldQuestions = async () => {
    const sessionHandle = pdfSessionRef.current;
    if (!sessionHandle || pageCount <= 0 || questionScanBusy) return;
    const extraQuestion = customQuestionInput.trim();
    const candidates: SavedQuestionItem[] = [
      ...(extraQuestion
        ? [
            {
              id: `adhoc-${Date.now()}`,
              question: extraQuestion,
              isUnanswered: true,
              createdAt: new Date().toISOString(),
            },
          ]
        : []),
      ...savedQuestions,
    ];
    if (candidates.length === 0) {
      setQuestionError('本机暂无已存问题，可先在上方输入一条想核对的问题。');
      return;
    }
    questionScanAbortRef.current?.abort();
    const controller = new AbortController();
    questionScanAbortRef.current = controller;
    setQuestionScanBusy(true);
    setQuestionError('');
    try {
      const corpus = await extractTempPdfPageCorpus(sessionHandle, pageCount, {
        maxPages: MAX_TEMP_QUESTION_SCAN_PAGES,
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      const matches = matchQuestionsAgainstTempCorpus(candidates, corpus, {
        deviceUuid: device,
        maxHitsPerQuestion: 2,
      });
      setQuestionCorpusMeta({
        totalPages: corpus.totalPages,
        scannedTextPages: corpus.scannedTextPages,
        skippedScanOnlyPages: corpus.skippedScanOnlyPages,
        truncatedByPageLimit: corpus.truncatedByPageLimit,
      });
      setQuestionMatches(matches);
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      setQuestionError('本机扫描 PDF 文字层失败，请稍后重试。');
    } finally {
      if (!controller.signal.aborted) {
        setQuestionScanBusy(false);
      }
    }
  };

  const handleSaveQuestionEvidence = (questionText: string, evidenceText: string, pageNumber: number) => {
    const saved = addReaderAnnotation(
      buildQuestionAnswerExcerptInput({
        question: questionText,
        evidenceText,
        fileName: session.fileName,
        contentHash: session.contentHash,
        pageNumber,
      }),
    );
    if (saved) {
      setQuestionRevision((v) => v + 1);
      setNotice(`已存为答案摘录（原件未保存 · 第 ${pageNumber} 页），可在书架搜索找回。`);
    } else {
      setNotice('未能保存答案摘录，请检查本机存储空间。');
    }
  };

  const handleSaveReadLater = async () => {
    if (actionBusy || savedToInbox) return;
    setActionBusy(true);
    setNotice('');
    try {
      await saveTempSessionToReadLater(session);
      setSavedToInbox(true);
      setNotice('已转为「稍后处理」并存入本机收件箱，不上传、不进入书架搜索。');
    } catch (e) {
      setNotice(describeNativeShareError(e));
    } finally {
      setActionBusy(false);
    }
  };

  const handlePromoteToShelf = async () => {
    if (actionBusy) return;
    setActionBusy(true);
    setNotice('');
    try {
      const file = await exportSessionToFile(session);
      await enqueuePendingFileUpload(file);
      useAppStore.getState().refreshPendingUploadCount();
      setConfirmPromote(false);
      setNotice('已加入书架上传队列，联网后将上传云端解析并加入书架。');
    } catch (e) {
      setNotice(describeNativeShareError(e));
    } finally {
      setActionBusy(false);
    }
  };

  const activeDoc = activeHit
    ? visibleDocs.find((d) => d.id === activeHit.docId) ?? null
    : null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="临时阅读对照工作台"
      className={
        'fixed inset-0 z-[201] flex flex-col ' +
        (dark ? 'bg-[#12141a] text-slate-100' : 'bg-[#F5F4F0] text-slate-800')
      }
    >
      <header
        className={
          'flex shrink-0 flex-wrap items-center justify-between gap-2 border-b px-3 py-2.5 sm:px-5 ' +
          (dark ? 'border-slate-700/70 bg-[#1a1d24]' : 'border-slate-200 bg-white')
        }
      >
        <div className="flex min-w-0 items-center gap-2.5">
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭临时阅读工作台"
            className="rounded-xl p-1.5 hover:bg-slate-500/15"
          >
            <X size={19} />
          </button>
          <div className="min-w-0">
            <p className="truncate text-sm font-semibold">{session.fileName}</p>
            <div className="flex flex-wrap items-center gap-2 text-[11px] opacity-75">
              <span className="rounded bg-[rgba(107,70,193,0.12)] px-1.5 py-0.5 font-medium text-[#5B35B5] dark:bg-[rgba(167,139,250,0.2)] dark:text-[#DDD6FE]">
                {session.openMode === 'read_later' ? '本机收件箱' : '仅本次查看'}
              </span>
              <span>{formatByteSize(session.byteSize)}</span>
              {pageCount > 0 && (
                <span>
                  第 {currentPage} / {pageCount} 页
                </span>
              )}
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          {!savedToInbox && (
            <button
              type="button"
              disabled={actionBusy}
              onClick={() => void handleSaveReadLater()}
              className="flex items-center gap-1 rounded-lg border border-current/15 px-2.5 py-1.5 font-medium hover:bg-slate-500/10 disabled:opacity-40"
            >
              <Clock size={14} />
              稍后处理
            </button>
          )}
          <button
            type="button"
            disabled={actionBusy}
            onClick={() => setConfirmPromote(true)}
            className="flex items-center gap-1 rounded-lg bg-[#6B46C1] px-2.5 py-1.5 font-medium text-white disabled:opacity-40"
          >
            <Upload size={14} />
            加入书架
          </button>
        </div>
      </header>

      {confirmPromote && (
        <div className="shrink-0 border-b border-amber-500/30 bg-amber-500/10 px-4 py-2 text-xs text-amber-800 dark:text-amber-200">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span>
              确认将「{session.fileName}」加入书架上传队列？联网后原件将发送至云端解析并建立检索索引。
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={actionBusy}
                onClick={() => void handlePromoteToShelf()}
                className="rounded-md bg-[#6B46C1] px-2.5 py-1 font-medium text-white disabled:opacity-40"
              >
                确认加入书架
              </button>
              <button
                type="button"
                onClick={() => setConfirmPromote(false)}
                className="rounded-md border border-current/25 px-2 py-1"
              >
                取消
              </button>
            </div>
          </div>
        </div>
      )}

      {notice && (
        <div
          role="status"
          className="shrink-0 border-b border-teal-500/25 bg-teal-500/10 px-4 py-2 text-xs text-teal-800 dark:text-teal-200"
        >
          {notice}
        </div>
      )}

      <div
        role="tablist"
        aria-label="移动视图切换"
        className={
          'grid shrink-0 grid-cols-2 gap-1 border-b p-2 text-xs md:hidden ' +
          (dark ? 'border-slate-700/70 bg-[#1a1d24]' : 'border-slate-200 bg-white')
        }
      >
        <button
          type="button"
          role="tab"
          aria-selected={mobilePane === 'source'}
          onClick={() => setMobilePane('source')}
          className={
            'flex min-h-[38px] items-center justify-center gap-1.5 rounded-xl px-2 font-medium transition ' +
            (mobilePane === 'source'
              ? 'bg-[#6B46C1] text-white'
              : 'bg-slate-400/10 opacity-80 hover:opacity-100')
          }
        >
          <FileText size={14} />
          <span>{pageCount > 0 ? `原页预览 (${currentPage}/${pageCount})` : '原页预览'}</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={mobilePane === 'tools'}
          onClick={() => setMobilePane('tools')}
          className={
            'flex min-h-[38px] items-center justify-center gap-1.5 rounded-xl px-2 font-medium transition ' +
            (mobilePane === 'tools'
              ? 'bg-[#6B46C1] text-white'
              : 'bg-slate-400/10 opacity-80 hover:opacity-100')
          }
        >
          <Sparkles size={14} />
          <span>对照与页处理</span>
          {(groups.length > 0 || activeSelection || pageResult || questionMatches.length > 0) && (
            <span
              className={
                'rounded-full px-1.5 py-0.5 text-[10px] leading-none ' +
                (mobilePane === 'tools'
                  ? 'bg-white/25 text-white'
                  : 'bg-[#6B46C1]/15 text-[#5B35B5] dark:bg-violet-400/20 dark:text-violet-200')
              }
            >
              {pageResult ? '已生成' : questionMatches.length > 0 ? '线索' : groups.length > 0 ? groups.length : '新'}
            </span>
          )}
        </button>
      </div>

      <div className="grid min-h-0 flex-1 grid-cols-1 gap-3 overflow-hidden p-3 md:grid-cols-[minmax(0,1.25fr)_minmax(320px,0.9fr)] sm:p-4">
        {/* Left pane: source document kept mounted so currentPage survives right-pane inspection and mobile tab switches */}
        <section
          className={
            (mobilePane === 'source' ? 'flex' : 'hidden') +
            ' min-h-0 min-w-0 flex-1 flex-col overflow-hidden md:flex'
          }
        >
          {isPdfMime(session.mime) && session.source ? (
            <LocalPdfViewer
              source={session.source}
              fileName={session.fileName}
              targetPage={jumpRequest?.page ?? null}
              targetPageTrigger={jumpRequest?.seq ?? 0}
              dark={dark}
              onSessionReady={(handle) => {
                pdfSessionRef.current = handle;
              }}
              onPageChange={(page, total) => {
                setCurrentPage(page);
                setPageCount(total);
              }}
              onTextSelect={handleTextSelect}
              onLoadError={(msg) => setNotice(msg)}
            />
          ) : isImageMime(session.mime) && session.imageUrl ? (
            <div
              className={
                'flex h-full flex-col overflow-hidden rounded-2xl border ' +
                (dark ? 'border-slate-700/70 bg-[#14161b]' : 'border-slate-200 bg-white')
              }
            >
              <div className="flex shrink-0 items-center justify-end gap-1 border-b border-current/10 px-3 py-2 text-xs">
                <button
                  type="button"
                  aria-label="缩小图片"
                  onClick={() => setImageZoom((z) => Math.max(0.5, Math.round((z - 0.25) * 100) / 100))}
                  className="rounded-lg p-1.5 hover:bg-slate-500/15"
                >
                  <ZoomOut size={15} />
                </button>
                <span className="w-12 text-center">{Math.round(imageZoom * 100)}%</span>
                <button
                  type="button"
                  aria-label="放大图片"
                  onClick={() => setImageZoom((z) => Math.min(3, Math.round((z + 0.25) * 100) / 100))}
                  className="rounded-lg p-1.5 hover:bg-slate-500/15"
                >
                  <ZoomIn size={15} />
                </button>
              </div>
              <div className="flex flex-1 items-start justify-center overflow-auto p-4">
                <img
                  src={session.imageUrl}
                  alt={session.fileName}
                  style={{ width: `${imageZoom * 100}%`, maxWidth: 'none' }}
                  className="rounded-lg shadow-sm"
                />
              </div>
            </div>
          ) : (
            <div
              className={
                'flex h-full flex-col items-center justify-center gap-3 rounded-2xl border p-6 text-center text-sm ' +
                (dark ? 'border-slate-700/70 bg-[#14161b]' : 'border-slate-200 bg-white')
              }
            >
              <p className="font-medium">当前格式暂不支持本机原页预览</p>
              <p className="max-w-sm text-xs opacity-70">
                可点击右上角「稍后处理」保存在本机收件箱，或「加入书架」联网解析后阅读。
              </p>
            </div>
          )}
        </section>

        {/* Right pane: local-only lookup + single-excerpt capture + selected-page processing */}
        <aside
          className={
            (mobilePane === 'tools' ? 'flex' : 'hidden') +
            ' min-h-0 min-w-0 flex-1 flex-col gap-3 overflow-hidden rounded-2xl border p-3.5 md:flex ' +
            (dark ? 'border-slate-700/70 bg-[#1a1d24]' : 'border-slate-200 bg-white')
          }
        >
          <div className="flex shrink-0 items-center gap-2 rounded-xl bg-emerald-500/10 px-3 py-2 text-[11px] font-medium text-emerald-700 dark:text-emerald-300">
            <ShieldCheck size={14} className="shrink-0" />
            <span>仅查本机旧资料 · 零云端外发 · 原件未入书架</span>
          </div>

          {isPdfMime(session.mime) && pageCount > 0 && (
            <div
              data-testid="selected-page-processor"
              className={
                'shrink-0 rounded-xl border text-xs ' +
                (dark ? 'border-slate-700/80 bg-slate-800/40' : 'border-slate-200 bg-slate-50/80')
              }
            >
              <button
                type="button"
                aria-expanded={pagePanelOpen}
                onClick={() => {
                  const next = !pagePanelOpen;
                  setPagePanelOpen(next);
                  if (next) {
                    setPageSpec(String(currentPage));
                    setPageError('');
                  }
                }}
                className="flex w-full items-center justify-between gap-2 px-3 py-2 font-medium"
              >
                <span className="flex items-center gap-1.5">
                  <Sparkles size={14} className="text-[#6B46C1] dark:text-violet-300" />
                  处理选中页（仅内存 · 最多 {MAX_EPHEMERAL_PAGES} 页）
                </span>
                <span className="text-[11px] opacity-70">{pagePanelOpen ? '收起' : '展开'}</span>
              </button>

              {pagePanelOpen && (
                <div className="max-h-[46vh] space-y-2.5 overflow-y-auto border-t border-current/10 px-3 pb-3 pt-2.5">
                  <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                    <button
                      type="button"
                      onClick={() => {
                        setPageSpec(String(currentPage));
                        setPagePreview(null);
                        setPageError('');
                      }}
                      className="rounded-lg border border-current/15 px-2 py-1 hover:bg-slate-500/10"
                    >
                      仅当前页（第 {currentPage} 页）
                    </button>
                    {currentPage < pageCount && (
                      <button
                        type="button"
                        onClick={() => {
                          setPageSpec(`${currentPage}-${currentPage + 1}`);
                          setPagePreview(null);
                          setPageError('');
                        }}
                        className="rounded-lg border border-current/15 px-2 py-1 hover:bg-slate-500/10"
                      >
                        当前及下页（{currentPage}-{currentPage + 1}）
                      </button>
                    )}
                  </div>

                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      aria-label="选中页码范围"
                      value={pageSpec}
                      onChange={(e) => {
                        setPageSpec(e.target.value);
                        setPagePreview(null);
                        setPageError('');
                      }}
                      placeholder={`例如 1 或 1-2 或 1,3（共 ${pageCount} 页）`}
                      className="min-w-0 flex-1 rounded-lg border border-current/20 bg-transparent px-2.5 py-1.5 text-xs outline-none"
                    />
                  </div>

                  <div className="grid grid-cols-2 gap-1.5 text-[11px] sm:grid-cols-4">
                    {(
                      [
                        ['summary', '要点摘要'],
                        ['terminology', '术语解释'],
                        ['translate', '整页翻译'],
                        ['checklist', '行动清单'],
                      ] as const
                    ).map(([modeKey, label]) => (
                      <button
                        key={modeKey}
                        type="button"
                        onClick={() => {
                          setPageMode(modeKey);
                          setPageError('');
                        }}
                        className={
                          'rounded-lg border px-2 py-1.5 font-medium transition ' +
                          (pageMode === modeKey
                            ? 'border-[#6B46C1] bg-[#6B46C1] text-white'
                            : 'border-current/15 hover:bg-slate-500/10')
                        }
                      >
                        {label}
                      </button>
                    ))}
                  </div>

                  {pageMode === 'translate' && (
                    <div className="flex items-center gap-2 text-[11px]">
                      <span className="opacity-75">目标语言</span>
                      <select
                        aria-label="选中页翻译目标语言"
                        value={pageTargetLang}
                        onChange={(e) => setPageTargetLang(e.target.value as TargetLang)}
                        className="rounded-md border border-current/20 bg-transparent px-2 py-1 outline-none"
                      >
                        {TARGET_LANG_OPTIONS.map((opt) => (
                          <option key={opt.value} value={opt.value}>
                            {opt.label}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}

                  <button
                    type="button"
                    disabled={pagePreviewBusy || pageProcessBusy}
                    onClick={() => void handleExtractSelectedPages()}
                    className="w-full rounded-lg border border-[#6B46C1]/40 bg-[#6B46C1]/10 px-3 py-1.5 text-xs font-medium text-[#5B35B5] hover:bg-[#6B46C1]/15 disabled:opacity-45 dark:border-violet-400/40 dark:bg-violet-400/15 dark:text-violet-200"
                  >
                    {pagePreviewBusy ? '提取本机文字中…' : '提取本机文字并预览'}
                  </button>

                  {pageError && (
                    <p role="alert" className="text-[11px] text-red-700 dark:text-red-300">
                      {pageError}
                    </p>
                  )}

                  {pagePreview && pagePreview.pages.length === 0 && (
                    <div
                      data-testid="selected-page-scan-warning"
                      className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-2.5 text-[11px] leading-5 text-amber-800 dark:text-amber-200"
                    >
                      所选页面（第 {pagePreview.scannedPages.join('、')} 页）无本机可复制文字层，不支持纯文本页级处理，未伪造正文。
                    </div>
                  )}

                  {pagePreview && pagePreview.pages.length > 0 && (
                    <div
                      data-testid="selected-page-disclosure"
                      className="space-y-2 rounded-lg border border-amber-500/35 bg-amber-500/10 p-2.5 text-[11px] leading-5"
                    >
                      <p className="font-semibold text-amber-800 dark:text-amber-200">
                        发送前预览确认（确认前不会发送任何内容）
                      </p>
                      <p>覆盖范围：{pagePreview.coverageLabel}</p>
                      {pagePreview.scannedPages.length > 0 && (
                        <p className="text-amber-800 dark:text-amber-200">
                          已跳过无文字层扫描页：第 {pagePreview.scannedPages.join('、')} 页
                        </p>
                      )}
                      {pagePreview.truncated && (
                        <p className="text-amber-800 dark:text-amber-200">
                          所选文字超过 {MAX_EPHEMERAL_TOTAL_CHARS} 字，已按字符上限安全截断（原 {pagePreview.originalTotalChars} 字）。
                        </p>
                      )}
                      <p className="opacity-90">目标服务：{ephemeralDestinationLabel}</p>
                      <p className="opacity-80">
                        仅发送所选页纯文本 · 不上传整份 PDF · 不写库 · 不建向量索引。
                      </p>
                      <details className="rounded bg-black/5 px-2 py-1 dark:bg-white/5">
                        <summary className="cursor-pointer font-medium opacity-85">
                          展开查看待发送纯文本预览
                        </summary>
                        <pre className="mt-1.5 max-h-32 overflow-y-auto whitespace-pre-wrap break-words font-sans text-[11px] opacity-85">
                          {pagePreview.previewText}
                        </pre>
                      </details>
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          disabled={pageProcessBusy}
                          onClick={() => void handleConfirmProcessPages()}
                          className="rounded-md bg-[#6B46C1] px-2.5 py-1 font-medium text-white disabled:opacity-45"
                        >
                          {pageProcessBusy ? '处理中…' : '确认发送处理'}
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            pageProcessAbortRef.current?.abort();
                            setPagePreview(null);
                          }}
                          className="rounded-md border border-current/20 px-2 py-1"
                        >
                          取消
                        </button>
                      </div>
                    </div>
                  )}

                  {pageResult && (
                    <div
                      data-testid="selected-page-result"
                      className="space-y-2 rounded-lg border border-cyan-500/30 bg-cyan-500/10 p-2.5 text-[11px] leading-5"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-semibold text-cyan-800 dark:text-cyan-200">
                          覆盖范围：{pageResult.coverage_label} · 仅内存（未落库）
                        </span>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() =>
                              handleSavePageExcerpt(
                                pageResult.content,
                                pageResult.page_numbers[0] ?? currentPage,
                                pageResult.coverage_label,
                              )
                            }
                            className="font-medium text-[#5B35B5] hover:underline dark:text-violet-300"
                          >
                            存为独立摘录
                          </button>
                          <button
                            type="button"
                            onClick={() => setPageResult(null)}
                            className="opacity-70 hover:opacity-100"
                          >
                            清除
                          </button>
                        </div>
                      </div>
                      <MathRichText text={pageResult.content} compact />
                      {pageResult.mode === 'terminology' && pageResult.terminology_items.length > 0 && (
                        <div className="space-y-1.5 border-t border-cyan-500/20 pt-2">
                          {pageResult.terminology_items.map((item, idx) => (
                            <div
                              key={`${item.term}-${item.source_page}-${idx}`}
                              className="space-y-1 rounded-lg bg-white/70 p-2 dark:bg-black/25"
                            >
                              <div className="flex items-center justify-between gap-2">
                                <span className="font-semibold">
                                  {item.term} · 第 {item.source_page} 页
                                </span>
                                <button
                                  type="button"
                                  onClick={() =>
                                    handleSavePageExcerpt(
                                      `${item.term}：${item.explanation}`,
                                      item.source_page,
                                      `第 ${item.source_page} 页`,
                                    )
                                  }
                                  className="shrink-0 text-[10px] font-medium text-[#5B35B5] hover:underline dark:text-violet-300"
                                >
                                  存为摘录
                                </button>
                              </div>
                              <MathRichText text={item.explanation} compact />
                              {item.quote && (
                                <p className="border-l-2 border-current/20 pl-2 opacity-75">
                                  “{item.quote}”
                                </p>
                              )}
                            </div>
                          ))}
                        </div>
                      )}
                      {pageResult.mode === 'checklist' && (pageResult.checklist_items?.length ?? 0) > 0 && (
                        <div
                          data-testid="selected-page-checklist-items"
                          className="space-y-2 border-t border-cyan-500/20 pt-2"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2 text-[10px]">
                            <span className="opacity-80">不会自动保存，请勾选或逐条确认存为摘录</span>
                            {selectedChecklistIndices.length > 0 && (
                              <button
                                type="button"
                                onClick={handleSaveSelectedChecklist}
                                className="rounded bg-[#6B46C1] px-2 py-0.5 font-medium text-white"
                              >
                                保存已勾选（{selectedChecklistIndices.length}）
                              </button>
                            )}
                          </div>
                          {(pageResult.checklist_items ?? []).map((item, idx) => {
                            const statusMeta =
                              CHECKLIST_DATE_STATUS_META[item.due_date_status] ??
                              CHECKLIST_DATE_STATUS_META.unspecified;
                            const checked = selectedChecklistIndices.includes(idx);
                            return (
                              <div
                                key={`${item.task}-${item.source_page}-${idx}`}
                                className="space-y-1.5 rounded-lg bg-white/75 p-2.5 dark:bg-black/25"
                              >
                                <div className="flex items-start justify-between gap-2">
                                  <label className="flex min-w-0 flex-1 cursor-pointer items-start gap-1.5 font-semibold">
                                    <input
                                      type="checkbox"
                                      checked={checked}
                                      onChange={() =>
                                        setSelectedChecklistIndices((prev) =>
                                          prev.includes(idx)
                                            ? prev.filter((i) => i !== idx)
                                            : [...prev, idx],
                                        )
                                      }
                                      className="mt-0.5 accent-[#6B46C1]"
                                    />
                                    <span className="break-words">{item.task}</span>
                                  </label>
                                  <span className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium ${statusMeta.className}`}>
                                    {statusMeta.label}
                                  </span>
                                </div>
                                <div className="space-y-0.5 text-[11px] opacity-90">
                                  <p>截止时间：{item.due_date || '原文未写明'}</p>
                                  {item.due_date_note && (
                                    <p className="text-amber-800 dark:text-amber-200">
                                      歧义提示：{item.due_date_note}
                                    </p>
                                  )}
                                  <p>格式要求：{item.format_requirement || '原文未写明'}</p>
                                  <p>提交方式：{item.submission_method || '原文未写明'}</p>
                                </div>
                                {item.quote && (
                                  <p className="border-l-2 border-current/20 pl-2 opacity-75">
                                    “{item.quote}”
                                  </p>
                                )}
                                <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5 text-[10px]">
                                  <button
                                    type="button"
                                    onClick={() => jumpToSourcePage(item.source_page)}
                                    className="font-medium text-sky-700 hover:underline dark:text-sky-300"
                                  >
                                    跳到第 {item.source_page} 页 ↗
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => handleSaveChecklistItem(item)}
                                    className="font-medium text-[#5B35B5] hover:underline dark:text-violet-300"
                                  >
                                    确认存为摘录
                                  </button>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {isPdfMime(session.mime) && pageCount > 0 && (
            <div
              data-testid="old-questions-matcher"
              className={
                'shrink-0 rounded-xl border text-xs ' +
                (dark ? 'border-slate-700/80 bg-slate-800/40' : 'border-slate-200 bg-slate-50/80')
              }
            >
              <button
                type="button"
                aria-expanded={questionPanelOpen}
                onClick={() => {
                  setQuestionPanelOpen((prev) => !prev);
                  setQuestionError('');
                }}
                className="flex w-full items-center justify-between gap-2 px-3 py-2 font-medium"
              >
                <span className="flex items-center gap-1.5">
                  <HelpCircle size={14} className="text-emerald-600 dark:text-emerald-400" />
                  新材料答旧问题（纯本机 · 已存 {savedQuestions.length} 题）
                </span>
                <span className="text-[11px] opacity-70">{questionPanelOpen ? '收起' : '展开'}</span>
              </button>

              {questionPanelOpen && (
                <div className="max-h-[42vh] space-y-2 overflow-y-auto border-t border-current/10 px-3 pb-3 pt-2.5">
                  <p className="text-[11px] opacity-75">
                    仅在内存中扫描前 {MAX_TEMP_QUESTION_SCAN_PAGES} 页本机文字层（零外发），关闭工作台自动销毁临时索引。
                  </p>
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      aria-label="补充临时待查问题"
                      placeholder="可选：补充一条想核对的问题…"
                      value={customQuestionInput}
                      onChange={(e) => setCustomQuestionInput(e.target.value)}
                      className="min-w-0 flex-1 rounded-lg border border-current/20 bg-transparent px-2.5 py-1.5 text-xs outline-none"
                    />
                  </div>
                  <button
                    type="button"
                    disabled={questionScanBusy}
                    onClick={() => void handleScanOldQuestions()}
                    className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-emerald-600/40 bg-emerald-500/10 px-3 py-1.5 text-xs font-medium text-emerald-700 hover:bg-emerald-500/15 disabled:opacity-45 dark:border-emerald-400/40 dark:text-emerald-300"
                  >
                    <CheckSquare size={13} />
                    {questionScanBusy ? '本机扫描中…' : '扫描本机文字找线索'}
                  </button>
                  {questionError && (
                    <p role="alert" className="text-[11px] text-red-700 dark:text-red-300">
                      {questionError}
                    </p>
                  )}
                  {questionCorpusMeta && (
                    <div className="rounded-lg bg-emerald-500/10 px-2.5 py-1.5 text-[11px] text-emerald-800 dark:text-emerald-200">
                      已在本机扫描 {questionCorpusMeta.scannedTextPages.length} 页文字层
                      {questionCorpusMeta.truncatedByPageLimit
                        ? `（文档共 ${questionCorpusMeta.totalPages} 页，仅扫描前 ${MAX_TEMP_QUESTION_SCAN_PAGES} 页）`
                        : ''}
                      {questionCorpusMeta.skippedScanOnlyPages.length > 0
                        ? `；跳过无文字扫描页：第 ${questionCorpusMeta.skippedScanOnlyPages.join('、')} 页`
                        : ''}
                      。
                    </div>
                  )}
                  {questionMatches.map((entry) => (
                    <div
                      key={entry.question.id}
                      className="space-y-1.5 rounded-lg border border-current/10 bg-white/75 p-2.5 text-[11px] dark:bg-black/25"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-1.5">
                        <p className="font-semibold">{entry.question.question}</p>
                        {entry.question.isUnanswered && (
                          <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] text-amber-800 dark:text-amber-200">
                            待补原文
                          </span>
                        )}
                      </div>
                      {entry.hits.length === 0 ? (
                        <p className="opacity-65">在已扫描的文字页中未找到明显线索。</p>
                      ) : (
                        entry.hits.map((hit, idx) => (
                          <div key={`${hit.pageNumber}-${idx}`} className="space-y-1 rounded bg-slate-400/10 p-2">
                            <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
                              <span className="font-semibold text-emerald-700 dark:text-emerald-300">
                                第 {hit.pageNumber} 页
                              </span>
                              {hit.matchedViaConfirmedTerm && (
                                <span className="rounded bg-[rgba(107,70,193,0.12)] px-1.5 py-0.5 text-[#5B35B5] dark:bg-[rgba(167,139,250,0.2)] dark:text-[#DDD6FE]">
                                  已确认词条：{hit.matchedViaConfirmedTerm}
                                </span>
                              )}
                            </div>
                            <p className="break-words opacity-90">{hit.snippet}</p>
                            <div className="flex flex-wrap items-center justify-between gap-2 text-[10px]">
                              <button
                                type="button"
                                onClick={() => jumpToSourcePage(hit.pageNumber)}
                                className="font-medium text-sky-700 hover:underline dark:text-sky-300"
                              >
                                跳到第 {hit.pageNumber} 页 ↗
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  handleSaveQuestionEvidence(
                                    entry.question.question,
                                    hit.snippet,
                                    hit.pageNumber,
                                  )
                                }
                                className="font-medium text-[#5B35B5] hover:underline dark:text-violet-300"
                              >
                                存为答案摘录
                              </button>
                            </div>
                          </div>
                        ))
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {activeHit ? (
            <div className="flex min-h-0 flex-1 flex-col gap-2.5 overflow-y-auto">
              <button
                type="button"
                onClick={() => setActiveHit(null)}
                className="flex w-fit items-center gap-1 text-xs font-medium text-[#6B46C1] dark:text-violet-300"
              >
                <ArrowLeft size={14} />
                返回对照列表（左侧保留第 {currentPage} 页）
              </button>
              <div className="space-y-1.5 rounded-xl bg-slate-400/10 p-3 text-xs leading-6">
                <p className="text-sm font-semibold">{activeDoc?.title || activeHit.title || activeHit.docId}</p>
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className={`rounded px-1.5 py-0.5 font-medium ${MATCH_BADGE_CLASSES[activeHit.matchType]}`}>
                    {SEARCH_MATCH_TYPE_LABELS[activeHit.matchType]}
                  </span>
                  <span className="opacity-70">{activeHit.provenance}</span>
                </div>
                <div className="whitespace-pre-wrap break-words pt-1 text-sm"><MathRichText text={activeHit.evidenceText} compact /></div>
              </div>
              {activeDoc?.raw_content && (
                <div className="space-y-1 rounded-xl border border-current/10 p-3 text-xs leading-6 opacity-85">
                  <p className="font-medium opacity-70">本机原文节选</p>
                  <p className="whitespace-pre-wrap break-words">
                    {activeDoc.raw_content.slice(0, 1200)}
                  </p>
                </div>
              )}
            </div>
          ) : (
            <>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void runLocalOnlySearch(query);
                }}
                className="flex shrink-0 items-center gap-2 rounded-xl border border-current/20 px-2.5"
              >
                <Search size={15} className="opacity-70" />
                <input
                  type="search"
                  aria-label="查询本机旧资料"
                  placeholder="划词或输入关键词查本机旧资料…"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  className="min-w-0 flex-1 bg-transparent py-2 text-xs outline-none"
                />
                <button
                  type="submit"
                  disabled={!query.trim() || searching}
                  className="shrink-0 rounded-lg bg-[#6B46C1] px-2.5 py-1 text-xs font-medium text-white disabled:opacity-40"
                >
                  {searching ? '…' : '查找'}
                </button>
              </form>

              <div className="flex shrink-0 items-center justify-between gap-2 text-[11px]">
                <select
                  aria-label="本机对照范围"
                  value={scopeMode === 'all' ? '__all__' : folderId}
                  onChange={(e) => {
                    const value = e.target.value;
                    if (value === '__all__') {
                      setScopeMode('all');
                    } else {
                      setScopeMode('folder');
                      setFolderId(value);
                    }
                  }}
                  className="rounded-lg border border-current/15 bg-transparent px-2 py-1 outline-none"
                >
                  <option value="__all__">全部个人库</option>
                  {folderOptions.map((f) => (
                    <option key={f.id} value={f.id}>
                      文件夹：{f.name}
                    </option>
                  ))}
                </select>
                <span className="opacity-70">范围：{activeScope.scopeLabel}</span>
              </div>

              {activeSelection && (
                <div className="shrink-0 space-y-2 rounded-xl border border-[rgba(107,70,193,0.28)] bg-[rgba(107,70,193,0.08)] p-3 text-xs dark:border-[rgba(167,139,250,0.32)] dark:bg-[rgba(167,139,250,0.12)]">
                  <div className="flex items-start justify-between gap-2">
                    <p className="line-clamp-3 break-words font-medium">
                      「{activeSelection.selectedText}」
                    </p>
                    <span className="shrink-0 opacity-70">第 {activeSelection.pageNumber} 页</span>
                  </div>
                  <input
                    type="text"
                    placeholder="可选：补充一句笔记…"
                    value={excerptNote}
                    onChange={(e) => setExcerptNote(e.target.value)}
                    className="w-full rounded-lg border border-current/15 bg-transparent px-2 py-1 text-xs outline-none"
                  />
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={handleSaveSingleExcerpt}
                      className="flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-[#6B46C1] px-2.5 py-1.5 font-medium text-white"
                    >
                      <BookmarkPlus size={14} />
                      只存这一句（原件未保存）
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setDisclosureOpen((prev) => !prev);
                        setEphemeralError('');
                      }}
                      className="flex items-center justify-center gap-1 rounded-lg border border-current/20 px-2.5 py-1.5 font-medium hover:bg-slate-500/10"
                    >
                      <Languages size={14} />
                      翻译这一段
                    </button>
                  </div>
                  {disclosureOpen && (
                    <div
                      data-testid="ephemeral-translation-disclosure"
                      className="space-y-2 rounded-lg border border-amber-500/35 bg-amber-500/10 p-2.5 text-[11px] leading-5"
                    >
                      <p className="font-semibold text-amber-800 dark:text-amber-200">
                        外发范围确认（确认前不会发送任何内容）
                      </p>
                      <p className="opacity-90">目标服务：{ephemeralDestinationLabel}</p>
                      <p className="line-clamp-3 break-words rounded bg-black/5 px-2 py-1 opacity-85 dark:bg-white/5">
                        将仅发送选区原文：{activeSelection.selectedText.slice(0, 3000)}
                      </p>
                      <p className="opacity-80">
                        译文仅在本次会话内存中展示，不入书架、不写数据库、不建向量索引。
                      </p>
                      <div className="flex flex-wrap items-center gap-2">
                        <select
                          aria-label="临时翻译目标语言"
                          value={ephemeralLang}
                          onChange={(e) => setEphemeralLang(e.target.value as TargetLang)}
                          className="rounded-md border border-current/20 bg-transparent px-2 py-1 text-[11px] outline-none"
                        >
                          {TARGET_LANG_OPTIONS.map((opt) => (
                            <option key={opt.value} value={opt.value}>
                              {opt.label}
                            </option>
                          ))}
                        </select>
                        <button
                          type="button"
                          disabled={ephemeralBusy}
                          onClick={() => void handleConfirmEphemeralTranslate()}
                          className="rounded-md bg-[#6B46C1] px-2.5 py-1 font-medium text-white disabled:opacity-45"
                        >
                          {ephemeralBusy ? '翻译中…' : '确认发送并翻译'}
                        </button>
                        <button
                          type="button"
                          onClick={() => setDisclosureOpen(false)}
                          className="rounded-md border border-current/20 px-2 py-1"
                        >
                          取消
                        </button>
                      </div>
                      {ephemeralError && (
                        <p role="alert" className="text-red-700 dark:text-red-300">
                          {ephemeralError}
                        </p>
                      )}
                    </div>
                  )}
                  {ephemeralResult && (
                    <div
                      data-testid="ephemeral-translation-result"
                      className="space-y-1 rounded-lg border border-cyan-500/30 bg-cyan-500/10 p-2.5 text-[11px] leading-5"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-cyan-800 dark:text-cyan-200">
                          临时译文（{ephemeralResult.lang} · 仅内存）
                        </span>
                        <button
                          type="button"
                          onClick={() => setEphemeralResult(null)}
                          className="opacity-70 hover:opacity-100"
                        >
                          清除
                        </button>
                      </div>
                      <MathRichText text={ephemeralResult.translatedText} compact />
                    </div>
                  )}
                </div>
              )}

              <div className="min-h-0 flex-1 space-y-2 overflow-y-auto overscroll-contain text-xs leading-5">
                {groups.map((group) => (
                  <button
                    key={group.docId}
                    type="button"
                    onClick={() => setActiveHit(group.primaryHit)}
                    className="block w-full space-y-1 rounded-xl bg-slate-400/10 p-3 text-left transition hover:bg-slate-400/15"
                  >
                    <p className="font-semibold">{group.title}</p>
                    <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                      <span
                        className={`rounded px-1.5 py-0.5 font-medium ${MATCH_BADGE_CLASSES[group.primaryHit.matchType]}`}
                      >
                        {SEARCH_MATCH_TYPE_LABELS[group.primaryHit.matchType]}
                      </span>
                      <span className="opacity-70">{group.primaryHit.provenance}</span>
                    </div>
                    <span className="block line-clamp-3 break-words opacity-85">
                      <MathRichText text={group.primaryHit.evidenceText} inline compact />
                    </span>
                  </button>
                ))}
                {!searching && query.trim() && groups.length === 0 && (
                  <p className="py-6 text-center opacity-70">
                    {activeScope.isEmptyFolder
                      ? `「${activeScope.scopeLabel}」内没有资料，未回退到全部个人库。`
                      : '本机资料中未找到相关内容。'}
                  </p>
                )}
                {!query.trim() && (
                  <p className="py-6 text-center opacity-65">
                    在左侧选中一段文字，或在上方输入关键词，即可对照本机旧讲义。
                  </p>
                )}
              </div>
            </>
          )}
        </aside>
      </div>
    </div>
  );
}
