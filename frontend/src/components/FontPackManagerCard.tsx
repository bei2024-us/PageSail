import { Check, Download, Loader2, Trash2, Type, Upload } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  LATIN_FONT_OPTIONS,
  downloadFontPack,
  formatFontBytes,
  importLocalFontFile,
  listFontPackStatuses,
  loadActiveFontPackId,
  loadActiveLatinFontId,
  removeFontPack,
  selectFontPack,
  selectLatinFont,
  type FontPackStatus,
  type LatinFontId,
} from '../lib/fontPacks';
import { cn } from '../lib/utils';

type FontPackManagerCardProps = {
  compact?: boolean;
};

export function FontPackManagerCard({ compact = false }: FontPackManagerCardProps) {
  const [packs, setPacks] = useState<FontPackStatus[]>([]);
  const [activeId, setActiveId] = useState<string>(() => loadActiveFontPackId());
  const [latinFontId, setLatinFontId] = useState<LatinFontId>(() => loadActiveLatinFontId());
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [progress, setProgress] = useState<number>(0);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const refresh = useCallback(async () => {
    const next = await listFontPackStatuses();
    setPacks(next);
    setActiveId(loadActiveFontPackId());
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const handleSelect = async (pack: FontPackStatus) => {
    setMessage(null);
    setBusyId(pack.id);
    try {
      const loaded = await selectFontPack(pack.id);
      if (!loaded) {
        setMessage({ kind: 'error', text: '该字体尚未缓存在本机，请先下载。' });
      } else {
        setActiveId(loaded.id);
        setMessage({ kind: 'ok', text: `已切换阅读字体为「${loaded.name}」。` });
      }
    } catch (error) {
      setMessage({
        kind: 'error',
        text: error instanceof Error ? error.message : '字体切换失败。',
      });
    } finally {
      setBusyId(null);
    }
  };

  const handleDownload = async (pack: FontPackStatus) => {
    setMessage(null);
    setDownloadingId(pack.id);
    setProgress(0);
    try {
      await downloadFontPack(pack.id, (pct) => setProgress(pct));
      await selectFontPack(pack.id);
      await refresh();
      setMessage({ kind: 'ok', text: `「${pack.name}」已下载至本机并启用，断网也可使用。` });
    } catch (error) {
      setMessage({
        kind: 'error',
        text: error instanceof Error ? error.message : '字体下载失败，请检查网络或稍后重试。',
      });
    } finally {
      setDownloadingId(null);
      setProgress(0);
    }
  };

  const handleRemove = async (pack: FontPackStatus) => {
    setMessage(null);
    setBusyId(pack.id);
    try {
      await removeFontPack(pack.id);
      await refresh();
      setMessage({ kind: 'ok', text: `已清理本机缓存的「${pack.name}」。` });
    } catch {
      setMessage({ kind: 'error', text: '删除缓存字体失败。' });
    } finally {
      setBusyId(null);
    }
  };

  const handleImportFile = async (file: File | null) => {
    if (!file) return;
    setMessage(null);
    setBusyId('import');
    try {
      const imported = await importLocalFontFile(file);
      await refresh();
      setMessage({ kind: 'ok', text: `已导入并启用「${imported.name}」，仅保存在本机。` });
    } catch (error) {
      setMessage({
        kind: 'error',
        text: error instanceof Error ? error.message : '字体文件导入失败。',
      });
    } finally {
      setBusyId(null);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const cachedTotalBytes = packs.reduce((sum, p) => sum + (p.cachedBytes ?? 0), 0);

  return (
    <section className="ps-card p-5 sm:p-6 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <h2 className="text-[16px] font-semibold flex items-center gap-2 text-[var(--ps-ink)]">
            <Type className="w-4 h-4 text-[var(--ps-accent)]" />
            <span>阅读字体与离线字体包</span>
          </h2>
          <p className="text-[13px] text-[var(--ps-ink-secondary)] leading-[1.5]">
            默认已完整内置「思源宋体 + Inter + JetBrains Mono」全字库，断网与联网一致。其他开源字体按需下载并缓存至本机。
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {cachedTotalBytes > 0 && (
            <span className="ps-tag bg-[var(--ps-bg-subtle)] text-[var(--ps-ink-secondary)] tabular-nums">
              已缓存 {formatFontBytes(cachedTotalBytes)}
            </span>
          )}
          <input
            ref={fileInputRef}
            type="file"
            accept=".woff2,.ttf,.otf,font/woff2,font/ttf,font/otf"
            className="hidden"
            onChange={(e) => void handleImportFile(e.target.files?.[0] ?? null)}
          />
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            disabled={busyId === 'import'}
            className="ps-btn-secondary h-8.5 px-3 text-[12.5px]"
          >
            {busyId === 'import' ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Upload className="w-3.5 h-3.5" />
            )}
            <span>导入本机字体</span>
          </button>
        </div>
      </div>

      {message && (
        <div
          role="status"
          className={cn(
            'rounded-[10px] px-3.5 py-2 text-[12.5px]',
            message.kind === 'ok'
              ? 'bg-[var(--ps-success-soft)] text-[var(--ps-success)]'
              : 'bg-[var(--ps-danger-soft)] text-[var(--ps-danger)]',
          )}
        >
          {message.text}
        </div>
      )}

      <div className="space-y-2 rounded-[12px] border border-[var(--ps-border)] bg-[var(--ps-bg-subtle)]/40 p-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-[12.5px] font-medium text-[var(--ps-ink)]">英文字体搭配</p>
          <p className="text-[11.5px] text-[var(--ps-ink-muted)]">优先用于英文标题与正文，中文自动匹配所选字库</p>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
          {LATIN_FONT_OPTIONS.map((opt) => {
            const active = latinFontId === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                aria-pressed={active}
                onClick={() => {
                  selectLatinFont(opt.id);
                  setLatinFontId(opt.id);
                  setMessage({ kind: 'ok', text: `已切换英文字体为「${opt.label}」。` });
                }}
                className={cn(
                  'flex items-center justify-between gap-2 rounded-[9px] border px-3 py-2 text-left transition-colors',
                  active
                    ? 'border-[var(--ps-accent)] bg-[var(--ps-accent-soft)]/60 text-[var(--ps-accent)]'
                    : 'border-[var(--ps-border)] bg-[var(--ps-surface)] text-[var(--ps-ink-secondary)] hover:border-[var(--ps-border-strong)]',
                )}
              >
                <span className="text-[12px] font-medium truncate">{opt.label}</span>
                <span className="text-[14px] shrink-0" style={{ fontFamily: opt.cssStack }}>
                  {opt.sample}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      <div className={cn('grid gap-3', compact ? 'grid-cols-1 sm:grid-cols-2' : 'grid-cols-1 sm:grid-cols-2')}>
        {packs.map((pack) => {
          const isActive = activeId === pack.id;
          const isDownloading = downloadingId === pack.id;
          const isBusy = busyId === pack.id;
          return (
            <div
              key={pack.id}
              className={cn(
                'flex flex-col justify-between gap-3 rounded-[12px] border p-4 transition-colors',
                isActive
                  ? 'border-[var(--ps-accent)] bg-[var(--ps-accent-soft)]/50'
                  : 'border-[var(--ps-border)] bg-[var(--ps-bg-subtle)]/50 hover:border-[var(--ps-border-strong)]',
              )}
            >
              <div className="space-y-1.5">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <p className="text-[14px] font-semibold text-[var(--ps-ink)]">{pack.name}</p>
                      {pack.source === 'builtin' && (
                        <span className="ps-tag bg-[var(--ps-success-soft)] text-[var(--ps-success)]">
                          已内置
                        </span>
                      )}
                      {pack.source === 'local' && (
                        <span className="ps-tag bg-[var(--ps-warm-soft)] text-[var(--ps-warm-ink)]">
                          本机导入
                        </span>
                      )}
                    </div>
                    <p className="text-[11.5px] text-[var(--ps-ink-muted)] mt-0.5 tabular-nums">
                      {pack.englishName} · {pack.license}
                      {pack.source !== 'builtin'
                        ? ` · ${formatFontBytes(pack.cachedBytes ?? pack.approxBytes)}`
                        : ''}
                    </p>
                  </div>
                  {isActive && (
                    <span className="grid place-items-center w-5 h-5 rounded-full bg-[var(--ps-accent)] text-[var(--ps-accent-ink)] shrink-0">
                      <Check className="w-3 h-3" />
                    </span>
                  )}
                </div>
                {!compact && (
                  <p className="text-[12.5px] text-[var(--ps-ink-secondary)] leading-[1.45]">
                    {pack.description}
                  </p>
                )}
              </div>

              <div className="flex items-center justify-between gap-2 pt-2 border-t border-[var(--ps-border)]">
                {pack.installed ? (
                  <button
                    type="button"
                    disabled={isActive || isBusy}
                    onClick={() => void handleSelect(pack)}
                    className={cn(
                      'h-8 px-3 text-[12px]',
                      isActive ? 'ps-btn-ghost text-[var(--ps-accent)] font-medium opacity-100!' : 'ps-btn-secondary',
                    )}
                  >
                    {isActive ? '当前使用中' : '设为阅读字体'}
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={isDownloading}
                    onClick={() => void handleDownload(pack)}
                    className="ps-btn-primary h-8 px-3 text-[12px]"
                  >
                    {isDownloading ? (
                      <>
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        <span className="tabular-nums">{progress > 0 ? `${progress}%` : '下载中'}</span>
                      </>
                    ) : (
                      <>
                        <Download className="w-3.5 h-3.5" />
                        <span>下载并启用</span>
                      </>
                    )}
                  </button>
                )}

                {pack.source !== 'builtin' && pack.installed && (
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => void handleRemove(pack)}
                    aria-label={`删除 ${pack.name} 缓存`}
                    className="ps-btn-ghost h-8 w-8 p-0 text-[var(--ps-ink-muted)] hover:text-[var(--ps-danger)] hover:bg-[var(--ps-danger-soft)]"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}
