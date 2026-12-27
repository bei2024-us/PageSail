import { Folder, FolderPlus, Inbox } from 'lucide-react';
import type { Folder as FolderItem } from '../../lib/folders';

interface HomeFolderShelfProps {
  folders: FolderItem[];
  counts: Map<string, number>;
  activeFolder: string;
  onSelectFolder: (folderId: string) => void;
  onNewFolder: () => void;
}

export function HomeFolderShelf({
  folders,
  counts,
  activeFolder,
  onSelectFolder,
  onNewFolder,
}: HomeFolderShelfProps) {
  const items: { id: string; name: string; isInbox?: boolean }[] = [
    { id: 'inbox', name: '待整理', isInbox: true },
    ...folders,
  ];

  return (
    <section aria-label="文件夹">
      <div className="flex items-center justify-between mb-3">
        <h2
          className="text-xs font-medium uppercase tracking-[0.14em]"
          style={{ color: 'var(--ps-ink-muted)' }}
        >
          文件夹
        </h2>
        <button
          type="button"
          onClick={onNewFolder}
          className="ps-btn-ghost h-7 px-2 text-xs"
        >
          <FolderPlus size={14} />
          <span>新建文件夹</span>
        </button>
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-2.5">
        {items.map((folder) => {
          const active = activeFolder === folder.id;
          const count = counts.get(folder.id) ?? 0;
          return (
            <button
              key={folder.id}
              type="button"
              aria-pressed={active}
              onClick={() => onSelectFolder(folder.id)}
              className="ps-card flex items-center gap-3 px-3.5 py-3 text-left transition-colors"
              style={{
                backgroundColor: active ? 'var(--ps-accent-soft)' : 'var(--ps-surface)',
                borderColor: active ? 'var(--ps-accent)' : 'var(--ps-border)',
              }}
            >
              <span
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg"
                style={{
                  backgroundColor: active ? 'var(--ps-accent)' : 'var(--ps-bg-subtle)',
                  color: active ? 'var(--ps-accent-ink)' : 'var(--ps-ink-secondary)',
                }}
              >
                {folder.isInbox ? <Inbox size={15} /> : <Folder size={15} />}
              </span>
              <span className="min-w-0 flex-1">
                <span
                  className="block truncate text-[13px] font-medium"
                  style={{ color: active ? 'var(--ps-accent)' : 'var(--ps-ink)' }}
                >
                  {folder.name}
                </span>
                <span
                  className="block text-[11px] tabular-nums"
                  style={{ color: 'var(--ps-ink-muted)' }}
                >
                  {count} 份资料
                </span>
              </span>
            </button>
          );
        })}
      </div>
    </section>
  );
}
