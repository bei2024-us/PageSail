import { useShallow } from 'zustand/react/shallow';
import { useCallback, useEffect, useState } from 'react';
import { motion } from 'motion/react';
import { ArrowLeft, Headphones, Trash2 } from 'lucide-react';
import { cn } from '../lib/utils';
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

export default function AudioResourceManagement({ onBack }: { onBack: () => void }) {
  const { theme } = useAppStore(useShallow((state) => ({
    theme: state.theme,
  })));
  const isDarkMode = theme === 'dark';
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
      className={cn(
        'min-h-screen font-sans transition-colors duration-700',
        isDarkMode ? 'bg-[#151518] text-[#E0E0E0]' : 'bg-[#F9F8F6] text-[#2C2C2C]',
      )}
    >
      <header
        className={cn(
          'section-header section-back sticky top-0 z-20 flex items-center justify-between border-b p-6 backdrop-blur-2xl',
          isDarkMode ? 'border-white/5 bg-[#151518]/78' : 'border-black/5 bg-[#F9F8F6]/82',
        )}
      >
        <button
          onClick={onBack}
          className={cn('rounded-full p-2 -ml-2 transition-colors', isDarkMode ? 'hover:bg-white/10' : 'hover:bg-black/5')}
        >
          <ArrowLeft className={cn('h-6 w-6', isDarkMode ? 'text-gray-300' : 'text-gray-600')} />
        </button>
        <div className="text-center">
          <div className={cn('text-[11px] font-medium tracking-[0.3em] uppercase', isDarkMode ? 'text-gray-400' : 'text-gray-500')}>
            Audio Center
          </div>
          <h1 className={cn('mt-2 text-lg font-semibold', isDarkMode ? 'text-gray-100' : 'text-gray-900')}>音频资源管理</h1>
        </div>
        <div className="w-10" />
      </header>

      <main className="mx-auto flex max-w-4xl flex-col gap-6 px-5 pb-16 pt-6">
        <section
          className={cn(
            'audio-layout rounded-[28px] border p-5 backdrop-blur-xl',
            isDarkMode ? 'border-white/8 bg-[#1C1C1E]/82' : 'border-black/5 bg-white/88',
          )}
        >
          <div className="flex flex-col gap-4 md:flex-row md:items-start md:justify-between">
            <div>
              <div className={cn('text-[11px] uppercase tracking-[0.28em]', isDarkMode ? 'text-gray-500' : 'text-gray-400')}>
                Audio Control
              </div>
              <h2 className={cn('mt-2 text-xl font-semibold', isDarkMode ? 'text-gray-100' : 'text-gray-900')}>
                本地音频缓存
              </h2>
              <p className={cn('mt-1 text-sm leading-6', isDarkMode ? 'text-gray-400' : 'text-gray-600')}>
                统一管理已下载到本机的单篇伴读播客与思想织锦音频；这里只释放本机空间，不删除云端播客。
              </p>
            </div>
            <button
              onClick={() => void handleClearAllAudio()}
              disabled={audioRecords.length === 0 || isAudioActionLoading}
              className={cn(
                'rounded-2xl border px-4 py-2.5 text-sm font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-60',
                isDarkMode ? 'border-white/10 bg-white/5 text-gray-100 hover:bg-white/10' : 'border-black/8 bg-white text-gray-700 hover:bg-[#FFF1F1]',
              )}
            >
              清空本地音频缓存
            </button>
          </div>

          <div className="audio-stats mt-4 grid gap-3 md:grid-cols-3">
            <div className={cn('rounded-2xl border p-4', isDarkMode ? 'border-white/8 bg-white/[0.03]' : 'border-black/5 bg-[#FAFAFC]')}>
              <div className={cn('text-[12px] uppercase tracking-[0.14em]', isDarkMode ? 'text-gray-500' : 'text-gray-400')}>缓存条数</div>
              <div className={cn('mt-2 text-base font-medium', isDarkMode ? 'text-gray-100' : 'text-gray-900')}>
                {audioRecords.length} 条
              </div>
            </div>
            <div className={cn('rounded-2xl border p-4', isDarkMode ? 'border-white/8 bg-white/[0.03]' : 'border-black/5 bg-[#FAFAFC]')}>
              <div className={cn('text-[12px] uppercase tracking-[0.14em]', isDarkMode ? 'text-gray-500' : 'text-gray-400')}>估算容量</div>
              <div className={cn('mt-2 text-base font-medium', isDarkMode ? 'text-gray-100' : 'text-gray-900')}>
                {formatBytes(totalBytes)}
              </div>
            </div>
            <div className={cn('rounded-2xl border p-4', isDarkMode ? 'border-white/8 bg-white/[0.03]' : 'border-black/5 bg-[#FAFAFC]')}>
              <div className={cn('text-[12px] uppercase tracking-[0.14em]', isDarkMode ? 'text-gray-500' : 'text-gray-400')}>最近更新</div>
              <div className={cn('audio-updated mt-2 text-base font-medium', isDarkMode ? 'text-gray-100' : 'text-gray-900')}>
                {formatDateTime(audioRecords[0]?.cachedAt)}
              </div>
            </div>
          </div>

          {audioActionMessage && (
            <div className={cn('mt-4 rounded-2xl border px-4 py-3 text-sm leading-6', isDarkMode ? 'border-white/8 bg-white/[0.03] text-gray-300' : 'border-black/5 bg-[#FAFAFC] text-gray-600')}>
              {audioActionMessage}
            </div>
          )}

          <div className="audio-records mt-4 space-y-3">
            {audioRecords.length === 0 ? (
              <div className={cn('rounded-2xl border px-4 py-4 text-sm leading-6', isDarkMode ? 'border-white/8 bg-white/[0.03] text-gray-400' : 'border-black/5 bg-[#FAFAFC] text-gray-500')}>
                当前还没有本地音频缓存。你可以先在播客播放器右上角 `...` 菜单中下载到本地。
              </div>
            ) : (
              audioRecords.map((record) => (
                <div
                  key={`${record.kind}:${record.ownerId}`}
                  className={cn(
                    'flex flex-col gap-3 rounded-2xl border p-4 md:flex-row md:items-center md:justify-between',
                    isDarkMode ? 'border-white/8 bg-white/[0.03]' : 'border-black/5 bg-[#FAFAFC]',
                  )}
                >
                  <div className="min-w-0">
                    <div className={cn('text-[11px] uppercase tracking-[0.18em]', isDarkMode ? 'text-gray-500' : 'text-gray-400')}>
                      {record.ownerId.startsWith('tts-cloud:') ? '电脑百炼 · OSS' : record.ownerId.startsWith('tts-mock:') ? '电脑替身 · 测试' : resolveAudioKindLabel(record.kind)}
                    </div>
                    <div className={cn('mt-1 truncate text-base font-medium', isDarkMode ? 'text-gray-100' : 'text-gray-900')}>
                      {record.title}
                    </div>
                    <div className={cn('mt-1 text-sm leading-6', isDarkMode ? 'text-gray-400' : 'text-gray-600')}>
                      {formatBytes(record.byteSize)} · 下载于 {formatDateTime(record.cachedAt)}
                    </div>
                  </div>
                  <button
                    onClick={() => void handleRemoveAudio(record)}
                    disabled={isAudioActionLoading}
                    className={cn(
                      'inline-flex items-center justify-center gap-2 rounded-2xl px-4 py-2.5 text-sm font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-60',
                      isDarkMode ? 'bg-white/[0.06] text-gray-100 hover:bg-white/[0.1]' : 'bg-[#FFF1F1] text-[#B42318] hover:bg-[#FFE4E1]',
                    )}
                  >
                    <Trash2 className="h-4 w-4" />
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
