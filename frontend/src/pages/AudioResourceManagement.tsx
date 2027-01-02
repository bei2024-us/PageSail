import { SectionSubNav, RESOURCE_TABS } from '../components/SectionSubNav';
import type { AppView } from '../lib/navigation';
import { useCallback, useEffect, useState } from 'react';
import { motion } from 'motion/react';
import { ArrowLeft, Trash2 } from 'lucide-react';
import { getArtworkPath } from '../lib/aestheticPreferences';
import {
  clearAllCachedAudio,
  listCachedAudioRecords,
  removeCachedAudio,
  type AudioCacheRecord,
} from '../offline/audioCache';
import { useAppStore } from '../store/useAppStore';

const formatBytes = (bytes: number): string => {
  if (bytes <= 0) {
    return '0 B';
  }
  const units = ['B', 'KB', 'MB', 'GB'];
  let value = bytes;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }
  return `${value >= 100 || unitIndex === 0 ? value.toFixed(0) : value.toFixed(1)} ${units[unitIndex]}`;
};

const formatDateTime = (value: string | null | undefined): string => {
  if (!value) {
    return '暂无记录';
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return '暂无记录';
  }
  return date.toLocaleString('zh-CN', { hour12: false });
};

const resolveAudioKindLabel = (kind: AudioCacheRecord['kind']): string =>
  kind === 'document' ? '单篇伴读播客' : '思想织锦';

export default function AudioResourceManagement({ onBack, onNavigate }: {
  onBack: () => void;
  onNavigate?: (view: AppView) => void;
}) {
  const aesthetic = useAppStore((state) => state.aesthetic);
  const [audioRecords, setAudioRecords] = useState<AudioCacheRecord[]>([]);
  const [audioActionMessage, setAudioActionMessage] = useState<string | null>(null);
  const [isAudioActionLoading, setIsAudioActionLoading] = useState(false);

  const refreshRecords = useCallback(async () => {
    setAudioRecords(await listCachedAudioRecords());
  }, []);

  useEffect(() => {
    void refreshRecords();
  }, [refreshRecords]);

  const totalBytes = audioRecords.reduce((sum, item) => sum + item.byteSize, 0);

  const handleRemoveAudio = async (record: AudioCacheRecord) => {
    setIsAudioActionLoading(true);
    try {
      await removeCachedAudio(record.kind, record.ownerId);
      await refreshRecords();
      setAudioActionMessage(`已删除《${record.title}》的本地音频缓存。`);
    } finally {
      setIsAudioActionLoading(false);
    }
  };

  const handleClearAllAudio = async () => {
    setIsAudioActionLoading(true);
    try {
      await clearAllCachedAudio();
      await refreshRecords();
      setAudioActionMessage('已清空全部本地音频缓存；云端播客仍保留，下次播放会按需重新下载。');
    } finally {
      setIsAudioActionLoading(false);
    }
  };

  return (
    <motion.div
      initial={{ opacity: 0.85 }}
      animate={{ opacity: 1 }}
      transition={{ duration: 0.12 }}
      className="min-h-screen bg-[var(--ps-bg)] font-sans text-[color:var(--ps-ink)]"
    >
      <SectionSubNav
        eyebrow="Resources"
        title="本机与存储"
        description="管理已缓存在本机的伴读播客与思想织锦音频。"
        tabs={RESOURCE_TABS}
        activeView="audio-resources"
        onNavigate={onNavigate ?? (() => onBack())}
        actions={
          <button type="button" aria-label="返回本机存储" onClick={onBack} className="ps-btn-ghost px-3 py-2 text-sm md:hidden">
            <ArrowLeft size={16} />返回
          </button>
        }
      />

      <main className="mx-auto flex max-w-6xl flex-col gap-5 px-4 pb-16 pt-5 sm:px-6 lg:px-8">
        <section className="ps-card min-w-0 p-4 sm:p-6">
          <div className="flex flex-wrap items-center gap-4">
            <img src={getArtworkPath(aesthetic, 'audioCover')} alt="" className="size-20 shrink-0 rounded-[var(--ps-radius-control)] object-cover" />
            <div className="min-w-[12rem] flex-1">
              <div className="text-[11px] font-medium uppercase tracking-[0.16em] text-[color:var(--ps-ink-muted)]">
                Audio Control
              </div>
              <h2 className="mt-1 font-display text-lg font-semibold">
                本地音频缓存
              </h2>
              <p className="mt-1 text-sm leading-6 text-[color:var(--ps-ink-secondary)] [overflow-wrap:anywhere]">
                统一管理已下载到本机的单篇伴读播客与思想织锦音频；这里只释放本机空间，不删除云端播客。
              </p>
            </div>
            <button
              onClick={() => void handleClearAllAudio()}
              disabled={audioRecords.length === 0 || isAudioActionLoading}
              className="ps-btn-secondary shrink-0 px-4 py-2.5 text-sm disabled:cursor-not-allowed disabled:opacity-60"
            >
              清空本地音频缓存
            </button>
          </div>

          <div className="audio-stats mt-4 grid gap-3 md:grid-cols-3">
            <div className="ps-card-subtle p-4">
              <div className="text-[11px] font-medium uppercase tracking-[0.16em] text-[color:var(--ps-ink-muted)]">缓存条数</div>
              <div className="font-mono-data tabular-nums mt-2 text-base font-medium">
                {audioRecords.length} 条
              </div>
            </div>
            <div className="ps-card-subtle p-4">
              <div className="text-[11px] font-medium uppercase tracking-[0.16em] text-[color:var(--ps-ink-muted)]">估算容量</div>
              <div className="font-mono-data tabular-nums mt-2 text-base font-medium">
                {formatBytes(totalBytes)}
              </div>
            </div>
            <div className="ps-card-subtle p-4">
              <div className="text-[11px] font-medium uppercase tracking-[0.16em] text-[color:var(--ps-ink-muted)]">最近更新</div>
              <div className="font-mono-data tabular-nums mt-2 text-base font-medium">
                {formatDateTime(audioRecords[0]?.cachedAt)}
              </div>
            </div>
          </div>

          {audioActionMessage && (
            <div className="mt-4 ps-card-subtle px-4 py-3 text-sm leading-6 text-[color:var(--ps-ink-secondary)] [overflow-wrap:anywhere]">
              {audioActionMessage}
            </div>
          )}

          <div className="audio-records mt-4 space-y-3">
            {audioRecords.length === 0 ? (
              <div className="ps-card-subtle px-4 py-4 text-sm leading-6 text-[color:var(--ps-ink-muted)]">
                当前还没有本地音频缓存。你可以先在播客播放器右上角「更多」菜单中下载到本地。
              </div>
            ) : (
              audioRecords.map((record) => (
                <div
                  key={`${record.kind}:${record.ownerId}`}
                  className="flex flex-col gap-3 ps-card-subtle p-4 md:flex-row md:items-center md:justify-between"
                >
                  <div className="min-w-0">
                    <div className="ps-tag bg-[var(--ps-accent-soft)] text-[color:var(--ps-accent)]">
                      {record.ownerId.startsWith('tts-cloud:') ? '电脑百炼 · OSS' : record.ownerId.startsWith('tts-mock:') ? '电脑替身 · 测试' : resolveAudioKindLabel(record.kind)}
                    </div>
                    <div className="mt-1 truncate text-base font-medium">
                      {record.title}
                    </div>
                    <div className="mt-1 text-sm leading-6 text-[color:var(--ps-ink-secondary)] [overflow-wrap:anywhere]">
                      {formatBytes(record.byteSize)} · 下载于 {formatDateTime(record.cachedAt)}
                    </div>
                  </div>
                  <button
                    onClick={() => void handleRemoveAudio(record)}
                    disabled={isAudioActionLoading}
                    className="ps-btn-ghost shrink-0 px-4 py-2.5 text-sm disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    <Trash2 className="text-[color:var(--ps-danger)] h-4 w-4" />
                    删除本地音频缓存
                  </button>
                </div>
              ))
            )}
          </div>
        </section>
      </main>
    </motion.div>
  );
}
