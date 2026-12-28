import { Folder, FolderPlus, Inbox } from 'lucide-react';
import type { Folder as FolderItem } from '../../lib/folders';
import { cn } from '../../lib/utils';

interface HomeFolderShelfProps {
  folders: FolderItem[];
  counts: Map<string, number>;
  totalDocs: number;
  activeFolder: string;
  onSelectFolder: (folderId: string) => void;
  onNewFolder: () => void;
}

export function HomeFolderShelf({
  folders,
  counts,
  totalDocs,
  activeFolder,
  onSelectFolder,
  onNewFolder,
}: HomeFolderShelfProps) {
  const items: { id: string; name: string; count: number; isInbox?: boolean }[] = [
    { id: 'all', name: '全部资料', count: totalDocs },
    { id: 'inbox', name: '待整理', count: counts.get('inbox') ?? 0, isInbox: true },
    ...folders.map((f) => ({ id: f.id, name: f.name, count: counts.get(f.id) ?? 0 })),
  ];

  return (
    <section aria-label="文件夹" className="space-y-3.5">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-[17px] font-semibold tracking-[-0.01em] text-[var(--ps-ink)]">
          文件夹
        </h2>
        <button
          type="button"
          onClick={onNewFolder}
          className="inline-flex items-center gap-1.5 h-11 sm:h-8 px-3 sm:px-2.5 rounded-lg text-[13px] font-medium text-[var(--ps-accent)] hover:bg-[var(--ps-accent-soft)] transition-colors"
        >
          <FolderPlus className="w-4 h-4" />
          <span>新建文件夹</span>
        </button>
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
        {items.map((folder) => {
          const active = activeFolder === folder.id;
          const Icon = folder.isInbox ? Inbox : Folder;
          return (
            <button
              key={folder.id}
              type="button"
              aria-pressed={active}
              onClick={() => onSelectFolder(folder.id)}
              className={cn(
                'flex flex-col items-start gap-2 p-3.5 rounded-[10px] border text-left transition-colors bg-[var(--ps-surface)]',
                active
                  ? 'border-[var(--ps-ink)] shadow-[var(--ps-shadow-sm)]'
                  : 'border-[var(--ps-border)] hover:border-[var(--ps-border-strong)]',
              )}
            >
              <Icon
                className={cn(
                  'w-4 h-4 shrink-0',
                  active ? 'text-[var(--ps-accent)]' : 'text-[var(--ps-ink-muted)]',
                )}
              />
              <div className="w-full min-w-0">
                <p className="text-[14px] font-medium truncate text-[var(--ps-ink)]">
                  {folder.name}
                </p>
                <p className="text-[12px] text-[var(--ps-ink-muted)] tabular-nums mt-0.5">
                  {folder.count} 份
                </p>
              </div>
            </button>
          );
        })}
      </div>
    </section>
  );
}
