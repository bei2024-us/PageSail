import { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  CheckSquare,
  Ellipsis,
  FolderInput,
  FolderPlus,
  History,
  Pencil,
  Plus,
  Trash2,
  X,
} from 'lucide-react';
import type { DocumentItem } from '../../types/document';
import type { AppView } from '../../lib/navigation';
import type { AestheticId } from '../../lib/aestheticPreferences';
import { getOrCreateDeviceUUID } from '../../utils/device';
import { getReadingProgressEntries, type ReadingProgressEntry } from '../../offline/readingProgress';
import { getDocumentReadBlockReason } from '../../lib/documentReadiness';
import { fileItems, loadFiling, nameFolder, removeFolder, type Filing } from '../../lib/folders';
import { filterDocumentsByActiveCategory } from '../../lib/document-category';
import { HomeHeroCard } from './HomeHeroCard';
import { HomeFolderShelf } from './HomeFolderShelf';
import { HomeDocumentRow } from './HomeDocumentRow';

interface HomeLibraryViewProps {
  active: boolean;
  aesthetic: AestheticId;
  activeCategory: string;
  loading: boolean;
  docs: DocumentItem[];
  onOpen: (id: string) => void;
  onManage: (doc: DocumentItem, anchor: DOMRect) => void;
  onCreate: () => void;
  onSearch: (history: boolean, folderId?: string) => void;
  onNavigate: (view: AppView) => void;
  onSelectCategory: (cat: string) => void;
}

type FolderDialogMode = '新建文件夹' | '重命名' | '删除文件夹' | '移至文件夹' | '整理文件夹' | null;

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
  onCreate,
  onSearch,
  onNavigate,
  onSelectCategory,
}: HomeLibraryViewProps) {
  const storageKey = 'pagesail.folders.v1:' + getOrCreateDeviceUUID();
  const [revision, refresh] = useState(0);
  const [folderView, setFolderView] = useState<string>('all');
  const [dialogMode, setDialogMode] = useState<FolderDialogMode>(null);
  const [draft, setDraft] = useState('');
  const [error, setError] = useState('');
  const [selected, setSelected] = useState<string[] | null>(null);
  const [limit, setLimit] = useState(40);
  const [toast, setToast] = useState('');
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
    setFolderView((prev) => (prev === folderId ? 'all' : folderId));
    setSelected(null);
    setLimit(40);
  }

  const categoryTabs = ['全部', '文本类', '链接类', '文件类'] as const;

  return (
    <div className="mx-auto max-w-6xl px-4 py-5 sm:px-6 lg:px-8 space-y-6">
      {/* Page Header (Editorial, calm, zero duplicate search buttons on desktop) */}
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p
            className="text-[11px] font-medium uppercase tracking-[0.18em]"
            style={{ color: 'var(--ps-ink-muted)' }}
          >
            Library
          </p>
          <h1
            className="font-display mt-1 text-2xl sm:text-[28px] font-semibold tracking-tight"
            style={{ color: 'var(--ps-ink)' }}
          >
            我的书架
          </h1>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => onSearch(true, folderView !== 'all' ? folderView : undefined)}
            className="ps-btn-ghost h-8 px-2.5 text-xs"
          >
            <History size={14} />
            <span>联想记录</span>
          </button>
        </div>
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

      {/* Folders Shelf */}
      <HomeFolderShelf
        folders={folders}
        counts={counts}
        activeFolder={folderView}
        onSelectFolder={handleSelectFolder}
        onNewFolder={() => openDialog('新建文件夹')}
      />

      {/* Document List Section */}
      <section aria-label="资料列表" className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2 min-w-0">
            {folderView !== 'all' && (
              <button
                type="button"
                onClick={() => {
                  setFolderView('all');
                  setSelected(null);
                }}
                className="ps-btn-ghost h-7 px-2 text-xs"
              >
                <ArrowLeft size={14} />
                <span>全部</span>
              </button>
            )}
            <h2
              className="font-display text-lg font-semibold tracking-tight truncate"
              style={{ color: 'var(--ps-ink)' }}
            >
              {hereName}
            </h2>
            <span
              className="text-xs tabular-nums"
              style={{ color: 'var(--ps-ink-muted)' }}
            >
              {displayedList.length} 份
            </span>
          </div>

          <div className="flex items-center gap-2">
            {displayedList.length > 0 && (
              <button
                type="button"
                onClick={() => setSelected(selected ? null : [])}
                className="ps-btn-ghost h-8 px-2.5 text-xs"
              >
                <CheckSquare size={14} />
                <span>{selected ? '取消选择' : '批量整理'}</span>
              </button>
            )}
            {activeFolderObj && (
              <button
                type="button"
                aria-label="整理文件夹"
                onClick={() => openDialog('整理文件夹')}
                className="ps-btn-ghost h-8 w-8 p-0"
              >
                <Ellipsis size={16} />
              </button>
            )}
            <button
              type="button"
              onClick={onCreate}
              className="ps-btn-secondary h-8 px-3 text-xs"
            >
              <Plus size={14} />
              <span>新增资料</span>
            </button>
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
                className="ps-tab"
              >
                {cat === '全部' ? '全部类型' : cat}
              </button>
            );
          })}
        </div>

        {/* Batch Selection Action Bar */}
        {selected && (
          <div
            className="ps-card-subtle flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 border"
            style={{ borderColor: 'var(--ps-border-strong)' }}
          >
            <div className="flex items-center gap-3 text-xs">
              <button
                type="button"
                onClick={() =>
                  setSelected(
                    selected.length === displayedList.length
                      ? []
                      : displayedList.map((d) => d.id),
                  )
                }
                className="font-medium"
                style={{ color: 'var(--ps-accent)' }}
              >
                {selected.length === displayedList.length ? '取消全选' : '全选当前列表'}
              </button>
              <span className="tabular-nums" style={{ color: 'var(--ps-ink-muted)' }}>
                已选 {selected.length} 项
              </span>
            </div>
            <button
              type="button"
              disabled={selected.length === 0}
              onClick={() => openDialog('移至文件夹')}
              className="ps-btn-primary h-7 px-3 text-xs"
            >
              <FolderInput size={13} />
              <span>移动至文件夹</span>
            </button>
          </div>
        )}

        {/* Document Rows */}
        {displayedList.length > 0 ? (
          <div className="ps-card overflow-hidden">
            {displayedList.slice(0, limit).map((doc) => (
              <HomeDocumentRow
                key={doc.id}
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
            ))}
          </div>
        ) : (
          !loading && (
            <div
              className="ps-card p-8 text-center space-y-2"
              style={{ color: 'var(--ps-ink-muted)' }}
            >
              <p className="text-sm font-medium" style={{ color: 'var(--ps-ink-secondary)' }}>
                {folderView === 'all' ? '当前筛选条件下暂无资料' : '这个文件夹还是空的'}
              </p>
              <p className="text-xs">可新增资料，或切换其他文件夹查看。</p>
            </div>
          )
        )}

        {displayedList.length > limit && (
          <div className="flex justify-center pt-1">
            <button
              type="button"
              onClick={() => setLimit((n) => n + 40)}
              className="ps-btn-secondary h-8 px-4 text-xs"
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
          className="fixed bottom-20 md:bottom-6 left-1/2 -translate-x-1/2 z-50 rounded-lg border px-4 py-2 text-xs font-medium shadow-md"
          style={{
            backgroundColor: 'var(--ps-surface-raised)',
            borderColor: 'var(--ps-border-strong)',
            color: 'var(--ps-ink)',
          }}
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
            className="ps-card-elevated w-full max-w-sm p-5 space-y-4"
            style={{ backgroundColor: 'var(--ps-surface-raised)', color: 'var(--ps-ink)' }}
          >
            <div className="flex items-center justify-between">
              <h3 className="font-display text-base font-semibold">{dialogMode}</h3>
              <button
                type="button"
                aria-label="关闭"
                onClick={() => {
                  if (dialogMode === '移至文件夹') setSelected(null);
                  setDialogMode(null);
                }}
                className="ps-btn-ghost h-8 w-8 p-0"
              >
                <X size={16} />
              </button>
            </div>

            {dialogMode === '整理文件夹' && (
              <div className="grid gap-2">
                <button
                  type="button"
                  onClick={() => openDialog('重命名')}
                  className="ps-btn-secondary h-9 px-3 text-sm justify-start"
                >
                  <Pencil size={15} />
                  <span>重命名文件夹</span>
                </button>
                <button
                  type="button"
                  onClick={() => openDialog('删除文件夹')}
                  className="ps-btn-secondary h-9 px-3 text-sm justify-start"
                  style={{ color: 'var(--ps-danger)' }}
                >
                  <Trash2 size={15} />
                  <span>删除文件夹</span>
                </button>
              </div>
            )}

            {dialogMode === '删除文件夹' && (
              <div className="space-y-4">
                <p className="text-xs leading-relaxed" style={{ color: 'var(--ps-ink-secondary)' }}>
                  删除「{hereName}」后，其中的全部资料将回到「待整理」，不会被删除。
                </p>
                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setDialogMode(null)}
                    className="ps-btn-secondary h-8 px-3 text-xs"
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
                    className="ps-btn-primary h-8 px-3 text-xs"
                    style={{ backgroundColor: 'var(--ps-danger)', color: '#fff' }}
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
                  className="ps-btn-ghost h-9 px-3 text-sm justify-start"
                  style={{ color: 'var(--ps-accent)' }}
                >
                  <FolderPlus size={15} />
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
                    className="ps-btn-secondary h-9 px-3 text-sm justify-start"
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
                  const id = dialogMode === '新建文件夹' ? crypto.randomUUID() : folderView;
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
                  className="w-full rounded-lg border px-3 py-2 text-base sm:text-sm outline-none"
                  style={{
                    backgroundColor: 'var(--ps-bg-subtle)',
                    borderColor: 'var(--ps-border-strong)',
                    color: 'var(--ps-ink)',
                  }}
                />
                <p className="text-[11px]" style={{ color: 'var(--ps-ink-muted)' }}>
                  文件夹与分类信息仅保存在当前设备上。
                </p>
                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setDialogMode(null)}
                    className="ps-btn-secondary h-8 px-3 text-xs"
                  >
                    取消
                  </button>
                  <button
                    type="submit"
                    disabled={!draft.trim()}
                    className="ps-btn-primary h-8 px-3.5 text-xs"
                  >
                    保存
                  </button>
                </div>
              </form>
            )}

            {error && (
              <p role="alert" className="text-xs" style={{ color: 'var(--ps-danger)' }}>
                {error}
              </p>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
