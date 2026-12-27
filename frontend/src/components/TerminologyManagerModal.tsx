import { useMemo, useState } from 'react';
import { Check, Pencil, Plus, RefreshCw, RotateCcw, Trash2, X } from 'lucide-react';
import { MathRichText } from './MathRichText';
import {
  clearTerminologyTombstone,
  deleteConfirmedTerm,
  listConfirmedTerms,
  revokeConfirmedTerm,
  updateConfirmedTerm,
  upsertConfirmedTerm,
  type ConfirmedTermEntry,
  type ConfirmedTermStatus,
} from '../offline/terminologyStore';
import {
  pullConfirmedTermsFromServer,
  syncConfirmedTermToServer,
  syncPendingMemoriesToServer,
} from '../offline/memorySync';

type Props = {
  dark: boolean;
  deviceUuid: string;
  archivedDocIds: ReadonlySet<string>;
  onClose: () => void;
  onChanged: () => void;
};

type StatusFilter = 'all' | ConfirmedTermStatus;

export function TerminologyManagerModal({
  dark,
  deviceUuid,
  archivedDocIds,
  onClose,
  onChanged,
}: Props) {
  const [localRev, setLocalRev] = useState(0);
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [domainFilter, setDomainFilter] = useState('');
  const [searchText, setSearchText] = useState('');

  const [newLeft, setNewLeft] = useState('');
  const [newRight, setNewRight] = useState('');
  const [newDomain, setNewDomain] = useState('');
  const [newAllowRag, setNewAllowRag] = useState(false);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editLeft, setEditLeft] = useState('');
  const [editRight, setEditRight] = useState('');
  const [editDomain, setEditDomain] = useState('');
  const [editAllowRag, setEditAllowRag] = useState(false);

  const [syncing, setSyncing] = useState(false);
  const [notice, setNotice] = useState('');

  const allEntries = useMemo(
    () => listConfirmedTerms({ status: 'all', deviceUuid }),
    [deviceUuid, localRev],
  );

  const domains = useMemo(() => {
    const set = new Set<string>();
    for (const entry of allEntries) {
      if (entry.domain?.trim()) set.add(entry.domain.trim());
    }
    return Array.from(set).sort();
  }, [allEntries]);

  const filteredEntries = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    return allEntries.filter((entry) => {
      if (statusFilter !== 'all' && entry.status !== statusFilter) return false;
      if (domainFilter && (entry.domain || '') !== domainFilter) return false;
      if (
        q &&
        ![entry.left, entry.right, entry.domain || ''].some((val) => val.toLowerCase().includes(q))
      ) {
        return false;
      }
      return true;
    });
  }, [allEntries, domainFilter, searchText, statusFilter]);

  const bump = () => {
    setLocalRev((v) => v + 1);
    onChanged();
  };

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    const allowRag = newAllowRag;
    const saved = upsertConfirmedTerm(
      {
        left: newLeft,
        right: newRight,
        domain: newDomain.trim() || undefined,
        allowRagIndex: allowRag,
      },
      deviceUuid,
    );
    if (!saved) {
      setNotice('请输入两个不同且至少 2 个字符的术语。');
      return;
    }
    setNewLeft('');
    setNewRight('');
    setNewDomain('');
    setNewAllowRag(false);
    bump();

    const syncRes = await syncConfirmedTermToServer(saved, {
      allowRagIndex: allowRag,
      archivedDocIds,
      deviceUuid,
    });
    if (syncRes.synced) {
      onChanged();
      setNotice(
        allowRag
          ? '已添加术语并同步至云端（已启用语义检索反哺）。'
          : '已添加术语并同步至云端。',
      );
    } else {
      setNotice('已保存在本机；云端同步暂不可用，稍后可重试。');
    }
  };

  const startEdit = (entry: ConfirmedTermEntry) => {
    setEditingId(entry.id);
    setEditLeft(entry.left);
    setEditRight(entry.right);
    setEditDomain(entry.domain || '');
    // P1-07: restore the persisted allowRagIndex state instead of resetting to false.
    setEditAllowRag(Boolean(entry.allowRagIndex) && entry.status === 'confirmed');
  };

  const handleSaveEdit = async (entryId: string) => {
    const existing = allEntries.find((item) => item.id === entryId);
    const desiredAllowRag = existing?.status === 'confirmed' && editAllowRag;
    const updated = updateConfirmedTerm(
      entryId,
      {
        left: editLeft,
        right: editRight,
        domain: editDomain.trim() || undefined,
        allowRagIndex: desiredAllowRag,
      },
      deviceUuid,
    );
    if (!updated) {
      setNotice('修改无效，请确保两个术语不同且至少 2 个字符。');
      return;
    }
    setEditingId(null);
    bump();
    const syncRes = await syncConfirmedTermToServer(updated, {
      allowRagIndex: desiredAllowRag && updated.status === 'confirmed',
      archivedDocIds,
      deviceUuid,
    });
    if (syncRes.synced) {
      onChanged();
      setNotice('术语已更新并同步。');
    } else if (syncRes.conflict) {
      setNotice('术语与云端版本冲突（409），请先点「同步到云端」拉取最新状态。');
    } else {
      setNotice('术语已在本机更新（云端暂未同步）。');
    }
  };

  const handleRevokeOrRestore = async (entry: ConfirmedTermEntry) => {
    const nextEntry =
      entry.status === 'confirmed'
        ? revokeConfirmedTerm(entry.id, deviceUuid)
        : updateConfirmedTerm(entry.id, { status: 'confirmed', allowRagIndex: false }, deviceUuid);
    if (!nextEntry) return;
    bump();
    const syncRes = await syncConfirmedTermToServer(nextEntry, {
      allowRagIndex: nextEntry.status === 'confirmed' ? Boolean(nextEntry.allowRagIndex) : false,
      archivedDocIds,
      deviceUuid,
    });
    if (syncRes.synced) {
      onChanged();
    }
    if (entry.status === 'confirmed') {
      setNotice(
        syncRes.synced
          ? '已撤销词条，检索缓存已失效并同步关闭云端索引。'
          : '已在本机撤销词条，检索缓存已失效。',
      );
    } else {
      setNotice(syncRes.synced ? '已恢复词条并同步。' : '已在本机恢复词条。');
    }
  };

  const handleDelete = async (entry: ConfirmedTermEntry) => {
    if (!deleteConfirmedTerm(entry.id, deviceUuid)) return;
    bump();
    const syncRes = await syncConfirmedTermToServer(
      { ...entry, status: 'revoked', allowRagIndex: false },
      { allowRagIndex: false, archivedDocIds, deviceUuid },
    );
    if (syncRes.synced) {
      clearTerminologyTombstone(entry.id, deviceUuid);
      onChanged();
      setNotice('已删除词条并同步撤销云端索引。');
    } else {
      setNotice('已在本机删除词条并记录待同步撤权，联网同步后会自动撤销云端记录。');
    }
  };

  const handleSyncAll = async () => {
    setSyncing(true);
    setNotice('');
    try {
      const pushRes = await syncPendingMemoriesToServer({
        terms: allEntries,
        archivedDocIds,
        deviceUuid,
      });
      const pullRes = await pullConfirmedTermsFromServer({ deviceUuid });
      if (pullRes.merged > 0 || pushRes.synced > 0) {
        bump();
      }
      // P2-12: report push and pull errors independently so partial failures are never hidden.
      const messages = [`推送成功 ${pushRes.synced}/${pushRes.attempted}`];
      if (pushRes.conflicts > 0) messages.push(`冲突 ${pushRes.conflicts}`);
      if (pushRes.failed > pushRes.conflicts) messages.push(`推送失败 ${pushRes.failed - pushRes.conflicts}`);
      if (pullRes.error) {
        messages.push(`拉取失败：${pullRes.error}`);
      } else {
        messages.push(`拉取合并 ${pullRes.merged} 条${pullRes.truncated ? '（仅最近 200 条）' : ''}`);
      }
      setNotice(`同步结果：${messages.join('，')}。`);
    } finally {
      setSyncing(false);
    }
  };

  return (
    <div
      role="region"
      aria-label="术语词典管理"
      className={
        'ps-card-elevated absolute inset-0 z-30 flex flex-col gap-3 p-4 text-[var(--ps-ink)] sm:p-6 ' +
        (dark ? 'scheme-dark' : 'scheme-light')
      }
    >
      <div className="flex shrink-0 items-center justify-between gap-2">
        <div>
          <h3 className="font-display text-base font-semibold">术语词典管理</h3>
          <p className="text-[11px] text-[var(--ps-ink-secondary)]">
            已确认词条会双向扩展检索；撤销后立即递增版本号并失效缓存。
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={syncing}
            onClick={() => void handleSyncAll()}
            className="ps-btn-secondary px-2.5 py-1.5 text-xs disabled:opacity-50"
          >
            <RefreshCw size={13} className={syncing ? 'animate-spin' : ''} />
            <span>同步到云端</span>
          </button>
          <button type="button" aria-label="关闭术语词典" onClick={onClose}>
            <X size={18} />
          </button>
        </div>
      </div>

      <form
        onSubmit={(e) => void handleAdd(e)}
        className="shrink-0 space-y-2 ps-card p-3"
      >
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
          <input
            type="text"
            value={newLeft}
            onChange={(e) => setNewLeft(e.target.value)}
            placeholder="左词（如 PEFT）"
            className="ps-select px-2.5 py-1.5 text-base sm:text-sm"
          />
          <input
            type="text"
            value={newRight}
            onChange={(e) => setNewRight(e.target.value)}
            placeholder="右词（如 参数高效微调）"
            className="ps-select px-2.5 py-1.5 text-base sm:text-sm"
          />
          <input
            type="text"
            value={newDomain}
            onChange={(e) => setNewDomain(e.target.value)}
            placeholder="领域（可选，如 ML）"
            className="ps-select px-2.5 py-1.5 text-base sm:text-sm"
          />
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <label className="flex cursor-pointer items-center gap-1.5 opacity-80">
            <input
              type="checkbox"
              checked={newAllowRag}
              onChange={(e) => setNewAllowRag(e.target.checked)}
            />
            <span>允许参与云端语义检索（默认关闭，仅对已确认词条生效）</span>
          </label>
          <button
            type="submit"
            className="ps-btn-primary px-3 py-1.5"
          >
            <Plus size={14} />
            <span>新增词条</span>
          </button>
        </div>
      </form>

      {notice && (
        <p role="status" className="shrink-0 text-xs text-[var(--ps-success)]">
          {notice}
        </p>
      )}

      <div className="flex shrink-0 flex-wrap items-center gap-2 text-xs">
        <input
          type="search"
          value={searchText}
          onChange={(e) => setSearchText(e.target.value)}
          placeholder="筛选词条…"
          className="ps-select min-w-[140px] flex-1 px-2.5 py-1.5 text-base sm:text-sm"
        />
        <select
          aria-label="词条状态筛选"
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value as StatusFilter)}
          className="ps-select px-2 py-1.5"
        >
          <option value="all">全部状态 ({allEntries.length})</option>
          <option value="confirmed">已确认</option>
          <option value="revoked">已撤销</option>
        </select>
        {domains.length > 0 && (
          <select
            aria-label="词条领域筛选"
            value={domainFilter}
            onChange={(e) => setDomainFilter(e.target.value)}
            className="ps-select px-2 py-1.5"
          >
            <option value="">全部领域</option>
            {domains.map((d) => (
              <option key={d} value={d}>
                {d}
              </option>
            ))}
          </select>
        )}
      </div>

      <div className="min-h-0 flex-1 space-y-2 overflow-y-auto overscroll-contain text-xs">
        {filteredEntries.length === 0 ? (
          <p className="py-6 text-center text-[var(--ps-ink-secondary)]">暂无符合条件的词条。</p>
        ) : (
          filteredEntries.map((entry) => {
            const isEditing = editingId === entry.id;
            return (
              <div
                key={entry.id}
                className="ps-card p-3"
              >
                {isEditing ? (
                  <div className="space-y-2">
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                      <input
                        value={editLeft}
                        onChange={(e) => setEditLeft(e.target.value)}
                        className="ps-select px-2 py-1 text-base sm:text-sm"
                      />
                      <input
                        value={editRight}
                        onChange={(e) => setEditRight(e.target.value)}
                        className="ps-select px-2 py-1 text-base sm:text-sm"
                      />
                      <input
                        value={editDomain}
                        onChange={(e) => setEditDomain(e.target.value)}
                        placeholder="领域"
                        className="ps-select px-2 py-1 text-base sm:text-sm"
                      />
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      {entry.status === 'confirmed' ? (
                        <label className="flex cursor-pointer items-center gap-1.5 opacity-80">
                          <input
                            type="checkbox"
                            checked={editAllowRag}
                            onChange={(e) => setEditAllowRag(e.target.checked)}
                          />
                          <span>同步时允许参与云端语义检索</span>
                        </label>
                      ) : (
                        <span className="text-[var(--ps-ink-secondary)]">撤销状态不会写入云端检索索引</span>
                      )}
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => void handleSaveEdit(entry.id)}
                          className="ps-btn-primary px-2.5 py-1"
                        >
                          <Check size={13} />
                          <span>保存</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setEditingId(null)}
                          className="ps-btn-secondary px-2.5 py-1"
                        >
                          取消
                        </button>
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <strong className="break-words"><MathRichText text={entry.left} inline compact /></strong>
                        <span className="opacity-50">↔</span>
                        <strong className="break-words"><MathRichText text={entry.right} inline compact /></strong>
                        <span
                          className={
                            'ps-tag ' +
                            (entry.status === 'confirmed'
                              ? 'bg-[var(--ps-success-soft)] text-[var(--ps-success)]'
                              : 'bg-[var(--ps-surface-tint)] text-[var(--ps-ink-secondary)]')
                          }
                        >
                          {entry.status === 'confirmed' ? '已确认' : '已撤销'}
                        </span>
                        {entry.domain && (
                          <span className="ps-tag bg-[var(--ps-accent-soft)] text-[var(--ps-accent)]">
                            <MathRichText text={entry.domain} inline compact />
                          </span>
                        )}
                      </div>
                      <p className="text-[11px] text-[var(--ps-ink-secondary)]">
                        更新于 {entry.updatedAt.slice(0, 10)}
                        {entry.sourceDocId ? ' · 关联文档词条' : ''}
                      </p>
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                      <button
                        type="button"
                        aria-label={`编辑 ${entry.left}`}
                        onClick={() => startEdit(entry)}
                        className="ps-btn-secondary p-1.5"
                      >
                        <Pencil size={13} />
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleRevokeOrRestore(entry)}
                        className="ps-btn-secondary px-2 py-1"
                      >
                        {entry.status === 'confirmed' ? (
                          <span>撤销</span>
                        ) : (
                          <>
                            <RotateCcw size={12} />
                            <span>恢复</span>
                          </>
                        )}
                      </button>
                      <button
                        type="button"
                        aria-label={`删除 ${entry.left}`}
                        onClick={() => handleDelete(entry)}
                        className="inline-flex items-center justify-center gap-1 rounded-lg px-2 py-1.5 text-[var(--ps-danger)] hover:bg-[var(--ps-danger-soft)]"
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
