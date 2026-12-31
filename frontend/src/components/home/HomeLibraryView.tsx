import { useEffect, useRef, useState } from 'react';
import { motion } from 'motion/react';
import {
  CheckSquare,
  Ellipsis,
  FileText,
  FolderInput,
  FolderPlus,
  History,
  LayoutGrid,
  Link2,
  List,
  Mic,
  Pencil,
  Trash2,
  X,
} from 'lucide-react';
import type { DocumentItem } from '../../types/document';
import type { AppView } from '../../lib/navigation';
import type { AestheticId } from '../../lib/aestheticPreferences';
import { getOrCreateDeviceUUID } from '../../utils/device';
import { getReadingProgressEntries, type ReadingProgressEntry } from '../../offline/readingProgress';
import { getDocumentReadBlockReason } from '../../lib/documentReadiness';
import { extractPlainTextPreview, formatReadableDocumentTitle } from '../../lib/documentTitle';
import { fileItems, loadFiling, nameFolder, removeFolder, type Filing } from '../../lib/folders';
import { filterDocumentsByActiveCategory, resolveDocumentCategory } from '../../lib/document-category';
import { v4 as uuidv4 } from 'uuid';
import { LazyMathText } from '../LazyMathText';
import { HomeHeroCard } from './HomeHeroCard';
import { HomeFolderShelf } from './HomeFolderShelf';
import { HomeDocumentRow } from './HomeDocumentRow';
import { cn } from '../../lib/utils';

interface HomeLibraryViewProps {
  active: boolean;
  aesthetic: AestheticId;
  activeCategory: string;
  loading: boolean;
  docs: DocumentItem[];
  onOpen: (id: string) => void;
  onManage: (doc: DocumentItem, anchor: DOMRect) => void;
  onBatchDelete: (
    docs: DocumentItem[],
    mode: 'cloud' | 'local',
    onProgress?: (done: number, total: number) => void,
  ) => Promise<{ succeededIds: string[]; failed: number }>;
  onCreate: () => void;
  onSearch: (history: boolean, folderId?: string) => void;
  onNavigate: (view: AppView) => void;
  onSelectCategory: (cat: string) => void;
}

type FolderDialogMode = '新建文件夹' | '重命名' | '删除文件夹' | '移至文件夹' | '整理文件夹' | '批量删除' | null;

const EMPTY_FILING: Filing = { folders: [], locations: {} };
const lab = import.meta.env.VITE_READER_LAB === 'true';

function defaultFiling(docs: DocumentItem[]): Filing {
  if (!lab) return EMPTY_FILING;
  const folders = [
    { id: 'tech', name: '后端开发' },
    { id: 'writing', name: '语言与写作' },
    { id: 'science', name: '自然科学' },
  ];
  const locations: Record<string, string> = {};
  for (const d of docs) {
    if (d.id === 'lab-voice') locations[d.id] = 'writing';
    if (d.id === 'lab-figure') locations[d.id] = 'science';
    if (!/^[a-f0-9]{32}$/.test(d.id)) continue;
    if (/价格|并发实验|工程笔记/.test(d.title)) locations[d.id] = 'tech';
    if (/翻译练习|英语写作|双语词条/.test(d.title)) locations[d.id] = 'writing';
  }
  return { folders, locations };
}

export function HomeLibraryView({
  active,
  aesthetic,
  activeCategory,
  loading,
  docs,
  onOpen,
  onManage,
  onBatchDelete,
  onCreate,
  onSearch,
  onNavigate,
  onSelectCategory,
}: HomeLibraryViewProps) {
  const storageKey = 'pagesail.folders.v1:' + getOrCreateDeviceUUID();
  const [revision, refresh] = useState(0);
  const [folderView, setFolderView] = useState<string>('all');
  const [layout, setLayout] = useState<'list' | 'grid'>('list');
  const [dialogMode, setDialogMode] = useState<FolderDialogMode>(null);
  const [draft, setDraft] = useState('');
  const [error, setError] = useState('');
  const [selected, setSelected] = useState<string[] | null>(null);
  const [limit, setLimit] = useState(40);
  const [toast, setToast] = useState('');
  const [batchDeleting, setBatchDeleting] = useState(false);
  const [batchProgress, setBatchProgress] = useState<{ done: number; total: number } | null>(null);
  const returnToMoveRef = useRef(false);

  useEffect(() => {
    if (active) refresh((n) => n + 1);
  }, [active]);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(''), 2400);
    return () => window.clearTimeout(timer);
  }, [toast, revision]);

  let filing = EMPTY_FILING;
  let damaged = false;
  try {
    filing = loadFiling(storageKey, defaultFiling(docs));
  } catch {
    damaged = true;
  }

  const { folders, locations } = filing;
  const activeFolderObj = folders.find((f) => f.id === folderView) ?? null;

  const counts = new Map<string, number>();
  for (const doc of docs) {
    const fId = locations[doc.id] || 'inbox';
    counts.set(fId, (counts.get(fId) || 0) + 1);
  }

  const progressEntries = getReadingProgressEntries();
  const progressByDoc = new Map<string, ReadingProgressEntry>();
  for (const entry of progressEntries) {
    if (!progressByDoc.has(entry.docId)) {
      progressByDoc.set(entry.docId, entry);
    }
  }

  const latestProgress = progressEntries.find((p) =>
    docs.some((d) => d.id === p.docId && !getDocumentReadBlockReason(d)),
  ) ?? null;

  const newest = [...docs].sort((a, b) => (b.created_at || '').localeCompare(a.created_at || ''));
  const leadDoc =
    (latestProgress ? docs.find((d) => d.id === latestProgress.docId) : null) ??
    newest.find((d) => !getDocumentReadBlockReason(d)) ??
    null;

  const categoryFiltered = filterDocumentsByActiveCategory(newest, activeCategory);
  const displayedList =
    folderView === 'all'
      ? categoryFiltered
      : categoryFiltered.filter((d) => (locations[d.id] || 'inbox') === folderView);

  const folderLabel = (docId: string) =>
    folders.find((f) => f.id === locations[docId])?.name || '待整理';

  const hereName =
    activeFolderObj?.name || (folderView === 'inbox' ? '待整理' : '全部资料');

  function openDialog(mode: FolderDialogMode, moveAfterCreate = false) {
    returnToMoveRef.current = moveAfterCreate;
    setError('');
    setDraft(mode === '重命名' ? hereName : '');
    setDialogMode(mode);
  }

  function applyFiling(updater: () => Filing, message: string): boolean {
    try {
      if (damaged) throw Error('暂时无法读取本机文件夹，请检查存储设置');
      window.localStorage.setItem(storageKey, JSON.stringify(updater()));
      refresh((n) => n + 1);
      setToast(message);
      setDialogMode(null);
      setSelected(null);
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : '无法保存，请检查本机空间');
      return false;
    }
  }

  function handleSelectFolder(folderId: string) {
    setFolderView(folderId);
    setSelected(null);
    setLimit(40);
  }

  const categoryTabs = ['全部', '文本类', '链接类', '文件类'] as const;

  return (
    <div className="max-w-[1080px] mx-auto px-4 sm:px-6 lg:px-10 py-6 lg:py-9 space-y-8">
      {/* Compact Top Utility Row (Desktop matches prototype 1:1; mobile uses shell header) */}
      <div className="flex items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-[22px] lg:text-[26px] font-semibold tracking-tight leading-tight text-balance text-[var(--ps-ink)]">
            书架与资料库
          </h1>
          <p className="hidden lg:block text-[13.5px] text-[var(--ps-ink-muted)] mt-1 tabular-nums">
            共 {docs.length} 份资料 · 待整理 {counts.get('inbox') ?? 0} 项
          </p>
        </div>
        <button
          type="button"
          onClick={() => onSearch(true, folderView !== 'all' ? folderView : undefined)}
          className="ps-btn-ghost h-11 sm:h-8 px-3 sm:px-2.5 text-[12.5px]"
        >
          <History className="w-3.5 h-3.5" />
          <span>联想记录</span>
        </button>
      </div>

      {/* Hero Continue-Reading Card */}
      <HomeHeroCard
        aesthetic={aesthetic}
        leadDoc={leadDoc}
        progress={latestProgress && leadDoc?.id === latestProgress.docId ? latestProgress : null}
        folderName={leadDoc ? folderLabel(leadDoc.id) : null}
        loading={loading}
        totalDocs={docs.length}
        onOpenLead={onOpen}
        onStartCapture={onCreate}
        onOpenExplore={() => onNavigate('tree')}
      />

      {/* 5-Column Compact Vertical Folder Shelf */}
      <HomeFolderShelf
        folders={folders}
        counts={counts}
        totalDocs={docs.length}
        activeFolder={folderView}
        onSelectFolder={handleSelectFolder}
        onNewFolder={() => openDialog('新建文件夹')}
      />

      {/* Document Collection */}
      <section aria-label="资料列表" className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <h2 className="text-[17px] font-semibold tracking-[-0.01em] truncate text-[var(--ps-ink)]">
              {hereName}
            </h2>
            <span className="text-[12.5px] text-[var(--ps-ink-muted)] tabular-nums">
              {displayedList.length} 份
            </span>
          </div>

          <div className="flex items-center gap-1.5">
            {displayedList.length > 0 && (
              <button
                type="button"
                onClick={() => setSelected(selected ? null : [])}
                className="ps-btn-ghost h-11 sm:h-8 px-3 sm:px-2.5 text-[12.5px]"
              >
                <CheckSquare className="w-3.5 h-3.5" />
                <span>{selected ? '取消选择' : '批量整理'}</span>
              </button>
            )}
            {activeFolderObj && (
              <button
                type="button"
                aria-label="整理文件夹"
                onClick={() => openDialog('整理文件夹')}
                className="ps-btn-ghost h-11 w-11 sm:h-8 sm:w-8 p-0"
              >
                <Ellipsis className="w-4 h-4" />
              </button>
            )}
            <div
              role="group"
              aria-label="视图切换"
              className="hidden sm:inline-flex items-center rounded-[8px] border border-[var(--ps-border)] bg-[var(--ps-surface)] p-0.5 ml-1"
            >
              <button
                type="button"
                aria-label="列表视图"
                aria-pressed={layout === 'list'}
                onClick={() => setLayout('list')}
                className={cn(
                  'grid place-items-center w-7 h-7 rounded-[6px] transition-colors',
                  layout === 'list'
                    ? 'bg-[var(--ps-bg-subtle)] text-[var(--ps-ink)]'
                    : 'text-[var(--ps-ink-muted)] hover:text-[var(--ps-ink)]',
                )}
              >
                <List className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                aria-label="网格视图"
                aria-pressed={layout === 'grid'}
                onClick={() => setLayout('grid')}
                className={cn(
                  'grid place-items-center w-7 h-7 rounded-[6px] transition-colors',
                  layout === 'grid'
                    ? 'bg-[var(--ps-bg-subtle)] text-[var(--ps-ink)]'
                    : 'text-[var(--ps-ink-muted)] hover:text-[var(--ps-ink)]',
                )}
              >
                <LayoutGrid className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        </div>

        {/* Underline Category Filter Bar */}
        <div className="ps-tab-bar no-scrollbar overflow-x-auto">
          {categoryTabs.map((cat) => {
            const isActive = activeCategory === cat;
            return (
              <button
                key={cat}
                type="button"
                data-active={isActive}
                onClick={() => onSelectCategory(cat)}
                className="ps-tab min-h-[44px] min-w-[44px] justify-center sm:min-h-0 sm:min-w-0 sm:justify-start"
              >
                {cat === '全部' ? '全部' : cat.replace('类', '')}
              </button>
            );
          })}
        </div>

        {/* Batch Selection Action Bar */}
        {selected && (
          <div className="ps-card-subtle flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 border border-[var(--ps-border-strong)]">
            <div className="flex items-center gap-3 text-[12.5px]">
              <button
                type="button"
                onClick={() =>
                  setSelected(
                    selected.length === displayedList.length
                      ? []
                      : displayedList.map((d) => d.id),
                  )
                }
                className="font-medium text-[var(--ps-accent)]"
              >
                {selected.length === displayedList.length ? '取消全选' : '全选当前列表'}
              </button>
              <span className="tabular-nums text-[var(--ps-ink-muted)]">
                已选 {selected.length} 项
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={selected.length === 0}
                onClick={() => openDialog('移至文件夹')}
                className="ps-btn-primary h-7.5 px-3 text-[12px]"
              >
                <FolderInput className="w-3.5 h-3.5" />
                <span>移动至文件夹</span>
              </button>
              <button
                type="button"
                disabled={selected.length === 0}
                onClick={() => openDialog('批量删除')}
                className="ps-btn-secondary h-7.5 px-3 text-[12px] text-[var(--ps-danger)] border-[var(--ps-danger)]/35 hover:bg-[var(--ps-danger-soft)] hover:border-[var(--ps-danger)]"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>批量删除</span>
              </button>
            </div>
          </div>
        )}

        {/* List or 3-Column Grid View */}
        {displayedList.length > 0 ? (
          layout === 'list' || selected ? (
            <div className="ps-card divide-y divide-[var(--ps-border)] overflow-hidden">
              {displayedList.slice(0, limit).map((doc, idx) => (
                <motion.div
                  key={doc.id}
                  initial={idx < 8 ? { opacity: 0, y: 8 } : false}
                  animate={{ opacity: 1, y: 0 }}
                  transition={
                    idx < 8
                      ? { duration: 0.22, delay: idx * 0.03, ease: [0.16, 1, 0.3, 1] }
                      : { duration: 0 }
                  }
                >
                  <HomeDocumentRow
                    doc={doc}
                    folderName={folderLabel(doc.id)}
                    progress={progressByDoc.get(doc.id) ?? null}
                    selecting={Boolean(selected)}
                    selected={Boolean(selected?.includes(doc.id))}
                    onSelectToggle={(id) =>
                      setSelected((curr) => {
                        if (!curr) return [id];
                        return curr.includes(id)
                          ? curr.filter((x) => x !== id)
                          : [...curr, id];
                      })
                    }
                    onOpen={onOpen}
                    onMove={(id) => {
                      setSelected([id]);
                      openDialog('移至文件夹');
                    }}
                    onManage={onManage}
                  />
                </motion.div>
              ))}
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              {displayedList.slice(0, limit).map((doc, idx) => {
                const title = formatReadableDocumentTitle(doc.title, doc.source_url);
                const category = resolveDocumentCategory(doc);
                const isWebLink = Boolean(doc.source_url && /^https?:\/\//i.test(doc.source_url));
                const Icon =
                  doc.document_type === 'voice_note' ? Mic : isWebLink ? Link2 : FileText;
                const progress = progressByDoc.get(doc.id);
                const percent =
                  progress && progress.totalParagraphs > 0
                    ? Math.max(4, Math.min(100, Math.round(((progress.paragraphIndex + 1) / progress.totalParagraphs) * 100)))
                    : 0;
                const snippet = extractPlainTextPreview(doc.raw_content, 72);
                return (
                  <motion.button
                    key={doc.id}
                    type="button"
                    initial={idx < 8 ? { opacity: 0, y: 10 } : false}
                    animate={{ opacity: 1, y: 0 }}
                    transition={
                      idx < 8
                        ? { duration: 0.24, delay: idx * 0.03, ease: [0.16, 1, 0.3, 1] }
                        : { duration: 0 }
                    }
                    onClick={() => onOpen(doc.id)}
                    className="ps-card p-5 text-left flex flex-col justify-between gap-5 min-w-0 overflow-hidden hover:border-[var(--ps-accent)] hover:shadow-[var(--ps-shadow-md)] motion-safe:transition-transform motion-safe:duration-150 motion-safe:active:scale-[0.99]"
                  >
                    <div className="space-y-2.5 min-w-0">
                      <div className="flex items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-1.5 text-[12px] text-[var(--ps-ink-muted)]">
                          <Icon className="w-3.5 h-3.5 text-[var(--ps-accent)]" />
                          {category}
                        </span>
                        <span className="ps-tag bg-[var(--ps-bg-subtle)] text-[var(--ps-ink-secondary)]">
                          {doc.document_purpose === 'record' ? '记录' : '学习'}
                        </span>
                      </div>
                      <h3 className="font-display text-[17px] font-semibold leading-[1.35] text-[var(--ps-ink)] line-clamp-2 break-words [overflow-wrap:anywhere]">
                        <LazyMathText text={title} inline compact />
                      </h3>
                      <p className="text-[13px] text-[var(--ps-ink-secondary)] line-clamp-2 leading-[1.5] break-words [overflow-wrap:anywhere]">
                        {snippet || '点击打开正文精读。'}
                      </p>
                    </div>
                    <div className="flex items-center justify-between text-[12px] text-[var(--ps-ink-muted)] pt-3 border-t border-[var(--ps-border)] tabular-nums">
                      <span className="truncate">{folderLabel(doc.id)}</span>
                      <span>已读 {percent}%</span>
                    </div>
                  </motion.button>
                );
              })}
            </div>
          )
        ) : (
          !loading && (
            <div className="ps-card p-10 text-center space-y-2 text-[var(--ps-ink-muted)]">
              <p className="text-[14px] font-medium text-[var(--ps-ink-secondary)]">
                {folderView === 'all' ? '当前筛选条件下暂无资料' : '这个文件夹还是空的'}
              </p>
              <p className="text-[12.5px]">可点击左侧「采集资料」，或切换其他文件夹查看。</p>
            </div>
          )
        )}

        {displayedList.length > limit && (
          <div className="flex justify-center pt-1">
            <button
              type="button"
              onClick={() => setLimit((n) => n + 40)}
              className="ps-btn-secondary h-8.5 px-4 text-[12.5px]"
            >
              显示更多（已显示 {limit} / {displayedList.length}）
            </button>
          </div>
        )}
      </section>

      {/* Lightweight Status Toast */}
      {toast && (
        <div
          role="status"
          className="fixed bottom-20 lg:bottom-6 left-1/2 -translate-x-1/2 z-50 rounded-[10px] bg-[var(--ps-ink)] text-[var(--ps-bg)] px-4 py-2 text-[12.5px] font-medium shadow-[var(--ps-shadow-lg)]"
        >
          {toast}
        </div>
      )}

      {/* Folder Management Modal */}
      {dialogMode && (
        <div
          className="fixed inset-0 z-[120] grid place-items-center bg-black/40 p-4 backdrop-blur-[2px]"
          onClick={() => {
            if (dialogMode === '移至文件夹') setSelected(null);
            setDialogMode(null);
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label={dialogMode}
            onClick={(e) => e.stopPropagation()}
            className="ps-card-elevated w-full max-w-sm p-5 space-y-4 border border-[var(--ps-border-strong)]"
          >
            <div className="flex items-center justify-between">
              <h3 className="font-display text-[16px] font-semibold">{dialogMode}</h3>
              <button
                type="button"
                aria-label="关闭"
                onClick={() => {
                  if (dialogMode === '移至文件夹') setSelected(null);
                  setDialogMode(null);
                }}
                className="ps-btn-ghost h-8 w-8 p-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {dialogMode === '整理文件夹' && (
              <div className="grid gap-2">
                <button
                  type="button"
                  onClick={() => openDialog('重命名')}
                  className="ps-btn-secondary h-9 px-3 text-[13.5px] justify-start"
                >
                  <Pencil className="w-4 h-4" />
                  <span>重命名文件夹</span>
                </button>
                <button
                  type="button"
                  onClick={() => openDialog('删除文件夹')}
                  className="ps-btn-secondary h-9 px-3 text-[13.5px] justify-start text-[var(--ps-danger)]"
                >
                  <Trash2 className="w-4 h-4" />
                  <span>删除文件夹</span>
                </button>
              </div>
            )}

            {dialogMode === '批量删除' && (() => {
              const targetIds = new Set(selected || []);
              const targetDocs = docs.filter((d) => targetIds.has(d.id));
              const previewTitles = targetDocs.slice(0, 3).map((d) => formatReadableDocumentTitle(d.title, d.source_url));
              const runBatch = async (mode: 'cloud' | 'local') => {
                if (batchDeleting || targetDocs.length === 0) return;
                setError('');
                setBatchDeleting(true);
                setBatchProgress({ done: 0, total: targetDocs.length });
                try {
                  const res = await onBatchDelete(targetDocs, mode, (done, total) => {
                    setBatchProgress({ done, total });
                  });
                  if (res.succeededIds.length > 0 && !damaged) {
                    const nextLocations = { ...filing.locations };
                    for (const id of res.succeededIds) {
                      delete nextLocations[id];
                    }
                    try {
                      window.localStorage.setItem(storageKey, JSON.stringify({ ...filing, locations: nextLocations }));
                      refresh((n) => n + 1);
                    } catch {
                      // non-fatal folder map cleanup
                    }
                  }
                  const label = mode === 'cloud' ? '彻底删除' : '从本机移除';
                  if (res.failed > 0) {
                    setToast(`已${label} ${res.succeededIds.length} 份，${res.failed} 份失败`);
                  } else {
                    setToast(`已${label} ${res.succeededIds.length} 份资料`);
                  }
                  setDialogMode(null);
                  setSelected(null);
                } catch (e) {
                  setError(e instanceof Error ? e.message : '批量删除失败');
                } finally {
                  setBatchDeleting(false);
                  setBatchProgress(null);
                }
              };
              return (
                <div className="space-y-4">
                  <div className="space-y-2 text-[13px] leading-relaxed text-[var(--ps-ink-secondary)]">
                    <p>即将处理选中的 <strong className="text-[var(--ps-ink)] tabular-nums">{targetDocs.length}</strong> 份资料：</p>
                    <ul className="space-y-1 rounded-[10px] bg-[var(--ps-bg-subtle)] px-3 py-2 text-[12.5px] text-[var(--ps-ink)]">
                      {previewTitles.map((t, i) => (
                        <li key={i} className="truncate">· {t}</li>
                      ))}
                      {targetDocs.length > 3 && (
                        <li className="text-[var(--ps-ink-muted)]">等共 {targetDocs.length} 份</li>
                      )}
                    </ul>
                    {batchProgress && (
                      <p className="text-[12.5px] font-medium text-[var(--ps-accent)] tabular-nums">
                        正在处理 {batchProgress.done} / {batchProgress.total}…
                      </p>
                    )}
                  </div>
                  <div className="grid gap-2">
                    <button
                      type="button"
                      disabled={batchDeleting || targetDocs.length === 0}
                      onClick={() => void runBatch('cloud')}
                      className="ps-btn-primary h-9 px-3.5 text-[13px] bg-[var(--ps-danger)] hover:bg-[var(--ps-danger)]/90 text-white"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>彻底删除所选 {targetDocs.length} 份（云端 + 本机）</span>
                    </button>
                    <button
                      type="button"
                      disabled={batchDeleting || targetDocs.length === 0}
                      onClick={() => void runBatch('local')}
                      className="ps-btn-secondary h-9 px-3.5 text-[13px]"
                    >
                      <span>仅从本机移除（保留云端，可恢复）</span>
                    </button>
                    <button
                      type="button"
                      disabled={batchDeleting}
                      onClick={() => setDialogMode(null)}
                      className="ps-btn-ghost h-8.5 px-3.5 text-[12.5px]"
                    >
                      取消
                    </button>
                  </div>
                </div>
              );
            })()}

            {dialogMode === '删除文件夹' && (
              <div className="space-y-4">
                <p className="text-[13px] leading-relaxed text-[var(--ps-ink-secondary)]">
                  删除「{hereName}」后，其中的全部资料将回到「待整理」，不会被删除。
                </p>
                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setDialogMode(null)}
                    className="ps-btn-secondary h-8.5 px-3.5 text-[13px]"
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      if (applyFiling(() => removeFolder(filing, folderView), '已删除文件夹并保留全部资料')) {
                        setFolderView('all');
                      }
                    }}
                    className="ps-btn-primary h-8.5 px-3.5 text-[13px] bg-[var(--ps-danger)] text-white"
                  >
                    确认删除
                  </button>
                </div>
              </div>
            )}

            {dialogMode === '移至文件夹' && (
              <div className="grid gap-1.5 max-h-64 overflow-y-auto">
                <button
                  type="button"
                  onClick={() => openDialog('新建文件夹', true)}
                  className="ps-btn-ghost h-9 px-3 text-[13.5px] justify-start text-[var(--ps-accent)]"
                >
                  <FolderPlus className="w-4 h-4" />
                  <span>新建文件夹并移入</span>
                </button>
                {[{ id: '', name: '待整理' }, ...folders].map((f) => (
                  <button
                    key={f.id || 'inbox'}
                    type="button"
                    onClick={() =>
                      applyFiling(
                        () => fileItems(filing, selected || [], f.id),
                        `已移至「${f.name}」`,
                      )
                    }
                    className="ps-btn-secondary h-9 px-3 text-[13.5px] justify-start"
                  >
                    {f.name}
                  </button>
                ))}
              </div>
            )}

            {(dialogMode === '新建文件夹' || dialogMode === '重命名') && (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  const id = dialogMode === '新建文件夹' ? uuidv4() : folderView;
                  const moveAfter = dialogMode === '新建文件夹' && returnToMoveRef.current;
                  applyFiling(
                    () => {
                      const next = nameFolder(filing, id, draft);
                      return moveAfter ? fileItems(next, selected || [], id) : next;
                    },
                    moveAfter ? '已创建并移入资料' : '文件夹已保存',
                  );
                }}
                className="space-y-3"
              >
                <input
                  autoFocus
                  aria-label="文件夹名称"
                  maxLength={36}
                  placeholder="例如：课程笔记、论文精读"
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  className="w-full h-10 rounded-[10px] border border-[var(--ps-border-strong)] bg-[var(--ps-surface)] px-3 text-base sm:text-[14px] outline-none focus:border-[var(--ps-accent)]"
                />
                <p className="text-[11.5px] text-[var(--ps-ink-muted)]">
                  文件夹与分类信息仅保存在当前设备上。
                </p>
                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setDialogMode(null)}
                    className="ps-btn-secondary h-8.5 px-3.5 text-[13px]"
                  >
                    取消
                  </button>
                  <button
                    type="submit"
                    disabled={!draft.trim()}
                    className="ps-btn-primary h-8.5 px-4 text-[13px]"
                  >
                    保存
                  </button>
                </div>
              </form>
            )}

            {error && (
              <p role="alert" className="text-[12.5px] text-[var(--ps-danger)]">
                {error}
              </p>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
