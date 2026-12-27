import { Check, Copy, EyeOff, Image as ImageIcon, Moon, RotateCcw, Sparkles, Sun, Upload, X } from 'lucide-react';
import { useState } from 'react';
import { AESTHETIC_PRESETS, ARTWORK_PATHS, ARTWORK_SETS, ARTWORK_SLOTS } from '../../data/artworks';
import { usePrototypeStore } from '../../store/usePrototypeStore';
import type { ArtworkSlotId } from '../../types/models';
import { cn } from '../../utils/cn';

export function VisualReviewStudio() {
  const {
    aesthetic,
    setAesthetic,
    theme,
    toggleTheme,
    artworkSet,
    applyArtworkSet,
    artworkOverrides,
    setSlotArtwork,
    resetArtworkOverrides,
    resolveArtwork,
    studioHidden,
    setStudioHidden,
    studioOpen,
    setStudioOpen,
    setOverlay,
    overlays,
    notify,
  } = usePrototypeStore();

  const [activeTab, setActiveTab] = useState<'style' | 'art' | 'states'>('style');
  const [copied, setCopied] = useState(false);

  if (studioHidden) return null;

  const handleLocalUpload = (slot: ArtworkSlotId, file: File | undefined) => {
    if (!file) return;
    const url = URL.createObjectURL(file);
    setSlotArtwork(slot, url);
    notify(`已临时替换为本地图片：${file.name}`);
  };

  const buildSummaryText = () => {
    const styleName = AESTHETIC_PRESETS.find((p) => p.id === aesthetic)?.name ?? aesthetic;
    const slotLines = ARTWORK_SLOTS.map((s) => {
      const ov = artworkOverrides[s.slot];
      const val = !ov ? `套图-${artworkSet}` : ov.startsWith('blob:') ? '本地上传自定义图' : `套图-${ov}`;
      return `${s.label}: ${val}`;
    }).join(' | ');
    return `风格=${styleName}(${theme}) · ${slotLines}`;
  };

  const handleCopySummary = async () => {
    const text = buildSummaryText();
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      // Fallback ignored in restricted clipboard contexts
    }
    setCopied(true);
    notify('已复制当前视觉搭配方案摘要');
    window.setTimeout(() => setCopied(false), 1800);
  };

  if (!studioOpen) {
    return (
      <button
        type="button"
        onClick={() => setStudioOpen(true)}
        className="fixed bottom-[68px] right-3 lg:bottom-5 lg:right-auto lg:left-4 z-40 flex items-center gap-1.5 h-8 lg:h-9 px-2.5 lg:px-3 rounded-full bg-[var(--ps-surface-raised)] border border-[var(--ps-border-strong)] text-[12px] lg:text-[12.5px] font-medium text-[var(--ps-ink)] shadow-[var(--ps-shadow-md)] hover:border-[var(--ps-accent)] hover:text-[var(--ps-accent)] transition-colors"
        title="打开视觉验收面板（Shift+V 可完全隐藏）"
      >
        <Sparkles className="w-3.5 h-3.5 text-[var(--ps-warm)]" />
        <span className="hidden sm:inline">视觉验收</span>
        <span className="sm:hidden">验收</span>
      </button>
    );
  }

  return (
    <section
      aria-label="视觉验收面板"
      className="fixed bottom-20 lg:bottom-5 left-3 right-3 sm:right-auto sm:left-4 sm:w-[368px] z-50 max-h-[76dvh] flex flex-col rounded-[16px] bg-[var(--ps-surface-raised)] border border-[var(--ps-border-strong)] shadow-[var(--ps-shadow-lg)] overflow-hidden"
    >
      {/* Header */}
      <div className="flex items-center justify-between gap-2 px-4 py-3 border-b border-[var(--ps-border)]">
        <div className="flex items-center gap-2 min-w-0">
          <Sparkles className="w-4 h-4 text-[var(--ps-warm)] shrink-0" />
          <h2 className="text-[14px] font-semibold truncate">视觉验收台</h2>
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setStudioHidden(true)}
            className="grid place-items-center w-8 h-8 rounded-lg text-[var(--ps-ink-muted)] hover:bg-[var(--ps-bg-subtle)] hover:text-[var(--ps-ink)]"
            title="彻底隐藏面板（按 Shift+V 恢复）"
          >
            <EyeOff className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => setStudioOpen(false)}
            aria-label="收起视觉验收面板"
            className="grid place-items-center w-8 h-8 rounded-lg text-[var(--ps-ink-muted)] hover:bg-[var(--ps-bg-subtle)] hover:text-[var(--ps-ink)]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Tabs */}
      <div className="flex gap-1 p-2 border-b border-[var(--ps-border)] bg-[var(--ps-bg-subtle)]">
        {(
          [
            ['style', '配色与风格'],
            ['art', '插图更换'],
            ['states', '边界态演示'],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            onClick={() => setActiveTab(id)}
            className={cn(
              'flex-1 h-8 rounded-[8px] text-[12.5px] font-medium transition-colors',
              activeTab === id
                ? 'bg-[var(--ps-surface)] text-[var(--ps-accent)] shadow-[var(--ps-shadow-sm)]'
                : 'text-[var(--ps-ink-secondary)] hover:text-[var(--ps-ink)]',
            )}
          >
            {label}
          </button>
        ))}
      </div>

      {/* Body */}
      <div className="flex-1 overflow-y-auto p-3.5 space-y-3.5 text-[13px]">
        {activeTab === 'style' && (
          <>
            <div className="flex items-center justify-between px-1">
              <span className="text-[var(--ps-ink-secondary)]">明暗主题</span>
              <button
                type="button"
                onClick={toggleTheme}
                className="flex items-center gap-1.5 h-8 px-3 rounded-full border border-[var(--ps-border)] bg-[var(--ps-surface)] text-[12.5px] font-medium"
              >
                {theme === 'dark' ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
                <span>{theme === 'dark' ? '切回浅色' : '切至深色'}</span>
              </button>
            </div>
            <div className="space-y-2">
              {AESTHETIC_PRESETS.map((preset) => {
                const selected = aesthetic === preset.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => setAesthetic(preset.id)}
                    className={cn(
                      'w-full flex items-center gap-3 p-3 rounded-[12px] border text-left transition-colors',
                      selected
                        ? 'border-[var(--ps-accent)] bg-[var(--ps-accent-soft)]'
                        : 'border-[var(--ps-border)] bg-[var(--ps-surface)] hover:border-[var(--ps-border-strong)]',
                    )}
                  >
                    <div className="flex -space-x-1 shrink-0">
                      <span className="w-5 h-5 rounded-full border border-black/10" style={{ backgroundColor: preset.lightSwatch }} />
                      <span className="w-5 h-5 rounded-full border border-black/10" style={{ backgroundColor: preset.accentSwatch }} />
                      <span className="w-5 h-5 rounded-full border border-black/10" style={{ backgroundColor: preset.warmSwatch }} />
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="font-medium text-[var(--ps-ink)]">{preset.name}</p>
                      <p className="text-[11.5px] text-[var(--ps-ink-muted)] truncate">{preset.desc}</p>
                    </div>
                    {selected && <Check className="w-4 h-4 text-[var(--ps-accent)] shrink-0" />}
                  </button>
                );
              })}
            </div>
          </>
        )}

        {activeTab === 'art' && (
          <>
            <div className="flex items-center justify-between gap-2">
              <span className="text-[12px] font-medium text-[var(--ps-ink-secondary)]">一键切换整套插图</span>
              <button
                type="button"
                onClick={resetArtworkOverrides}
                className="flex items-center gap-1 text-[11.5px] text-[var(--ps-ink-muted)] hover:text-[var(--ps-accent)]"
              >
                <RotateCcw className="w-3 h-3" />
                <span>重置</span>
              </button>
            </div>
            <div className="grid grid-cols-3 gap-2">
              {ARTWORK_SETS.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => applyArtworkSet(s.id)}
                  className={cn(
                    'flex flex-col items-start gap-1 p-2 rounded-[10px] border text-left transition-colors',
                    artworkSet === s.id && Object.keys(artworkOverrides).length === 0
                      ? 'border-[var(--ps-accent)] bg-[var(--ps-accent-soft)]'
                      : 'border-[var(--ps-border)] bg-[var(--ps-surface)] hover:border-[var(--ps-border-strong)]',
                  )}
                >
                  <img
                    src={ARTWORK_PATHS[s.id].heroBanner}
                    alt={s.name}
                    className="w-full h-10 object-cover rounded-md"
                  />
                  <span className="text-[11px] font-medium truncate w-full">{s.name.split(' · ')[1]}</span>
                </button>
              ))}
            </div>

            <div className="pt-2 border-t border-[var(--ps-border)] space-y-3">
              <p className="text-[12px] font-medium text-[var(--ps-ink-secondary)]">单图位混搭 / 本地上传试用</p>
              {ARTWORK_SLOTS.map((slot) => {
                const currentSrc = resolveArtwork(slot.slot);
                return (
                  <div key={slot.slot} className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[12.5px] font-medium flex items-center gap-1.5">
                        <ImageIcon className="w-3.5 h-3.5 text-[var(--ps-ink-muted)]" />
                        {slot.label}
                      </span>
                      <label className="flex items-center gap-1 text-[11.5px] text-[var(--ps-accent)] hover:underline cursor-pointer">
                        <Upload className="w-3 h-3" />
                        <span>上传替换</span>
                        <input
                          type="file"
                          accept="image/*"
                          className="hidden"
                          onChange={(e) => {
                            handleLocalUpload(slot.slot, e.target.files?.[0]);
                            e.target.value = '';
                          }}
                        />
                      </label>
                    </div>
                    <div className="grid grid-cols-3 gap-1.5">
                      {ARTWORK_SETS.map((set) => {
                        const path = ARTWORK_PATHS[set.id][slot.slot];
                        const isActive = currentSrc === path;
                        return (
                          <button
                            key={set.id}
                            type="button"
                            onClick={() => setSlotArtwork(slot.slot, set.id)}
                            className={cn(
                              'relative rounded-lg overflow-hidden border-2 transition-colors',
                              isActive ? 'border-[var(--ps-accent)]' : 'border-transparent opacity-75 hover:opacity-100',
                            )}
                          >
                            <img src={path} alt={`${slot.label} - ${set.name}`} className="w-full h-12 object-cover" />
                          </button>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
          </>
        )}

        {activeTab === 'states' && (
          <div className="space-y-2">
            <p className="text-[12px] text-[var(--ps-ink-muted)]">
              一键预览平时需要特定系统/网络条件才会出现的弹窗与提示状态：
            </p>
            <button
              type="button"
              onClick={() => setOverlay('externalShareOpen', true)}
              className="w-full flex items-center justify-between px-3 py-2.5 rounded-[10px] border border-[var(--ps-border)] bg-[var(--ps-surface)] hover:border-[var(--ps-accent)] text-left"
            >
              <span>微信 / QQ 外部文件三选接收面板</span>
              <span className="text-[11px] text-[var(--ps-accent)]">触发</span>
            </button>
            <button
              type="button"
              onClick={() => setOverlay('duplicateDialogOpen', true)}
              className="w-full flex items-center justify-between px-3 py-2.5 rounded-[10px] border border-[var(--ps-border)] bg-[var(--ps-surface)] hover:border-[var(--ps-accent)] text-left"
            >
              <span>PDF 上传 SHA-256 重复拦截弹窗</span>
              <span className="text-[11px] text-[var(--ps-accent)]">触发</span>
            </button>
            <button
              type="button"
              onClick={() =>
                setOverlay('quickLookupText', 'Parameter-Efficient Fine-Tuning (PEFT) 冻结主干参数只微调少量适配器。')
              }
              className="w-full flex items-center justify-between px-3 py-2.5 rounded-[10px] border border-[var(--ps-border)] bg-[var(--ps-surface)] hover:border-[var(--ps-accent)] text-left"
            >
              <span>外部划词快查抽屉 (QuickLookup)</span>
              <span className="text-[11px] text-[var(--ps-accent)]">触发</span>
            </button>
            <button
              type="button"
              onClick={() => setOverlay('showOfflineBanner', !overlays.showOfflineBanner)}
              className="w-full flex items-center justify-between px-3 py-2.5 rounded-[10px] border border-[var(--ps-border)] bg-[var(--ps-surface)] hover:border-[var(--ps-accent)] text-left"
            >
              <span>首页离线队列与缓存提示条</span>
              <span className="text-[11px] text-[var(--ps-accent)]">
                {overlays.showOfflineBanner ? '隐藏' : '显示'}
              </span>
            </button>
          </div>
        )}
      </div>

      {/* Footer summary copy */}
      <div className="px-3.5 py-2.5 border-t border-[var(--ps-border)] bg-[var(--ps-bg-subtle)] flex items-center justify-between gap-2">
        <span className="text-[11px] text-[var(--ps-ink-muted)] truncate">
          按 Shift+V 隐藏面板便于截图
        </span>
        <button
          type="button"
          onClick={handleCopySummary}
          className="flex items-center gap-1 h-7 px-2.5 rounded-full bg-[var(--ps-surface)] border border-[var(--ps-border)] text-[11.5px] font-medium shrink-0 hover:border-[var(--ps-accent)]"
        >
          {copied ? <Check className="w-3 h-3 text-[var(--ps-success)]" /> : <Copy className="w-3 h-3" />}
          <span>{copied ? '已复制' : '复制方案'}</span>
        </button>
      </div>
    </section>
  );
}
