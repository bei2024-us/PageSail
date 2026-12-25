import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  BookmarkPlus,
  Clock,
  Languages,
  Search,
  ShieldCheck,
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
import type { LocalPdfSelectionContext } from '../lib/localPdfSession';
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

  const [currentPage, setCurrentPage] = useState(1);
  const [pageCount, setPageCount] = useState(0);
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
    },
    [],
  );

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

      <div className="grid min-h-0 flex-1 grid-cols-1 gap-3 overflow-hidden p-3 md:grid-cols-[minmax(0,1.25fr)_minmax(320px,0.9fr)] sm:p-4">
        {/* Left pane: source document kept mounted so currentPage survives right-pane inspection */}
        <section className="flex min-h-[42vh] min-w-0 flex-col overflow-hidden md:min-h-0">
          {isPdfMime(session.mime) && session.source ? (
            <LocalPdfViewer
              source={session.source}
              fileName={session.fileName}
              dark={dark}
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

        {/* Right pane: local-only lookup + single-excerpt capture */}
        <aside
          className={
            'flex min-h-[38vh] min-w-0 flex-col gap-3 overflow-hidden rounded-2xl border p-3.5 md:min-h-0 ' +
            (dark ? 'border-slate-700/70 bg-[#1a1d24]' : 'border-slate-200 bg-white')
          }
        >
          <div className="flex shrink-0 items-center gap-2 rounded-xl bg-emerald-500/10 px-3 py-2 text-[11px] font-medium text-emerald-700 dark:text-emerald-300">
            <ShieldCheck size={14} className="shrink-0" />
            <span>仅查本机旧资料 · 零云端外发 · 原件未入书架</span>
          </div>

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
