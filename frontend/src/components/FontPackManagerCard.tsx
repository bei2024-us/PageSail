import { ArrowRight, Check, ChevronDown, Download, Loader2, Trash2, Type, Upload } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  LATIN_FONT_OPTIONS,
  downloadFontPack,
  formatFontBytes,
  getAllFontPackDefinitions,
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
  mode?: 'full' | 'compact' | 'settings';
  onFontChange?: () => void;
  onOpenResources?: () => void;
};

export function FontPackManagerCard({
  compact = false,
  mode,
  onFontChange,
  onOpenResources,
}: FontPackManagerCardProps) {
  const effectiveMode = mode ?? (compact ? 'compact' : 'full');
  const isCompact = effectiveMode === 'compact';
  const isSettingsMode = effectiveMode === 'settings';
  const [packs, setPacks] = useState<FontPackStatus[]>(() =>
    getAllFontPackDefinitions().map((pack) => ({
      ...pack,
      installed: pack.source === 'builtin',
      cachedBytes: null,
    })),
  );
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
        onFontChange?.();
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
      onFontChange?.();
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
      onFontChange?.();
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
      onFontChange?.();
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
  const installedPacks = packs.filter((p) => p.installed);
  const downloadableCount = packs.filter((p) => !p.installed && p.source === 'remote').length;

  const hiddenFileInput = (
    <input
      ref={fileInputRef}
      type="file"
      accept=".woff2,.ttf,.otf,font/woff2,font/ttf,font/otf"
      className="hidden"
      onChange={(e) => void handleImportFile(e.target.files?.[0] ?? null)}
    />
  );

  const importButton = (
    <button
      type="button"
      onClick={() => fileInputRef.current?.click()}
      disabled={busyId === 'import'}
      className="ps-btn-secondary min-h-9 px-3 text-[12.5px]"
    >
      {busyId === 'import' ? (
        <Loader2 className="h-3.5 w-3.5 animate-spin" />
      ) : (
        <Upload className="h-3.5 w-3.5" />
      )}
      <span>导入本机字体</span>
    </button>
  );

  const statusBanner = message && (
    <div
      role="status"
      className={cn(
        'rounded-[var(--ps-radius-control)] px-3.5 py-2 text-[12.5px]',
        message.kind === 'ok'
          ? 'bg-[var(--ps-success-soft)] text-[color:var(--ps-success)]'
          : 'bg-[var(--ps-danger-soft)] text-[color:var(--ps-danger)]',
      )}
    >
      {message.text}
    </div>
  );

  const packGrid = (list: FontPackStatus[]) => (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
      {list.map((pack) => {
        const isActive = activeId === pack.id;
        const isDownloading = downloadingId === pack.id;
        const isBusy = busyId === pack.id;
        return (
          <div
            key={pack.id}
            className={cn(
              'flex flex-col justify-between gap-3 rounded-[var(--ps-radius-panel)] border p-3.5 transition-colors',
              isActive
                ? 'border-[var(--ps-accent)] bg-[var(--ps-accent-soft)]/50'
                : 'border-[var(--ps-border)] bg-[var(--ps-surface)] hover:border-[var(--ps-border-strong)]',
            )}
          >
            <div className="space-y-1.5">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <p className="text-[13.5px] font-semibold text-[color:var(--ps-ink)]">{pack.name}</p>
                    {pack.source === 'builtin' && (
                      <span className="ps-tag bg-[var(--ps-success-soft)] text-[color:var(--ps-success)]">
                        已内置
                      </span>
                    )}
                    {pack.source === 'local' && (
                      <span className="ps-tag bg-[var(--ps-warm-soft)] text-[color:var(--ps-warm-ink)]">
                        本机导入
                      </span>
                    )}
                  </div>
                  <p className="mt-0.5 text-[11.5px] tabular-nums text-[color:var(--ps-ink-muted)]">
                    {pack.englishName} · {pack.license}
                    {pack.source !== 'builtin'
                      ? ` · ${formatFontBytes(pack.cachedBytes ?? pack.approxBytes)}`
                      : ''}
                  </p>
                </div>
                {isActive && (
                  <span className="grid size-5 shrink-0 place-items-center rounded-full bg-[var(--ps-accent)] text-[color:var(--ps-accent-ink)]">
                    <Check className="h-3 w-3" />
                  </span>
                )}
              </div>
              {!isCompact && (
                <p className="text-[12px] leading-[1.5] text-[color:var(--ps-ink-secondary)]">
                  {pack.description}
                </p>
              )}
            </div>

            <div className="flex items-center justify-between gap-2 border-t border-[var(--ps-border)] pt-2.5">
              {pack.installed ? (
                <button
                  type="button"
                  disabled={isActive || isBusy}
                  onClick={() => void handleSelect(pack)}
                  className={cn(
                    'min-h-9 px-3 text-[12px]',
                    isActive
                      ? 'ps-btn-ghost font-medium text-[color:var(--ps-accent)] opacity-100!'
                      : 'ps-btn-secondary',
                  )}
                >
                  {isActive ? '当前使用中' : '设为阅读字体'}
                </button>
              ) : (
                <button
                  type="button"
                  disabled={isDownloading}
                  onClick={() => void handleDownload(pack)}
                  className="ps-btn-primary min-h-9 px-3 text-[12px]"
                >
                  {isDownloading ? (
                    <>
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      <span className="tabular-nums">{progress > 0 ? `${progress}%` : '下载中'}</span>
                    </>
                  ) : (
                    <>
                      <Download className="h-3.5 w-3.5" />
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
                  className="ps-btn-ghost h-9 w-9 p-0 text-[color:var(--ps-ink-muted)] hover:bg-[var(--ps-danger-soft)] hover:text-[color:var(--ps-danger)]"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );

  const latinFontSelector = (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-1.5">
        <p className="text-sm font-medium text-[color:var(--ps-ink-secondary)]">英文字体搭配</p>
        <p className="text-[11.5px] text-[color:var(--ps-ink-muted)]">
          优先用于英文标题与正文，中文自动匹配所选字库
        </p>
      </div>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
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
                onFontChange?.();
              }}
              className={cn(
                'flex min-h-11 rounded-[var(--ps-radius-control)] border px-3 py-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ps-accent)]',
                isSettingsMode
                  ? 'flex-col items-start justify-center gap-0.5'
                  : 'items-center justify-between gap-2',
                active
                  ? 'border-[var(--ps-accent)] bg-[var(--ps-accent-soft)] text-[color:var(--ps-accent)]'
                  : 'border-[var(--ps-border)] bg-[var(--ps-surface)] text-[color:var(--ps-ink-secondary)] hover:border-[var(--ps-border-strong)]',
              )}
            >
              <span className={cn('text-[12px] font-medium', !isSettingsMode && 'truncate')}>
                {opt.label}
              </span>
              <span className="shrink-0 text-[13.5px]" style={{ fontFamily: opt.cssStack }}>
                {opt.sample}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );

  if (isSettingsMode) {
    const summaryParts: string[] = [];
    if (downloadableCount > 0) summaryParts.push(`可下载 ${downloadableCount} 套`);
    if (cachedTotalBytes > 0) summaryParts.push(`已缓存 ${formatFontBytes(cachedTotalBytes)}`);

    return (
      <div className="space-y-5">
        {statusBanner}

        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-1.5">
            <p className="text-sm font-medium text-[color:var(--ps-ink-secondary)]">
              中文字体（已安装快选）
            </p>
            <p className="text-[11.5px] text-[color:var(--ps-ink-muted)] tabular-nums">
              已就绪 {installedPacks.length} 套
            </p>
          </div>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {installedPacks.map((pack) => {
              const isActive = activeId === pack.id;
              const isBusy = busyId === pack.id;
              return (
                <button
                  key={pack.id}
                  type="button"
                  aria-pressed={isActive}
                  disabled={isBusy}
                  onClick={() => void handleSelect(pack)}
                  className={cn(
                    'flex min-h-12 items-center justify-between gap-2.5 rounded-[var(--ps-radius-panel)] border px-3.5 py-2.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ps-accent)]',
                    isActive
                      ? 'border-[var(--ps-accent)] bg-[var(--ps-accent-soft)] text-[color:var(--ps-ink)]'
                      : 'border-[var(--ps-border)] bg-[var(--ps-surface)] text-[color:var(--ps-ink-secondary)] hover:border-[var(--ps-border-strong)]',
                  )}
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="truncate text-[13.5px] font-semibold text-[color:var(--ps-ink)]">
                        {pack.name}
                      </span>
                      {pack.source === 'builtin' && (
                        <span className="ps-tag bg-[var(--ps-success-soft)] text-[color:var(--ps-success)]">
                          已内置
                        </span>
                      )}
                      {pack.source === 'local' && (
                        <span className="ps-tag bg-[var(--ps-warm-soft)] text-[color:var(--ps-warm-ink)]">
                          本机导入
                        </span>
                      )}
                    </div>
                    <span className="mt-0.5 block truncate text-[11px] text-[color:var(--ps-ink-muted)]">
                      {pack.englishName}
                    </span>
                  </div>
                  {isActive && (
                    <span className="grid size-5 shrink-0 place-items-center rounded-full bg-[var(--ps-accent)] text-[color:var(--ps-accent-ink)]">
                      <Check className="h-3 w-3" />
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </div>

        {latinFontSelector}

        <details className="group rounded-[var(--ps-radius-panel)] border border-[var(--ps-border)] bg-[var(--ps-bg-subtle)]/40">
          <summary className="flex min-h-12 cursor-pointer list-none items-center justify-between gap-3 rounded-[var(--ps-radius-panel)] px-4 py-3 text-sm font-medium text-[color:var(--ps-ink)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ps-accent)] [&::-webkit-details-marker]:hidden">
            <span className="min-w-0 truncate">管理离线字体包与本机导入</span>
            <span className="flex shrink-0 items-center gap-2">
              {summaryParts.length > 0 && (
                <span className="ps-tag bg-[var(--ps-surface)] text-[color:var(--ps-ink-secondary)] tabular-nums">
                  {summaryParts.join(' · ')}
                </span>
              )}
              <ChevronDown className="h-4 w-4 text-[color:var(--ps-ink-muted)] transition-transform duration-200 group-open:rotate-180" />
            </span>
          </summary>

          <div className="space-y-4 border-t border-[var(--ps-border)] p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs leading-5 text-[color:var(--ps-ink-secondary)]">
                开源字体按需下载并缓存至本机，断网可用；也可导入 .woff2 / .ttf / .otf 字体文件。
              </p>
              <div className="flex flex-wrap items-center gap-2">
                {hiddenFileInput}
                {importButton}
                {onOpenResources && (
                  <button
                    type="button"
                    onClick={onOpenResources}
                    className="ps-btn-ghost min-h-9 px-2.5 text-xs text-[color:var(--ps-accent)]"
                  >
                    前往「设备与资源」管理缓存
                    <ArrowRight className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            </div>

            {packGrid(packs)}
          </div>
        </details>
      </div>
    );
  }

  return (
    <section className="ps-card space-y-4 p-5 sm:p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <h2 className="flex items-center gap-2 text-[16px] font-semibold text-[var(--ps-ink)]">
            <Type className="h-4 w-4 text-[var(--ps-accent)]" />
            <span>阅读字体与离线字体包</span>
          </h2>
          <p className="text-[13px] leading-[1.5] text-[var(--ps-ink-secondary)]">
            默认已完整内置「思源宋体 + Inter + JetBrains Mono」全字库，断网与联网一致。其他开源字体按需下载并缓存至本机。
          </p>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          {cachedTotalBytes > 0 && (
            <span className="ps-tag bg-[var(--ps-bg-subtle)] text-[var(--ps-ink-secondary)] tabular-nums">
              已缓存 {formatFontBytes(cachedTotalBytes)}
            </span>
          )}
          {hiddenFileInput}
          {importButton}
        </div>
      </div>

      {statusBanner}

      <div className="rounded-[12px] border border-[var(--ps-border)] bg-[var(--ps-bg-subtle)]/40 p-3.5">
        {latinFontSelector}
      </div>

      {packGrid(packs)}
    </section>
  );
}
