import {
  AlertTriangle,
  ArrowRight,
  Check,
  FileText,
  Folder,
  FolderInput,
  FolderPlus,
  Headphones,
  LayoutGrid,
  Link2,
  List,
  Mic,
  MoreHorizontal,
  PenTool,
  Plus,
  Sparkles,
  Trash2,
  WifiOff,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import { usePrototypeStore } from '../store/usePrototypeStore';
import type { DocumentItem } from '../types/models';
import { cn } from '../utils/cn';
import { MathText } from '../components/common/MathText';

function docKindIcon(kind: DocumentItem['kind']) {
  switch (kind) {
    case 'pdf':
      return FileText;
    case 'link':
      return Link2;
    case 'voice':
      return Mic;
    case 'handwritten':
      return PenTool;
    default:
      return FileText;
  }
}

export function HomeLibraryView() {
  const {
    folders,
    activeFolderId,
    setActiveFolderId,
    createFolder,
    deleteFolder,
    documents,
    openDocument,
    moveDocuments,
    renameDocument,
    setDocumentPurpose,
    deleteDocumentLocal,
    resolveArtwork,
    setOverlay,
    overlays,
    archives,
    navigate,
    setExploreTab,
    readLaterFiles,
  } = usePrototypeStore();

  const [layout, setLayout] = useState<'list' | 'grid'>('list');
  const [purposeFilter, setPurposeFilter] = useState<'all' | 'study' | 'record'>('all');
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [batchMode, setBatchMode] = useState(false);
  const [newFolderOpen, setNewFolderOpen] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');
  const [menuDocId, setMenuDocId] = useState<string | null>(null);
  const [renameDocId, setRenameDocId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');

  const leadDoc = useMemo(
    () => documents.find((d) => d.readProgress > 0 && d.readProgress < 100) ?? documents[0],
    [documents],
  );

  const filteredDocs = useMemo(() => {
    return documents.filter((d) => {
      if (activeFolderId !== 'all' && d.folderId !== activeFolderId) return false;
      if (purposeFilter !== 'all' && d.purpose !== purposeFilter) return false;
      return true;
    });
  }, [documents, activeFolderId, purposeFilter]);

  const folderCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const d of documents) {
      map.set(d.folderId, (map.get(d.folderId) ?? 0) + 1);
    }
    return map;
  }, [documents]);

  const unreadArchive = archives.find((a) => a.unread);

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const handleCreateFolder = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newFolderName.trim()) return;
    createFolder(newFolderName);
    setNewFolderName('');
    setNewFolderOpen(false);
  };

  const activeFolderObj = folders.find((f) => f.id === activeFolderId);

  return (
    <div className="max-w-[1080px] mx-auto px-4 sm:px-6 lg:px-10 py-6 lg:py-9 space-y-8">
      {/* Compact Top Utility Row (Desktop only; mobile uses shell header) */}
      <div className="hidden lg:flex items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-[26px] font-semibold tracking-tight leading-tight text-balance">
            书架与资料库
          </h1>
          <p className="text-[13.5px] text-[var(--ps-ink-muted)] mt-1 tabular-nums">
            共 {documents.length} 份资料 · 收件箱待处理 {readLaterFiles.length} 项
          </p>
        </div>
      </div>

      {/* Conditional Notices — clean inline strip, never dangling at bottom */}
      {(overlays.showOfflineBanner || unreadArchive) && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {overlays.showOfflineBanner && (
            <div className="flex items-center justify-between gap-3 px-4 py-3 rounded-[12px] bg-[var(--ps-warn-soft)] text-[var(--ps-warn)] text-[13px]">
              <div className="flex items-center gap-2.5 min-w-0">
                <WifiOff className="w-4 h-4 shrink-0" />
                <span className="truncate font-medium">当前使用离线缓存，1 个导入任务将在联网后同步</span>
              </div>
              <button
                type="button"
                onClick={() => setOverlay('showOfflineBanner', false)}
                className="text-[12px] underline shrink-0"
              >
                知道了
              </button>
            </div>
          )}
          {unreadArchive && (
            <button
              type="button"
              onClick={() => {
                setExploreTab('archive');
                navigate('explore');
              }}
              className="flex items-center justify-between gap-3 px-4 py-3 rounded-[12px] bg-[var(--ps-accent-soft)] text-[var(--ps-accent)] text-[13px] text-left hover:opacity-90 transition-opacity"
            >
              <div className="flex items-center gap-2.5 min-w-0">
                <Sparkles className="w-4 h-4 shrink-0" />
                <span className="truncate font-medium">新思想织锦：{unreadArchive.title}</span>
              </div>
              <ArrowRight className="w-4 h-4 shrink-0" />
            </button>
          )}
        </div>
      )}

      {/* Editorial Continue-Reading Hero Card */}
      {leadDoc && (
        <section
          aria-label="继续阅读"
          className="relative overflow-hidden rounded-[var(--ps-radius-card)] border border-[var(--ps-border)] min-h-[212px] sm:min-h-[236px] flex items-stretch bg-[var(--ps-surface)]"
        >
          <img
            src={resolveArtwork('heroBanner')}
            alt=""
            className="absolute inset-0 w-full h-full object-cover object-right ps-artwork-adaptive pointer-events-none select-none"
          />
          <div className="absolute inset-0 ps-hero-scrim pointer-events-none" />
          <div className="relative z-10 flex flex-col justify-between p-6 sm:p-8 max-w-[580px]">
            <div className="space-y-2.5">
              <h2 className="font-display text-[22px] sm:text-[28px] font-semibold leading-[1.28] tracking-[-0.015em] text-[var(--ps-ink)] text-balance">
                <MathText text={leadDoc.title} inline />
              </h2>
              <p className="text-[14px] text-[var(--ps-ink-secondary)] leading-[1.55] max-w-[46ch] text-pretty">
                {leadDoc.subtitle}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-4 pt-6">
              <button
                type="button"
                onClick={() => openDocument(leadDoc.id, leadDoc.lastParagraphId)}
                className="inline-flex items-center gap-2 h-10 px-5 rounded-[var(--ps-radius-control)] bg-[var(--ps-accent)] text-[var(--ps-accent-ink)] text-[14px] font-medium hover:bg-[var(--ps-accent-hover)] transition-colors"
              >
                <span>{leadDoc.readProgress > 0 ? '继续精读' : '开始阅读'}</span>
                <ArrowRight className="w-4 h-4" />
              </button>
              <div className="flex items-center gap-2.5 text-[12.5px] text-[var(--ps-ink-secondary)] tabular-nums">
                <div className="w-24 h-1.5 rounded-full bg-[var(--ps-border-strong)] overflow-hidden">
                  <div
                    className="h-full rounded-full bg-[var(--ps-accent)] transition-[width] duration-300"
                    style={{ width: `${leadDoc.readProgress}%` }}
                  />
                </div>
                <span>已读 {leadDoc.readProgress}%</span>
                <span className="opacity-50">·</span>
                <span>约 {leadDoc.readingMinutes} 分钟</span>
              </div>
            </div>
          </div>
        </section>
      )}

      {/* Clean Folder Navigation Shelf */}
      <section className="space-y-3.5">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-[17px] font-semibold tracking-[-0.01em]">文件夹</h2>
          <button
            type="button"
            onClick={() => setNewFolderOpen((v) => !v)}
            className="inline-flex items-center gap-1.5 h-8 px-2.5 rounded-lg text-[13px] font-medium text-[var(--ps-accent)] hover:bg-[var(--ps-accent-soft)] transition-colors"
          >
            <FolderPlus className="w-4 h-4" />
            <span>新建文件夹</span>
          </button>
        </div>

        {newFolderOpen && (
          <form onSubmit={handleCreateFolder} className="flex items-center gap-2 max-w-md">
            <input
              autoFocus
              type="text"
              value={newFolderName}
              onChange={(e) => setNewFolderName(e.target.value)}
              placeholder="输入文件夹名称，例如：课程笔记"
              className="flex-1 h-10 px-3 rounded-[var(--ps-radius-control)] border border-[var(--ps-border-strong)] bg-[var(--ps-surface)] text-base sm:text-[14px]"
            />
            <button
              type="submit"
              disabled={!newFolderName.trim()}
              className="h-10 px-4 rounded-[var(--ps-radius-control)] bg-[var(--ps-accent)] text-[var(--ps-accent-ink)] text-[13.5px] font-medium"
            >
              创建
            </button>
            <button
              type="button"
              onClick={() => setNewFolderOpen(false)}
              className="h-10 px-3 rounded-[var(--ps-radius-control)] text-[13.5px] text-[var(--ps-ink-muted)] hover:text-[var(--ps-ink)]"
            >
              取消
            </button>
          </form>
        )}

        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
          <button
            type="button"
            onClick={() => setActiveFolderId('all')}
            className={cn(
              'flex flex-col items-start gap-2 p-3.5 rounded-[var(--ps-radius-panel)] border text-left transition-colors',
              activeFolderId === 'all'
                ? 'border-[var(--ps-accent)] bg-[var(--ps-accent-soft)]'
                : 'border-[var(--ps-border)] bg-[var(--ps-surface)] hover:border-[var(--ps-border-strong)]',
            )}
          >
            <Folder
              className={cn('w-4 h-4', activeFolderId === 'all' ? 'text-[var(--ps-accent)]' : 'text-[var(--ps-ink-muted)]')}
            />
            <div className="w-full min-w-0">
              <p className="text-[14px] font-medium truncate">全部资料</p>
              <p className="text-[12px] text-[var(--ps-ink-muted)] tabular-nums mt-0.5">{documents.length} 份</p>
            </div>
          </button>

          {folders.map((folder) => {
            const count = folderCounts.get(folder.id) ?? 0;
            const active = activeFolderId === folder.id;
            return (
              <div
                key={folder.id}
                className={cn(
                  'group relative rounded-[var(--ps-radius-panel)] border transition-colors',
                  active
                    ? 'border-[var(--ps-accent)] bg-[var(--ps-accent-soft)]'
                    : 'border-[var(--ps-border)] bg-[var(--ps-surface)] hover:border-[var(--ps-border-strong)]',
                )}
              >
                <button
                  type="button"
                  onClick={() => setActiveFolderId(folder.id)}
                  className="w-full flex flex-col items-start gap-2 p-3.5 text-left"
                >
                  <Folder
                    className={cn('w-4 h-4', active ? 'text-[var(--ps-accent)]' : 'text-[var(--ps-warm)]')}
                  />
                  <div className="w-full min-w-0">
                    <p className="text-[14px] font-medium truncate pr-4">{folder.name}</p>
                    <p className="text-[12px] text-[var(--ps-ink-muted)] tabular-nums mt-0.5">{count} 份</p>
                  </div>
                </button>
                {folder.id !== 'inbox' && (
                  <button
                    type="button"
                    onClick={() => deleteFolder(folder.id)}
                    aria-label={`删除文件夹 ${folder.name}`}
                    className="opacity-0 group-hover:opacity-100 focus:opacity-100 absolute top-2.5 right-2.5 grid place-items-center w-6 h-6 rounded-md text-[var(--ps-ink-muted)] hover:text-[var(--ps-danger)] hover:bg-[var(--ps-danger-soft)] transition-all"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            );
          })}
        </div>
      </section>

      {/* Document Collection Section */}
      <section className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3 flex-wrap">
            <h2 className="text-[17px] font-semibold tracking-[-0.01em]">
              {activeFolderId === 'all' ? '全部资料' : activeFolderObj?.name ?? '资料'}
              <span className="ml-2 text-[13px] font-normal text-[var(--ps-ink-muted)] tabular-nums">
                {filteredDocs.length}
              </span>
            </h2>
            <div className="flex items-center gap-1 p-0.5 rounded-lg bg-[var(--ps-bg-subtle)]">
              {(
                [
                  ['all', '全部'],
                  ['study', '学习主材料'],
                  ['record', '参考记录'],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setPurposeFilter(id)}
                  className={cn(
                    'h-7 px-2.5 rounded-md text-[12px] font-medium transition-colors whitespace-nowrap',
                    purposeFilter === id
                      ? 'bg-[var(--ps-surface)] text-[var(--ps-ink)] shadow-[var(--ps-shadow-sm)]'
                      : 'text-[var(--ps-ink-muted)] hover:text-[var(--ps-ink)]',
                  )}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setBatchMode((v) => !v);
                setSelectedIds([]);
              }}
              className={cn(
                'h-8 px-3 rounded-lg text-[12.5px] font-medium transition-colors',
                batchMode
                  ? 'bg-[var(--ps-accent-soft)] text-[var(--ps-accent)]'
                  : 'text-[var(--ps-ink-secondary)] hover:bg-[var(--ps-bg-subtle)]',
              )}
            >
              {batchMode ? '退出批量' : '整理'}
            </button>
            <div className="flex items-center p-0.5 rounded-lg bg-[var(--ps-bg-subtle)]">
              <button
                type="button"
                onClick={() => setLayout('list')}
                aria-label="列表视图"
                className={cn(
                  'grid place-items-center w-7 h-7 rounded-md',
                  layout === 'list' ? 'bg-[var(--ps-surface)] text-[var(--ps-ink)]' : 'text-[var(--ps-ink-muted)]',
                )}
              >
                <List className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => setLayout('grid')}
                aria-label="网格视图"
                className={cn(
                  'grid place-items-center w-7 h-7 rounded-md',
                  layout === 'grid' ? 'bg-[var(--ps-surface)] text-[var(--ps-ink)]' : 'text-[var(--ps-ink-muted)]',
                )}
              >
                <LayoutGrid className="w-4 h-4" />
              </button>
            </div>
          </div>
        </div>

        {/* Batch move toolbar */}
        {batchMode && selectedIds.length > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 rounded-[12px] bg-[var(--ps-accent-soft)] text-[13px]">
            <span className="font-medium text-[var(--ps-accent)] tabular-nums">已选择 {selectedIds.length} 份资料</span>
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[var(--ps-ink-secondary)]">移至：</span>
              {folders.map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => {
                    moveDocuments(selectedIds, f.id);
                    setSelectedIds([]);
                    setBatchMode(false);
                  }}
                  className="h-7 px-2.5 rounded-md bg-[var(--ps-surface)] border border-[var(--ps-border)] text-[12px] font-medium hover:border-[var(--ps-accent)]"
                >
                  {f.name}
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Empty State */}
        {filteredDocs.length === 0 ? (
          <div className="ps-card flex flex-col items-center justify-center py-12 px-6 text-center">
            <img
              src={resolveArtwork('emptyState')}
              alt=""
              className="w-56 h-36 object-cover rounded-[12px] mb-5 ps-artwork-adaptive"
            />
            <p className="font-display text-[18px] font-semibold">这个文件夹还没有资料</p>
            <p className="text-[13.5px] text-[var(--ps-ink-muted)] mt-1.5 max-w-sm">
              粘贴文章链接、上传 PDF，或从微信 / QQ 分享进来的临时文档中归档一份内容到这里。
            </p>
            <button
              type="button"
              onClick={() => {
                setOverlay('captureTab', 'paste');
                setOverlay('captureOpen', true);
              }}
              className="mt-5 inline-flex items-center gap-1.5 h-9 px-4 rounded-[var(--ps-radius-control)] bg-[var(--ps-accent)] text-[var(--ps-accent-ink)] text-[13.5px] font-medium"
            >
              <Plus className="w-4 h-4" />
              <span>采集第一份资料</span>
            </button>
          </div>
        ) : layout === 'list' ? (
          <div className="ps-card divide-y divide-[var(--ps-border)]">
            {filteredDocs.map((doc) => {
              const Icon = docKindIcon(doc.kind);
              const folderName = folders.find((f) => f.id === doc.folderId)?.name ?? '待整理';
              const isSelected = selectedIds.includes(doc.id);
              const isMenuOpen = menuDocId === doc.id;

              return (
                <div key={doc.id} className="relative flex items-center gap-3 px-4 py-3.5 hover:bg-[var(--ps-bg-subtle)]/55 transition-colors">
                  {batchMode && (
                    <button
                      type="button"
                      onClick={() => toggleSelect(doc.id)}
                      aria-label={`选择 ${doc.title}`}
                      className={cn(
                        'w-5 h-5 rounded-md border grid place-items-center shrink-0',
                        isSelected
                          ? 'bg-[var(--ps-accent)] border-[var(--ps-accent)] text-[var(--ps-accent-ink)]'
                          : 'border-[var(--ps-border-strong)] bg-[var(--ps-surface)]',
                      )}
                    >
                      {isSelected && <Check className="w-3.5 h-3.5" />}
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => (batchMode ? toggleSelect(doc.id) : openDocument(doc.id))}
                    className="flex items-start gap-3.5 flex-1 min-w-0 text-left"
                  >
                    <span className="grid place-items-center w-9 h-9 rounded-[10px] bg-[var(--ps-bg-subtle)] text-[var(--ps-accent)] shrink-0 mt-0.5">
                      <Icon className="w-4 h-4" />
                    </span>
                    <div className="flex-1 min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-[15px] font-medium text-[var(--ps-ink)] truncate max-w-full">
                          <MathText text={doc.title} inline />
                        </span>
                        {doc.indexability !== 'green' && (
                          <span className="inline-flex items-center gap-1 text-[11px] font-medium px-2 py-0.5 rounded-full bg-[var(--ps-warn-soft)] text-[var(--ps-warn)] whitespace-nowrap">
                            <AlertTriangle className="w-3 h-3" />
                            待人工核验
                          </span>
                        )}
                      </div>
                      <p className="text-[13px] text-[var(--ps-ink-muted)] truncate mt-0.5">
                        {folderName} · {doc.sourceLabel} · {doc.purpose === 'study' ? '学习主材料' : '参考记录'}
                        {doc.ragStatus === 'ready' ? ` · ${doc.vectorChunks} 段已建索引` : ''}
                      </p>
                    </div>
                  </button>

                  <div className="hidden sm:flex items-center gap-3 text-[12px] text-[var(--ps-ink-muted)] tabular-nums shrink-0">
                    {doc.podcastAvailable && (
                      <span title="已生成伴读播客" className="text-[var(--ps-accent)]">
                        <Headphones className="w-4 h-4" />
                      </span>
                    )}
                    <span className="w-12 text-right">{doc.readProgress}%</span>
                  </div>

                  {!batchMode && (
                    <div className="relative shrink-0">
                      <button
                        type="button"
                        onClick={() => setMenuDocId(isMenuOpen ? null : doc.id)}
                        aria-label={`管理 ${doc.title}`}
                        className="grid place-items-center w-8 h-8 rounded-lg text-[var(--ps-ink-muted)] hover:bg-[var(--ps-surface-tint)] hover:text-[var(--ps-ink)]"
                      >
                        <MoreHorizontal className="w-4 h-4" />
                      </button>
                      {isMenuOpen && (
                        <div className="absolute right-0 top-9 z-30 w-48 py-1.5 rounded-[12px] bg-[var(--ps-surface-raised)] border border-[var(--ps-border-strong)] shadow-[var(--ps-shadow-lg)] text-[13px]">
                          <button
                            type="button"
                            onClick={() => {
                              setRenameDocId(doc.id);
                              setRenameDraft(doc.title);
                              setMenuDocId(null);
                            }}
                            className="w-full px-3 py-2 text-left hover:bg-[var(--ps-bg-subtle)]"
                          >
                            重命名标题
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setDocumentPurpose(doc.id, doc.purpose === 'study' ? 'record' : 'study');
                              setMenuDocId(null);
                            }}
                            className="w-full px-3 py-2 text-left hover:bg-[var(--ps-bg-subtle)]"
                          >
                            切换为「{doc.purpose === 'study' ? '参考记录' : '学习主材料'}」
                          </button>
                          <div className="my-1 border-t border-[var(--ps-border)]" />
                          <div className="px-3 py-1 text-[11px] text-[var(--ps-ink-muted)] flex items-center gap-1">
                            <FolderInput className="w-3 h-3" /> 移至文件夹
                          </div>
                          {folders
                            .filter((f) => f.id !== doc.folderId)
                            .map((f) => (
                              <button
                                key={f.id}
                                type="button"
                                onClick={() => {
                                  moveDocuments([doc.id], f.id);
                                  setMenuDocId(null);
                                }}
                                className="w-full px-3 py-1.5 pl-6 text-left text-[12.5px] hover:bg-[var(--ps-bg-subtle)]"
                              >
                                {f.name}
                              </button>
                            ))}
                          <div className="my-1 border-t border-[var(--ps-border)]" />
                          <button
                            type="button"
                            onClick={() => {
                              deleteDocumentLocal(doc.id);
                              setMenuDocId(null);
                            }}
                            className="w-full px-3 py-2 text-left text-[var(--ps-danger)] hover:bg-[var(--ps-danger-soft)]"
                          >
                            从本机移除
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {filteredDocs.map((doc) => {
              const Icon = docKindIcon(doc.kind);
              const folderName = folders.find((f) => f.id === doc.folderId)?.name ?? '待整理';
              return (
                <button
                  key={doc.id}
                  type="button"
                  onClick={() => openDocument(doc.id)}
                  className="ps-card p-5 text-left flex flex-col justify-between gap-5 hover:border-[var(--ps-accent)] transition-colors"
                >
                  <div className="space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 text-[12px] text-[var(--ps-ink-muted)]">
                        <Icon className="w-3.5 h-3.5 text-[var(--ps-accent)]" />
                        {doc.sourceLabel}
                      </span>
                      <span className="text-[11.5px] px-2 py-0.5 rounded-full bg-[var(--ps-bg-subtle)] text-[var(--ps-ink-secondary)]">
                        {doc.purpose === 'study' ? '学习' : '记录'}
                      </span>
                    </div>
                    <h3 className="font-display text-[17px] font-semibold leading-[1.35] text-[var(--ps-ink)] line-clamp-2">
                      <MathText text={doc.title} inline />
                    </h3>
                    <p className="text-[13px] text-[var(--ps-ink-secondary)] line-clamp-2 leading-[1.5]">
                      {doc.subtitle}
                    </p>
                  </div>
                  <div className="flex items-center justify-between text-[12px] text-[var(--ps-ink-muted)] pt-3 border-t border-[var(--ps-border)] tabular-nums">
                    <span>{folderName}</span>
                    <span>已读 {doc.readProgress}%</span>
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </section>

      {/* Inline Rename Modal */}
      {renameDocId && (
        <div className="fixed inset-0 z-50 grid place-items-center bg-black/40 p-4">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              renameDocument(renameDocId, renameDraft);
              setRenameDocId(null);
            }}
            className="w-full max-w-md p-5 rounded-[16px] bg-[var(--ps-surface-raised)] border border-[var(--ps-border-strong)] shadow-[var(--ps-shadow-lg)] space-y-4"
          >
            <h3 className="text-[16px] font-semibold">重命名资料标题</h3>
            <input
              autoFocus
              type="text"
              value={renameDraft}
              onChange={(e) => setRenameDraft(e.target.value)}
              className="w-full h-10 px-3 rounded-[10px] border border-[var(--ps-border-strong)] bg-[var(--ps-surface)] text-base sm:text-[14px]"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setRenameDocId(null)}
                className="h-9 px-3.5 rounded-[9px] text-[13px] text-[var(--ps-ink-secondary)] hover:bg-[var(--ps-bg-subtle)]"
              >
                取消
              </button>
              <button
                type="submit"
                className="h-9 px-4 rounded-[9px] bg-[var(--ps-accent)] text-[var(--ps-accent-ink)] text-[13px] font-medium"
              >
                保存
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
