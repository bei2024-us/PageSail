import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowUpRight, BookMarked, ChevronDown, ChevronUp, Search, X } from 'lucide-react';
import type { DocumentItem } from '../types/document';
import type { SourceOrigin } from '../types/rag';
import { getOrCreateDeviceUUID } from '../utils/device';
import { loadFiling, type Filing } from '../lib/folders';
import {
  addReaderAnnotation,
  attachMemorySource,
  formatAnnotationSourceLabel,
  isUnarchivedAnnotation,
  listReadingMemories,
} from '../offline/readerAnnotations';
import { listConfirmedTerms } from '../offline/terminologyStore';
import {
  SEARCH_MATCH_TYPE_LABELS,
  SOURCE_ORIGIN_LABELS,
  collectLiteralHits,
  collectLocalTranslationHits,
  fuseAndGroupSearchHits,
  matchMemories,
  resolveFolderScope,
  runShelfSemanticSearch,
  type GroupedDocumentSearchResult,
  type SearchMatchType,
  type SearchMode,
  type SearchScopeMode,
  type ShelfSemanticSearchResult,
  type UnifiedSearchHit,
} from '../lib/libraryLookup';
import { buildConnections } from '../offline/connections';
import { TerminologyManagerModal } from './TerminologyManagerModal';
import { MathRichText } from './MathRichText';

type Props = {
  docs: DocumentItem[];
  dark: boolean;
  historyFirst: boolean;
  initialFolderId?: string;
  close: () => void;
  open: (id: string, excerpt: string, paragraphId?: string | null, paragraphIndex?: number) => Promise<void>;
};

const MATCH_BADGE_CLASSES: Record<SearchMatchType, string> = {
  literal: 'bg-[var(--ps-success-soft)] text-[var(--ps-success)]',
  translation_literal: 'bg-[var(--ps-accent-soft)] text-[var(--ps-accent)]',
  confirmed_term: 'bg-[var(--ps-warm-soft)] text-[var(--ps-warm-ink)]',
  semantic: 'bg-[var(--ps-accent-soft)] text-[var(--ps-accent)]',
  relation: 'bg-[var(--ps-warn-soft)] text-[var(--ps-warn)]',
};

const ORIGIN_BADGE_CLASSES: Record<SourceOrigin, string> = {
  original_doc: 'bg-[var(--ps-surface-tint)] text-[var(--ps-ink-secondary)]',
  user_note: 'bg-[var(--ps-success-soft)] text-[var(--ps-success)]',
  ai_verified_note: 'bg-[var(--ps-accent-soft)] text-[var(--ps-accent)]',
};

const EMPTY_FILING: Filing = { folders: [], locations: {} };

const loadSafeFiling = (device: string): Filing => {
  try {
    return loadFiling(`pagesail.folders.v1:${device}`, EMPTY_FILING);
  } catch {
    return EMPTY_FILING;
  }
};

export function LibraryLookup({ docs, dark, historyFirst, initialFolderId, close, open }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const requestSeqRef = useRef(0);
  const abortControllerRef = useRef<AbortController | null>(null);

  const device = getOrCreateDeviceUUID();
  const filing = useMemo(() => loadSafeFiling(device), [device]);

  const [query, setQuery] = useState('');
  const [submittedQuery, setSubmittedQuery] = useState('');
  const [tab, setTab] = useState(historyFirst ? '联想记录' : '全部');
  const [mode, setMode] = useState<SearchMode>('combined');
  const [scopeMode, setScopeMode] = useState<SearchScopeMode>(
    initialFolderId ? 'folder' : 'all',
  );
  const [folderId, setFolderId] = useState<string>(initialFolderId || 'inbox');
  const [allowCloud, setAllowCloud] = useState(false);
  const [isSearching, setIsSearching] = useState(false);
  const [semanticResult, setSemanticResult] = useState<{ result: ShelfSemanticSearchResult; key: string } | null>(null);
  const [expandedDocIds, setExpandedDocIds] = useState<Set<string>>(() => new Set());
  const [expandedBilingualKeys, setExpandedBilingualKeys] = useState<Set<string>>(() => new Set());
  const [checking, setChecking] = useState('');
  const [feedback, setFeedback] = useState('');
  const [revision, setRevision] = useState(0);
  const [terminologyOpen, setTerminologyOpen] = useState(false);

  const visible = useMemo(() => docs.filter((d) => d.device_uuid === device), [docs, device]);
  const titles = useMemo(() => new Map(visible.map((d) => [d.id, d.title])), [visible]);
  const archivedDocIds = useMemo(() => new Set(titles.keys()), [titles]);
  const [domain, setDomain] = useState('');
  const confirmedTerms = useMemo(
    () => listConfirmedTerms({ status: 'confirmed', deviceUuid: device }),
    [device, revision],
  );

  const confirmedTermCount = confirmedTerms.length;
  const domains = useMemo(() => {
    const distinct = new Map<string, string>();
    for (const term of confirmedTerms) {
      const name = term.domain?.trim();
      if (name) distinct.set(name.toLowerCase(), name);
    }
    return [...distinct.values()];
  }, [confirmedTerms]);
  const selectedDomain = domains.includes(domain) ? domain : '';

  const folderOptions = useMemo(
    () => [{ id: 'inbox', name: '待整理' }, ...filing.folders],
    [filing.folders],
  );

  const activeScope = useMemo(
    () => resolveFolderScope(visible, filing, scopeMode, folderId),
    [visible, filing, scopeMode, folderId],
  );
  const buildSearchKey = useCallback((value: string, searchMode = mode, searchTab = tab, searchScopeMode = scopeMode, searchFolderId = folderId, searchAllowCloud = allowCloud) =>
    JSON.stringify([value.trim(), searchMode, searchTab, searchScopeMode, searchFolderId, searchAllowCloud, selectedDomain]),
  [allowCloud, folderId, mode, scopeMode, selectedDomain, tab]);
  const currentSearchKey = buildSearchKey(query);

  const records = useMemo(() => {
    // M2: apply folder scope strictly to the reading memories panel too.
    if (scopeMode === 'folder') {
      const scopedIds = new Set(activeScope.scopedDocs.map((d) => d.id));
      return listReadingMemories(scopedIds).filter((m) => !isUnarchivedAnnotation(m));
    }
    return listReadingMemories(new Set(titles.keys()));
  }, [activeScope.scopedDocs, scopeMode, titles, revision]);
  const memories = useMemo(() => matchMemories(records, titles, query), [records, titles, query]);

  const instantGroups = useMemo<GroupedDocumentSearchResult[]>(() => {
    if (!query.trim() || tab === '联想记录' || activeScope.isEmptyFolder) return [];
    const scopedDocsById = new Map(activeScope.scopedDocs.map((doc) => [doc.id, doc]));
    const literalHits = collectLiteralHits(activeScope.scopedDocs, query, tab);
    const translationHits =
      tab === '全部' || tab === '资料'
        ? collectLocalTranslationHits(activeScope.scopedDocs, query, { deviceUuid: device })
        : [];
    return fuseAndGroupSearchHits([literalHits, translationHits], scopedDocsById);
  }, [activeScope, device, query, tab]);

  const usingSemanticResult =
    Boolean(submittedQuery.trim()) &&
    submittedQuery.trim() === query.trim() &&
    semanticResult !== null &&
    semanticResult.key === currentSearchKey;

  const displayedGroups = usingSemanticResult ? semanticResult.result.groups : instantGroups;
  const count = tab === '联想记录' ? 0 : displayedGroups.length;
  const showMemory = tab === '全部' || tab === '联想记录';

  const active = memories.find((m) => m.id === checking);
  const suggestions = useMemo(() => {
    if (!active) return [];
    return buildConnections(visible, device, active.docId)(
      `${active.question.slice(0, 220)} ${active.selectedText.slice(0, 130)} ${active.note}`,
    ).slice(0, 3);
  }, [active, device, visible]);

  const runSearch = useCallback(
    async (rawQuery: string) => {
      const trimmed = rawQuery.trim();
      abortControllerRef.current?.abort();
      const seq = requestSeqRef.current + 1;
      requestSeqRef.current = seq;

      if (!trimmed || tab === '联想记录') {
        setSubmittedQuery('');
        setSemanticResult(null);
        setIsSearching(false);
        return;
      }

      const controller = new AbortController();
      abortControllerRef.current = controller;
      setSubmittedQuery(trimmed);
      setIsSearching(true);
      setFeedback('');

      try {
        const result = await runShelfSemanticSearch({
          docs: visible,
          filing,
          query: trimmed,
          mode,
          tab,
          scopeMode,
          folderId,
          allowCloud,
          deviceUuid: device,
          domain: selectedDomain || undefined,
          memories: records,
          signal: controller.signal,
        });
        if (requestSeqRef.current !== seq) return;
        setSemanticResult({ result, key: buildSearchKey(trimmed) });
      } catch (error) {
        if (error instanceof DOMException && error.name === 'AbortError') return;
        if (error instanceof Error && error.name === 'AbortError') return;
        if (requestSeqRef.current === seq) {
          setFeedback(error instanceof Error ? error.message : '检索失败，请稍后重试。');
        }
      } finally {
        if (requestSeqRef.current === seq) {
          setIsSearching(false);
        }
      }
    },
    [allowCloud, buildSearchKey, device, filing, folderId, mode, records, scopeMode, selectedDomain, tab, visible],
  );

  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => {
      abortControllerRef.current?.abort();
      el.close();
    };
  }, []);

  useEffect(() => {
    if (submittedQuery.trim() && submittedQuery.trim() === query.trim()) {
      void runSearch(submittedQuery);
    }
  }, [allowCloud, folderId, mode, revision, scopeMode, selectedDomain, tab]);

  const toggleExpandDoc = (docId: string) => {
    setExpandedDocIds((prev) => {
      const next = new Set(prev);
      if (next.has(docId)) next.delete(docId);
      else next.add(docId);
      return next;
    });
  };

  const toggleExpandBilingual = (key: string) => {
    setExpandedBilingualKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const renderBilingualToggle = (hit: UnifiedSearchHit, key: string) => {
    if (!hit.translatedText) return null;
    const hasDistinctOriginal =
      Boolean(hit.originalExcerpt) && hit.originalExcerpt!.trim() !== hit.translatedText.trim();
    if (!hasDistinctOriginal && hit.matchType !== 'translation_literal') return null;
    const isOpen = expandedBilingualKeys.has(key);
    return (
      <div className="space-y-1.5 pt-1">
        <button
          type="button"
          onClick={() => toggleExpandBilingual(key)}
          className="text-[11px] font-medium text-cyan-700 hover:underline dark:text-cyan-300"
        >
          {isOpen ? '收起原译文对照' : '展开原译文对照'}
        </button>
        {isOpen && (
          <div className="space-y-1.5 rounded-lg border border-current/10 bg-black/[0.02] p-2 text-xs dark:bg-white/[0.03]">
            {hit.originalExcerpt && (
              <div>
                <span className="mr-1.5 rounded bg-slate-500/15 px-1 py-0.5 text-[10px] opacity-80">
                  原文
                </span>
                <MathRichText text={hit.originalExcerpt} compact />
              </div>
            )}
            <div>
              <span className="mr-1.5 rounded bg-cyan-500/15 px-1 py-0.5 text-[10px] text-cyan-700 dark:text-cyan-300">
                译文
              </span>
              <MathRichText text={hit.translatedText} compact />
            </div>
          </div>
        )}
      </div>
    );
  };

  const handleOpenHit = (hit: UnifiedSearchHit) => {
    if (hit.docId.startsWith('memory:')) {
      setFeedback('该条为独立学习记忆，无对应归档原件可打开。');
      return;
    }
    const fallbackExcerpt = hit.anchorText || hit.evidenceText;
    void open(hit.docId, fallbackExcerpt, hit.anchorId ?? null);
  };

  const handleSaveUnansweredQuestion = () => {
    const trimmed = query.trim();
    if (!trimmed) return;
    const saved = addReaderAnnotation({
      sourceUnarchived: true,
      paragraphIndex: 0,
      kind: 'qa_excerpt',
      question: trimmed,
      note: '待补原文',
    });
    if (saved) {
      setRevision((v) => v + 1);
      setFeedback('已先记下问题，导入新资料后可继续查找。');
    } else {
      setFeedback('未能保存问题，请检查本机存储。');
    }
  };

  const channelLabel = usingSemanticResult
    ? semanticResult.result.cloudQueried
      ? '已联网查找'
      : semanticResult.result.localVectorUsed
        ? '可离线查找'
        : '仅本机'
    : '仅本机';

  const renderHitMeta = (hit: UnifiedSearchHit, docPreviewOnly?: boolean) => {
    const origin = hit.sourceOrigin ?? 'original_doc';
    return (
      <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
        <span className={`rounded-md px-1.5 py-0.5 font-medium ${MATCH_BADGE_CLASSES[hit.matchType]}`}>
          {SEARCH_MATCH_TYPE_LABELS[hit.matchType]}
        </span>
        <span className={`rounded-md px-1.5 py-0.5 ${ORIGIN_BADGE_CLASSES[origin]}`}>
          {SOURCE_ORIGIN_LABELS[origin]}
        </span>
        <span className="opacity-70">{hit.provenance}</span>
        {(hit.previewOnly || docPreviewOnly) && (
          <span className="rounded bg-slate-500/15 px-1.5 py-0.5 opacity-80">仅搜摘要</span>
        )}
      </div>
    );
  };

  return (
    <dialog
      ref={dialog}
      onCancel={close}
      aria-label="搜索与联想记录"
      className="ps-dialog m-auto w-[min(94vw,720px)] rounded-2xl border p-0 shadow-2xl"
      style={{
        backgroundColor: 'var(--ps-surface-raised)',
        borderColor: 'var(--ps-border-strong)',
        color: 'var(--ps-ink)',
      }}
    >
      <div className="relative flex max-h-[85dvh] flex-col gap-3 p-4 sm:p-6">
        <div className="flex items-center justify-between gap-2">
          <h2 className="font-display text-lg font-semibold">搜索与联想记录</h2>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setTerminologyOpen(true)}
              className="ps-btn-secondary h-8 px-2.5 text-xs"
            >
              <BookMarked size={14} />
              <span className="tabular-nums">术语词典 · {confirmedTermCount}</span>
            </button>
            <button aria-label="关闭搜索" onClick={close} className="ps-btn-ghost h-8 w-8 p-0">
              <X size={18} />
            </button>
          </div>
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void runSearch(query);
          }}
          className="flex shrink-0 items-center gap-2 rounded-lg border px-3"
          style={{
            backgroundColor: 'var(--ps-bg)',
            borderColor: 'var(--ps-border-strong)',
          }}
        >
          <Search size={16} style={{ color: 'var(--ps-ink-muted)' }} />
          <input
            autoFocus={!historyFirst}
            type="search"
            className="min-w-0 flex-1 bg-transparent py-2.5 text-base sm:text-sm outline-none"
            placeholder="搜原文、术语、缩写或一句描述…"
            value={query}
            onChange={(e) => {
              const next = e.target.value;
              // M3: immediately invalidate any in-flight search from an earlier query.
              requestSeqRef.current += 1;
              abortControllerRef.current?.abort();
              abortControllerRef.current = null;
              setIsSearching(false);
              setQuery(next);
              if (!next.trim()) {
                setSubmittedQuery('');
                setSemanticResult(null);
              }
            }}
          />
          <button
            type="submit"
            disabled={!query.trim() || isSearching}
            className="ps-btn-primary h-7 px-3 text-xs shrink-0"
          >
            {isSearching ? '检索中…' : '搜索'}
          </button>
        </form>

        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="检索模式"
              value={mode}
              onChange={(e) => setMode(e.target.value as SearchMode)}
              className="ps-select px-2.5 py-1.5 text-xs outline-none"
            >
              <option value="combined">综合检索</option>
              <option value="literal_only">只看原词</option>
            </select>
            <select
              aria-label="搜索范围"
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
              className="ps-select px-2.5 py-1.5 text-xs outline-none"
            >
              <option value="__all__">全部个人库</option>
              {folderOptions.map((f) => (
                <option key={f.id} value={f.id}>
                  文件夹：{f.name}
                </option>
              ))}
            </select>
            {domains.length > 0 && (
              <select
                aria-label="术语领域"
                value={selectedDomain}
                onChange={(event) => setDomain(event.target.value)}
                className="ps-select max-w-32 px-2.5 py-1.5 text-xs outline-none"
              >
                <option value="">全部领域</option>
                {domains.map((name) => <option key={name} value={name}>{name}</option>)}
              </select>
            )}
          </div>
          {mode === 'combined' && tab !== '联想记录' && (
            <label className="flex cursor-pointer items-center gap-1.5" style={{ color: 'var(--ps-ink-secondary)' }}>
              <input
                type="checkbox"
                checked={allowCloud}
                onChange={(e) => setAllowCloud(e.target.checked)}
                className="accent-[var(--ps-accent)]"
              />
              <span>允许云端语义</span>
            </label>
          )}
        </div>

        <p className="text-[11px]" style={{ color: 'var(--ps-ink-muted)' }}>
          范围：{activeScope.scopeLabel} · 渠道：{channelLabel}
          {activeScope.isEmptyFolder ? ' · 当前文件夹暂无资料' : ''}
        </p>

        <div className="ps-tab-bar no-scrollbar shrink-0 overflow-x-auto">
          {['全部', '资料', '语音转写', '图注', '联想记录'].map((label) => (
            <button
              key={label}
              type="button"
              data-active={label === tab}
              aria-pressed={label === tab}
              onClick={() => setTab(label)}
              className="ps-tab"
            >
              {label}
            </button>
          ))}
        </div>

        <div className="space-y-3 overflow-y-auto [overflow-wrap:anywhere] overscroll-contain text-sm leading-6">
          {feedback && (
            <p role="status" className="text-xs font-medium" style={{ color: 'var(--ps-success)' }}>
              {feedback}
            </p>
          )}
          {usingSemanticResult && semanticResult.result.notice && (
            <p
              role="status"
              className="rounded-lg border px-3 py-2 text-xs"
              style={{
                backgroundColor: 'var(--ps-warn-soft)',
                borderColor: 'color-mix(in srgb, var(--ps-warn) 25%, transparent)',
                color: 'var(--ps-warn)',
              }}
            >
              {semanticResult.result.notice}
            </p>
          )}

          {showMemory && (memories.length > 0 || !count) && (
            <h3 className="text-xs font-medium" style={{ color: 'var(--ps-ink-muted)' }}>
              保留的联想与问答 · {memories.length}
            </h3>
          )}
          {showMemory &&
            memories.map((m) => {
              const unarchived = isUnarchivedAnnotation(m);
              const sourceLabel = formatAnnotationSourceLabel(m, titles);
              const provenanceParts = unarchived && m.sourceProvenance
                ? [
                    m.sourceProvenance.fileName,
                    typeof m.sourceProvenance.pageIndex === 'number'
                      ? `第 ${m.sourceProvenance.pageIndex + 1} 页`
                      : undefined,
                    m.sourceProvenance.section,
                  ].filter(Boolean)
                : [];
              return (
                <article
                  className="space-y-2 rounded-xl border p-4"
                  style={{
                    backgroundColor: 'var(--ps-bg-subtle)',
                    borderColor: 'var(--ps-border)',
                  }}
                  key={m.id}
                >
                  <div className="flex flex-wrap items-center gap-1.5 text-xs opacity-75">
                    <span>
                      {m.createdAt.slice(0, 10)} · {sourceLabel || '本机记录'}
                      {provenanceParts.length > 0 ? ` · ${provenanceParts.join(' / ')}` : ''}
                    </span>
                    <span
                      className={`rounded-md px-1.5 py-0.5 text-[10px] ${
                        m.kind === 'recall' && m.via?.includes('AI')
                          ? ORIGIN_BADGE_CLASSES.ai_verified_note
                          : ORIGIN_BADGE_CLASSES.user_note
                      }`}
                    >
                      {m.kind === 'recall' && m.via?.includes('AI')
                        ? SOURCE_ORIGIN_LABELS.ai_verified_note
                        : SOURCE_ORIGIN_LABELS.user_note}
                    </span>
                  </div>
                  <b className="block break-words"><MathRichText text={m.question} inline compact /></b>
                  {m.originalIdea && <div className="break-words"><MathRichText text={m.originalIdea} inline compact /></div>}
                  {m.selectedText && <p className="text-xs opacity-70">「<MathRichText text={m.selectedText} inline compact />」</p>}
                  <div className="whitespace-pre-wrap break-words"><MathRichText text={m.note} compact /></div>
                  <div className="flex flex-wrap gap-4 text-xs font-semibold">
                    {!unarchived && (
                      <button
                        onClick={() =>
                          void open(m.docId, m.paragraphPreview, m.paragraphId, m.paragraphIndex)
                        }
                      >
                        回到提问处 ↗
                      </button>
                    )}
                    {m.sourceDocId ? (
                      <button
                        disabled={!titles.has(m.sourceDocId)}
                        onClick={() => void open(m.sourceDocId!, m.note)}
                      >
                        {titles.has(m.sourceDocId)
                          ? '读来源 · ' + titles.get(m.sourceDocId) + ' ↗'
                          : '来源已不在本机'}
                      </button>
                    ) : (
                      !unarchived && (
                        <button onClick={() => setChecking(checking === m.id ? '' : m.id)}>
                          {checking === m.id ? '收起' : '用新资料再找一次'}
                        </button>
                      )
                    )}
                  </div>
                  {checking === m.id &&
                    (!suggestions.length ? (
                      <p>目前没有匹配原文，导入新资料后可以再试。</p>
                    ) : (
                      suggestions.map((hit, i) => (
                        <button
                          key={i}
                          className="block w-full rounded-xl border border-current/10 p-3 text-left text-xs"
                          onClick={() => {
                            if (attachMemorySource(m.id, hit)) {
                              setChecking('');
                              setRevision((v) => v + 1);
                              setFeedback('已与原文建立双向联想');
                            } else setFeedback('未能保存，请检查本机存储');
                          }}
                        >
                          <b><MathRichText text={hit.title} inline compact /> · 关联这段原文 ＋</b>
                          <span className="mt-1 block"><MathRichText text={hit.excerpt} inline compact /></span>
                        </button>
                      ))
                    ))}
                </article>
              );
            })}

          {showMemory && !memories.length && !count && (
            <p className="opacity-70">
              {query
                ? '没有匹配的联想记录。'
                : '阅读时保留的问题、方向和来源会出现在这里。'}
            </p>
          )}

          {tab !== '联想记录' && (
            <h3 className="text-xs font-semibold opacity-70">
              {query.trim()
                ? `匹配资料 · ${count}`
                : '输入关键词实时查原词，回车补充已确认术语与语义检索。仅有摘要的资料会标出「仅搜摘要」。'}
            </h3>
          )}

          {tab !== '联想记录' &&
            displayedGroups.map((group) => {
              const expanded = expandedDocIds.has(group.docId);
              return (
                <div
                  key={group.docId}
                  className="space-y-1.5 rounded-xl border p-3.5 transition-colors"
                  style={{
                    backgroundColor: 'var(--ps-surface)',
                    borderColor: 'var(--ps-border)',
                  }}
                >
                  <button
                    className="block w-full space-y-1.5 text-left"
                    onClick={() => handleOpenHit(group.primaryHit)}
                  >
                    <span className="flex items-center gap-2">
                      <strong className="flex-1 break-words"><MathRichText text={group.title} inline compact /></strong>
                      <ArrowUpRight size={15} className="shrink-0" />
                    </span>
                    {renderHitMeta(group.primaryHit, group.previewOnly)}
                    <span className="block break-words opacity-85"><MathRichText text={group.primaryHit.evidenceText} inline compact /></span>
                  </button>
                  {renderBilingualToggle(group.primaryHit, `${group.docId}::primary::${group.primaryHit.anchorId || 'none'}`)}
                  {group.additionalHits.length > 0 && (
                    <div className="border-t border-current/10 pt-1.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => toggleExpandDoc(group.docId)}
                          className="flex items-center gap-1 text-xs font-medium opacity-75 hover:opacity-100"
                        >
                          {expanded ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                          {expanded
                            ? '收起其余命中'
                            : `展开其余 ${group.additionalHits.length} 处命中`}
                        </button>
                        {(['user_note', 'ai_verified_note'] as const).map((origin) => {
                          if ((group.primaryHit.sourceOrigin ?? 'original_doc') === origin) return null;
                          const originCount = group.additionalHits.filter(
                            (hit) => (hit.sourceOrigin ?? 'original_doc') === origin,
                          ).length;
                          if (originCount === 0) return null;
                          return (
                            <span
                              key={origin}
                              className={`rounded-md px-1.5 py-0.5 text-[10px] ${ORIGIN_BADGE_CLASSES[origin]}`}
                            >
                              含 {originCount} 条{SOURCE_ORIGIN_LABELS[origin]}
                            </span>
                          );
                        })}
                      </div>
                      {expanded && (
                        <div className="mt-2 space-y-2 pl-2">
                          {group.additionalHits.map((hit, idx) => (
                            <div key={`${hit.chunkId || hit.anchorId || idx}`} className="space-y-1 rounded-lg border border-current/10 p-2 text-xs">
                              <button
                                className="block w-full space-y-1 text-left"
                                onClick={() => handleOpenHit(hit)}
                              >
                                {renderHitMeta(hit, group.previewOnly)}
                                <span className="block break-words opacity-85"><MathRichText text={hit.evidenceText} inline compact /></span>
                              </button>
                              {renderBilingualToggle(hit, `${group.docId}::add::${hit.anchorId || idx}`)}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}

          {tab !== '联想记录' && query.trim() && !isSearching && count === 0 && (
            <div className="space-y-2 rounded-xl border border-dashed border-current/20 p-3 text-xs">
              <p className="opacity-75">
                {activeScope.isEmptyFolder
                  ? `「${activeScope.scopeLabel}」内没有资料，未回退到全部个人库。`
                  : '当前范围内未找到匹配资料。'}
              </p>
              <button
                type="button"
                onClick={handleSaveUnansweredQuestion}
                className="font-semibold"
                style={{ color: 'var(--ps-accent)' }}
              >
                先记下问题，之后再找原文
              </button>
            </div>
          )}
        </div>

        {terminologyOpen && (
          <TerminologyManagerModal
            dark={dark}
            deviceUuid={device}
            archivedDocIds={archivedDocIds}
            onClose={() => setTerminologyOpen(false)}
            onChanged={() => setRevision((v) => v + 1)}
          />
        )}
      </div>
    </dialog>
  );
}
