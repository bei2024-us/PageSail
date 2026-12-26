import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  BookmarkPlus,
  BookOpen,
  Cloud,
  Languages,
  ListChecks,
  Search,
  ShieldCheck,
  StickyNote,
  X,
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
import { buildTempViewLookupOptions, type QuickLookupPayload } from '../lib/tempReadingBridge';
import {
  CHECKLIST_DATE_STATUS_META,
  buildChecklistExcerptInput,
  buildQuickLookupExcerptInput,
} from '../lib/ephemeralPageHelper';
import {
  processEphemeralPages,
  type EphemeralPageChecklistItem,
  type EphemeralPageResponse,
} from '../api/ephemeralPage';
import { addReaderAnnotation } from '../offline/readerAnnotations';
import {
  TARGET_LANG_OPTIONS,
  translateEphemeralSelection,
  type TargetLang,
} from '../api/translations';
import { loadByokConfig } from '../lib/byokPreferences';
import { MathRichText } from './MathRichText';
import { ActionChecklistItemCard } from './ActionChecklistItemCard';

export type QuickLookupSheetProps = {
  payload: QuickLookupPayload;
  docs: DocumentItem[];
  dark: boolean;
  onClose: () => void;
  onOpenDocument: (doc: DocumentItem) => void;
  onSaveAsLibraryNote: (text: string) => void;
};

const EMPTY_FILING: Filing = { folders: [], locations: {} };

const MATCH_BADGE_CLASSES: Record<SearchMatchType, string> = {
  literal: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300',
  translation_literal: 'bg-cyan-500/15 text-cyan-700 dark:text-cyan-300',
  confirmed_term:
    'bg-[rgba(107,70,193,0.12)] text-[#5B35B5] dark:bg-[rgba(167,139,250,0.18)] dark:text-[#DDD6FE]',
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

export default function QuickLookupSheet({
  payload,
  docs,
  dark,
  onClose,
  onOpenDocument,
  onSaveAsLibraryNote,
}: QuickLookupSheetProps) {
  const device = getOrCreateDeviceUUID();
  const filing = useMemo(() => loadSafeFiling(device), [device]);
  const visibleDocs = useMemo(() => docs.filter((d) => d.device_uuid === device), [docs, device]);
  const searchSeqRef = useRef(0);
  const cloudAbortRef = useRef<AbortController | null>(null);
  const translateAbortRef = useRef<AbortController | null>(null);
  const checklistAbortRef = useRef<AbortController | null>(null);

  const [query, setQuery] = useState(payload.text.trim());
  const queryRef = useRef(query);
  queryRef.current = query;
  const [scopeMode, setScopeMode] = useState<SearchScopeMode>('all');
  const [folderId, setFolderId] = useState('inbox');
  const [groups, setGroups] = useState<GroupedDocumentSearchResult[]>([]);
  const [searching, setSearching] = useState(false);
  const [usedCloud, setUsedCloud] = useState(false);
  const [activeHit, setActiveHit] = useState<UnifiedSearchHit | null>(null);
  const [excerptNote, setExcerptNote] = useState('');
  const [showNoteInput, setShowNoteInput] = useState(false);
  const [notice, setNotice] = useState('');

  const [translateDisclosureOpen, setTranslateDisclosureOpen] = useState(false);
  const [targetLang, setTargetLang] = useState<TargetLang>('zh-CN');
  const [translateBusy, setTranslateBusy] = useState(false);
  const [translatedResult, setTranslatedResult] = useState<{
    lang: TargetLang;
    text: string;
  } | null>(null);
  const [translateError, setTranslateError] = useState('');

  const [cloudDisclosureOpen, setCloudDisclosureOpen] = useState(false);
  const [cloudBusy, setCloudBusy] = useState(false);
  const [cloudError, setCloudError] = useState('');

  const [checklistDisclosureOpen, setChecklistDisclosureOpen] = useState(false);
  const [checklistBusy, setChecklistBusy] = useState(false);
  const [checklistResult, setChecklistResult] = useState<EphemeralPageResponse | null>(null);
  const [checklistError, setChecklistError] = useState('');

  const byokConfig = useMemo(() => loadByokConfig(undefined, device), [device]);
  const destinationLabel = useMemo(() => {
    if (byokConfig.enabled && byokConfig.model.trim()) {
      let host = byokConfig.baseUrl;
      try {
        host = new URL(byokConfig.baseUrl).host;
      } catch {
        // Fallback to raw baseUrl.
      }
      return `自定义模型（${byokConfig.model} @ ${host}）`;
    }
    return '平台默认模型（如未配置则需先在设置中填写 BYOK）';
  }, [byokConfig]);

  const folderOptions = useMemo(
    () => [{ id: 'inbox', name: '待整理' }, ...filing.folders],
    [filing.folders],
  );

  const activeScope = useMemo(
    () => resolveFolderScope(visibleDocs, filing, scopeMode, folderId),
    [visibleDocs, filing, scopeMode, folderId],
  );

  useEffect(
    () => () => {
      cloudAbortRef.current?.abort();
      cloudAbortRef.current = null;
      translateAbortRef.current?.abort();
      translateAbortRef.current = null;
      checklistAbortRef.current?.abort();
      checklistAbortRef.current = null;
      setCloudBusy(false);
      setTranslateBusy(false);
      setChecklistBusy(false);
    },
    [],
  );

  const runLocalSearch = useCallback(
    async (rawQuery: string) => {
      const trimmed = rawQuery.trim();
      const seq = searchSeqRef.current + 1;
      searchSeqRef.current = seq;
      cloudAbortRef.current?.abort();
      cloudAbortRef.current = null;
      setCloudBusy(false);
      setCloudError('');
      setUsedCloud(false);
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

  const runLocalSearchRef = useRef(runLocalSearch);
  runLocalSearchRef.current = runLocalSearch;
  const didMountScopeEffect = useRef(false);

  useEffect(() => {
    const trimmed = payload.text.trim();
    queryRef.current = trimmed;
    setQuery(trimmed);
    setActiveHit(null);
    setTranslatedResult(null);
    setTranslateError('');
    setCloudError('');
    setTranslateDisclosureOpen(false);
    setCloudDisclosureOpen(false);
    setChecklistDisclosureOpen(false);
    cloudAbortRef.current?.abort();
    cloudAbortRef.current = null;
    translateAbortRef.current?.abort();
    translateAbortRef.current = null;
    checklistAbortRef.current?.abort();
    checklistAbortRef.current = null;
    setTranslateBusy(false);
    setCloudBusy(false);
    setChecklistBusy(false);
    setExcerptNote('');
    setShowNoteInput(false);
    setUsedCloud(false);
    searchSeqRef.current += 1;
    setChecklistResult(null);
    setChecklistError('');
    setNotice('');
    void runLocalSearchRef.current(trimmed);
  }, [payload]);

  useEffect(() => {
    if (!didMountScopeEffect.current) {
      didMountScopeEffect.current = true;
      return;
    }
    void runLocalSearchRef.current(queryRef.current);
  }, [scopeMode, folderId]);

  const handleQueryChange = (nextValue: string) => {
    setQuery(nextValue);
    setActiveHit(null);
    setTranslateDisclosureOpen(false);
    setCloudDisclosureOpen(false);
    setChecklistDisclosureOpen(false);
    setTranslatedResult(null);
    setChecklistResult(null);
    setTranslateError('');
    setCloudError('');
    setChecklistError('');
    translateAbortRef.current?.abort();
    translateAbortRef.current = null;
    cloudAbortRef.current?.abort();
    cloudAbortRef.current = null;
    checklistAbortRef.current?.abort();
    checklistAbortRef.current = null;
    setTranslateBusy(false);
    setCloudBusy(false);
    setChecklistBusy(false);
    searchSeqRef.current += 1;
  };

  const handleSaveExcerpt = () => {
    const trimmed = query.trim();
    if (!trimmed) return;
    const saved = addReaderAnnotation(
      buildQuickLookupExcerptInput(trimmed, excerptNote, payload.sourceLabel || '外部划词查库'),
    );
    if (saved) {
      setExcerptNote('');
      setShowNoteInput(false);
      setNotice('已存为独立摘录（原件未保存），可在书架搜索中找回。');
    } else {
      setNotice('未能保存摘录，请检查本机存储空间。');
    }
  };

  const handleConfirmTranslate = async () => {
    const trimmed = query.trim();
    if (!trimmed || translateBusy) return;
    translateAbortRef.current?.abort();
    translateAbortRef.current = null;
    setTranslateBusy(false);
    const controller = new AbortController();
    translateAbortRef.current = controller;
    setTranslateBusy(true);
    setTranslateError('');
    try {
      const res = await translateEphemeralSelection(
        {
          text: trimmed.slice(0, 3000),
          target_lang: targetLang,
        },
        { userConfirmedDisclosure: true, signal: controller.signal },
      );
      if (controller.signal.aborted) return;
      setTranslatedResult({ lang: res.target_lang, text: res.translated_text });
      setTranslateDisclosureOpen(false);
    } catch (err) {
      if (controller.signal.aborted) return;
      setTranslateError(err instanceof Error ? err.message : '临时翻译失败，请稍后重试。');
    } finally {
      if (translateAbortRef.current === controller) {
        translateAbortRef.current = null;
        setTranslateBusy(false);
      }
    }
  };

  const handleConfirmCloudSearch = async () => {
    const trimmed = query.trim();
    if (!trimmed || cloudBusy) return;
    cloudAbortRef.current?.abort();
    cloudAbortRef.current = null;
    setCloudBusy(false);
    const controller = new AbortController();
    cloudAbortRef.current = controller;
    const seq = searchSeqRef.current + 1;
    searchSeqRef.current = seq;
    setCloudBusy(true);
    setCloudError('');
    try {
      const result = await runShelfSemanticSearch({
        docs: visibleDocs,
        filing,
        query: trimmed,
        mode: 'combined',
        tab: '全部',
        scopeMode,
        folderId,
        deviceUuid: device,
        allowCloud: true,
        allowCloudTranslationSearch: false,
        signal: controller.signal,
      });
      if (controller.signal.aborted || searchSeqRef.current !== seq) return;
      setGroups(result.groups);
      setUsedCloud(true);
      setCloudDisclosureOpen(false);
    } catch (err) {
      if (controller.signal.aborted) return;
      setCloudError(err instanceof Error ? err.message : '联网语义检索失败，已保留本机结果。');
    } finally {
      if (cloudAbortRef.current === controller) {
        cloudAbortRef.current = null;
        setCloudBusy(false);
      }
    }
  };

  const handleConfirmChecklist = async () => {
    const trimmed = query.trim();
    if (!trimmed || checklistBusy) return;
    checklistAbortRef.current?.abort();
    checklistAbortRef.current = null;
    setChecklistBusy(false);
    const controller = new AbortController();
    checklistAbortRef.current = controller;
    setChecklistBusy(true);
    setChecklistError('');
    try {
      const res = await processEphemeralPages(
        {
          mode: 'checklist',
          pages: [{ page_number: 1, text: trimmed.slice(0, 8000) }],
          file_name: payload.sourceLabel || '外部划词通知',
        },
        { userConfirmedDisclosure: true, signal: controller.signal },
      );
      if (controller.signal.aborted) return;
      setChecklistResult(res);
      setChecklistDisclosureOpen(false);
    } catch (err) {
      if (controller.signal.aborted) return;
      setChecklistError(err instanceof Error ? err.message : '行动清单提取失败，请稍后重试。');
    } finally {
      if (checklistAbortRef.current === controller) {
        checklistAbortRef.current = null;
        setChecklistBusy(false);
      }
    }
  };

  const handleSaveChecklistExcerpt = (item: EphemeralPageChecklistItem) => {
    const saved = addReaderAnnotation(
      buildChecklistExcerptInput(item, {
        fileName: payload.sourceLabel || '外部划词通知',
        coverageLabel: '外部划词通知',
      }),
    );
    if (saved) {
      setNotice(`已保存任务「${item.task}」（原件未保存），可在书架搜索找回。`);
    } else {
      setNotice('未能保存任务，请检查本机存储空间。');
    }
  };

  const activeDoc = activeHit
    ? visibleDocs.find((d) => d.id === activeHit.docId) ?? null
    : null;

  return (
    <div
      className="fixed inset-0 z-[203] flex items-end justify-center bg-black/45 p-0 sm:items-center sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label="外部划词快查抽屉"
      data-testid="quick-lookup-sheet"
    >
      <div
        className={
          'flex max-h-[88dvh] w-full flex-col overflow-hidden rounded-t-3xl border shadow-2xl sm:max-w-xl sm:rounded-3xl ' +
          (dark
            ? 'border-slate-700/80 bg-[#1a1d24] text-slate-100'
            : 'border-slate-200 bg-white text-slate-800')
        }
      >
        <div className="mx-auto mt-2 h-1 w-10 rounded-full bg-slate-400/40 sm:hidden" />

        <header className="flex shrink-0 items-center justify-between gap-2 border-b border-current/10 px-4 py-3">
          <div className="min-w-0">
            <h2 className="truncate text-sm font-semibold">用页航查资料</h2>
            <p className="text-[11px] opacity-70">
              {payload.entryType === 'process_text' ? '来自外部应用选中文字' : '划词快查'}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭快查抽屉"
            className="rounded-xl p-2 hover:bg-slate-500/15"
          >
            <X size={18} />
          </button>
        </header>

        <div className="shrink-0 space-y-2 border-b border-current/10 px-4 py-2.5">
          <div className="flex items-center gap-2 rounded-xl bg-emerald-500/10 px-3 py-1.5 text-[11px] font-medium text-emerald-700 dark:text-emerald-300">
            <ShieldCheck size={14} className="shrink-0" />
            <span>
              {usedCloud
                ? '已查云端 · 仅本次会话（未写入书架或日志）'
                : '外部划词快查 · 默认仅查本机个人库 · 零云端外发'}
            </span>
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              void runLocalSearch(query);
            }}
            className="flex items-center gap-2 rounded-xl border border-current/20 px-2.5"
          >
            <Search size={15} className="shrink-0 opacity-70" />
            <input
              type="search"
              aria-label="快查关键词"
              value={query}
              onChange={(e) => handleQueryChange(e.target.value)}
              placeholder="输入关键词查询本机个人库…"
              className="min-w-0 flex-1 bg-transparent py-2 text-xs outline-none"
            />
            <button
              type="submit"
              disabled={!query.trim() || searching}
              className="shrink-0 rounded-lg bg-[#6B46C1] px-2.5 py-1 text-xs font-medium text-white disabled:opacity-40"
            >
              {searching ? '…' : '查本机'}
            </button>
          </form>

          <div className="flex items-center justify-between gap-2 text-[11px]">
            <select
              aria-label="快查范围"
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
            <span className="truncate opacity-70">范围：{activeScope.scopeLabel}</span>
          </div>
        </div>

        {notice && (
          <div
            role="status"
            className="shrink-0 border-b border-teal-500/25 bg-teal-500/10 px-4 py-2 text-xs text-teal-800 dark:text-teal-200"
          >
            {notice}
          </div>
        )}

        <div className="min-h-0 flex-1 space-y-2 overflow-y-auto overscroll-contain px-4 py-3 text-xs leading-5">
          {translatedResult && (
            <div
              data-testid="quick-lookup-translation-result"
              className="space-y-1 rounded-xl border border-cyan-500/30 bg-cyan-500/10 p-3 text-xs leading-5"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-cyan-800 dark:text-cyan-200">
                  临时译文（{translatedResult.lang} · 仅内存）
                </span>
                <button
                  type="button"
                  onClick={() => setTranslatedResult(null)}
                  className="text-[11px] opacity-70 hover:opacity-100"
                >
                  清除
                </button>
              </div>
              <MathRichText text={translatedResult.text} compact />
            </div>
          )}

          {translateDisclosureOpen && (
            <div
              data-testid="quick-lookup-translate-disclosure"
              className="space-y-2 rounded-xl border border-amber-500/35 bg-amber-500/10 p-3 text-[11px] leading-5"
            >
              <p className="font-semibold text-amber-800 dark:text-amber-200">
                外发范围确认（确认前不会发送任何内容）
              </p>
              <p className="opacity-90">目标服务：{destinationLabel}</p>
              <p className="line-clamp-3 break-words rounded bg-black/5 px-2 py-1 opacity-85 dark:bg-white/5">
                将仅发送：{query.trim().slice(0, 3000)}
              </p>
              <p className="opacity-80">译文仅在本次会话内存中展示，不入书架、不写数据库、不建向量索引。</p>
              <div className="flex flex-wrap items-center gap-2">
                <select
                  aria-label="临时翻译目标语言"
                  value={targetLang}
                  onChange={(e) => setTargetLang(e.target.value as TargetLang)}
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
                  disabled={translateBusy || !query.trim()}
                  onClick={() => void handleConfirmTranslate()}
                  className="rounded-md bg-[#6B46C1] px-2.5 py-1 font-medium text-white disabled:opacity-45"
                >
                  {translateBusy ? '翻译中…' : '确认发送并翻译'}
                </button>
                <button
                  type="button"
                  onClick={() => setTranslateDisclosureOpen(false)}
                  className="rounded-md border border-current/20 px-2 py-1"
                >
                  取消
                </button>
              </div>
              {translateError && (
                <p role="alert" className="text-red-700 dark:text-red-300">
                  {translateError}
                </p>
              )}
            </div>
          )}

          {checklistDisclosureOpen && (
            <div
              data-testid="quick-lookup-checklist-disclosure"
              className="space-y-2 rounded-xl border border-amber-500/35 bg-amber-500/10 p-3 text-[11px] leading-5"
            >
              <p className="font-semibold text-amber-800 dark:text-amber-200">
                提取行动清单确认（确认前不会发送任何内容）
              </p>
              <p className="opacity-90">目标服务：{destinationLabel}</p>
              <p className="line-clamp-3 break-words rounded bg-black/5 px-2 py-1 opacity-85 dark:bg-white/5">
                将仅发送：{query.trim().slice(0, 8000)}
              </p>
              <p className="opacity-80">仅在内存中提取任务与截止时间提醒，不自动保存、不写库、不建向量索引。</p>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={checklistBusy || !query.trim()}
                  onClick={() => void handleConfirmChecklist()}
                  className="rounded-md bg-[#6B46C1] px-2.5 py-1 font-medium text-white disabled:opacity-45"
                >
                  {checklistBusy ? '提取中…' : '确认发送并提取'}
                </button>
                <button
                  type="button"
                  onClick={() => setChecklistDisclosureOpen(false)}
                  className="rounded-md border border-current/20 px-2 py-1"
                >
                  取消
                </button>
              </div>
              {checklistError && (
                <p role="alert" className="text-red-700 dark:text-red-300">
                  {checklistError}
                </p>
              )}
            </div>
          )}

          {checklistResult && (
            <div
              data-testid="quick-lookup-checklist-result"
              className="space-y-2 rounded-xl border border-cyan-500/30 bg-cyan-500/10 p-3 text-[11px] leading-5"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-cyan-800 dark:text-cyan-200">
                  行动清单 · 仅内存（未落库，请人工核对）
                </span>
                <button
                  type="button"
                  onClick={() => setChecklistResult(null)}
                  className="opacity-70 hover:opacity-100"
                >
                  清除
                </button>
              </div>
              <MathRichText text={checklistResult.content} compact />
              {(checklistResult.checklist_items ?? []).map((item, idx) => {
                const statusMeta =
                  CHECKLIST_DATE_STATUS_META[item.due_date_status] ??
                  CHECKLIST_DATE_STATUS_META.unspecified;
                return (
                  <ActionChecklistItemCard
                    key={`${item.task}-${idx}`}
                    {...item}
                    statusMeta={statusMeta}
                    onSaveExcerpt={() => handleSaveChecklistExcerpt(item)}
                  />
                );
              })}
            </div>
          )}

          {cloudDisclosureOpen && (
            <div
              data-testid="quick-lookup-cloud-disclosure"
              className="space-y-2 rounded-xl border border-amber-500/35 bg-amber-500/10 p-3 text-[11px] leading-5"
            >
              <p className="font-semibold text-amber-800 dark:text-amber-200">
                联网语义深查确认（确认前不会发送任何内容）
              </p>
              <p className="opacity-90">查询范围：{activeScope.scopeLabel}</p>
              <p className="line-clamp-3 break-words rounded bg-black/5 px-2 py-1 opacity-85 dark:bg-white/5">
                将发送查询词：{query.trim()}
              </p>
              <p className="opacity-80">仅调用云端语义检索接口，不保存选中原文为书架文档。</p>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={cloudBusy || !query.trim()}
                  onClick={() => void handleConfirmCloudSearch()}
                  className="rounded-md bg-[#6B46C1] px-2.5 py-1 font-medium text-white disabled:opacity-45"
                >
                  {cloudBusy ? '检索中…' : '确认联网检索'}
                </button>
                <button
                  type="button"
                  onClick={() => setCloudDisclosureOpen(false)}
                  className="rounded-md border border-current/20 px-2 py-1"
                >
                  取消
                </button>
              </div>
              {cloudError && (
                <p role="alert" className="text-red-700 dark:text-red-300">
                  {cloudError}
                </p>
              )}
            </div>
          )}

          {activeHit ? (
            <div className="space-y-2.5">
              <button
                type="button"
                onClick={() => setActiveHit(null)}
                className="flex items-center gap-1 text-xs font-medium text-[#6B46C1] dark:text-violet-300"
              >
                <ArrowLeft size={14} />
                返回结果列表
              </button>
              <div className="space-y-2 rounded-xl bg-slate-400/10 p-3">
                <p className="text-sm font-semibold">{activeDoc?.title || activeHit.title || activeHit.docId}</p>
                <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                  <span className={`rounded px-1.5 py-0.5 font-medium ${MATCH_BADGE_CLASSES[activeHit.matchType]}`}>
                    {SEARCH_MATCH_TYPE_LABELS[activeHit.matchType]}
                  </span>
                  <span className="opacity-70">{activeHit.provenance}</span>
                </div>
                <div className="whitespace-pre-wrap break-words text-sm leading-6">
                  <MathRichText text={activeHit.evidenceText} compact />
                </div>
                {activeDoc && (
                  <button
                    type="button"
                    onClick={() => onOpenDocument(activeDoc)}
                    className="mt-1 inline-flex items-center gap-1.5 rounded-lg bg-[#6B46C1] px-3 py-1.5 text-xs font-medium text-white"
                  >
                    <BookOpen size={14} />
                    打开原文
                  </button>
                )}
              </div>
            </div>
          ) : (
            <>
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
                    : '本机个人库中未找到相关内容，可尝试点击下方「联网语义深查」或存为摘录。'}
                </p>
              )}
              {!query.trim() && (
                <p className="py-6 text-center opacity-65">输入要查询的句子或术语即可查本机旧资料。</p>
              )}
            </>
          )}
        </div>

        <footer className="shrink-0 space-y-2 border-t border-current/10 px-4 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-2.5">
          {showNoteInput && (
            <div className="flex items-center gap-2">
              <input
                type="text"
                placeholder="可选：补充一句笔记…"
                value={excerptNote}
                onChange={(e) => setExcerptNote(e.target.value)}
                className="min-w-0 flex-1 rounded-lg border border-current/20 bg-transparent px-2.5 py-1.5 text-xs outline-none"
              />
              <button
                type="button"
                onClick={handleSaveExcerpt}
                disabled={!query.trim()}
                className="shrink-0 rounded-lg bg-[#6B46C1] px-3 py-1.5 text-xs font-medium text-white disabled:opacity-40"
              >
                保存
              </button>
            </div>
          )}
          <div className="grid grid-cols-2 gap-2 text-xs sm:grid-cols-5">
            <button
              type="button"
              disabled={!query.trim()}
              onClick={() => (showNoteInput ? handleSaveExcerpt() : setShowNoteInput(true))}
              className="flex min-h-[40px] items-center justify-center gap-1 rounded-xl bg-[#6B46C1] px-2 font-medium text-white disabled:opacity-40"
            >
              <BookmarkPlus size={14} />
              <span>存为摘录</span>
            </button>
            <button
              type="button"
              disabled={!query.trim()}
              onClick={() => {
                setCloudDisclosureOpen(false);
                setChecklistDisclosureOpen(false);
                setTranslateDisclosureOpen((prev) => !prev);
                setTranslateError('');
              }}
              className="flex min-h-[40px] items-center justify-center gap-1 rounded-xl border border-current/20 px-2 font-medium hover:bg-slate-500/10 disabled:opacity-40"
            >
              <Languages size={14} />
              <span>临时翻译</span>
            </button>
            <button
              type="button"
              data-testid="quick-lookup-checklist-btn"
              disabled={!query.trim()}
              onClick={() => {
                setCloudDisclosureOpen(false);
                setTranslateDisclosureOpen(false);
                setChecklistDisclosureOpen((prev) => !prev);
                setChecklistError('');
              }}
              className="flex min-h-[40px] items-center justify-center gap-1 rounded-xl border border-current/20 px-2 font-medium hover:bg-slate-500/10 disabled:opacity-40"
            >
              <ListChecks size={14} />
              <span>提取清单</span>
            </button>
            <button
              type="button"
              disabled={!query.trim()}
              onClick={() => {
                setTranslateDisclosureOpen(false);
                setChecklistDisclosureOpen(false);
                setCloudDisclosureOpen((prev) => !prev);
                setCloudError('');
              }}
              className="flex min-h-[40px] items-center justify-center gap-1 rounded-xl border border-current/20 px-2 font-medium hover:bg-slate-500/10 disabled:opacity-40"
            >
              <Cloud size={14} />
              <span>联网深查</span>
            </button>
            <button
              type="button"
              disabled={!query.trim()}
              onClick={() => onSaveAsLibraryNote(query.trim())}
              className="col-span-2 flex min-h-[40px] items-center justify-center gap-1 rounded-xl border border-current/20 px-2 font-medium hover:bg-slate-500/10 disabled:opacity-40 sm:col-span-1"
            >
              <StickyNote size={14} />
              <span>存为笔记</span>
            </button>
          </div>
        </footer>
      </div>
    </div>
  );
}
