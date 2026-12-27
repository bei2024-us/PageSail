import { Check, CheckCircle2, Info, KeyRound, Loader2, Moon, Sun } from 'lucide-react';
import { AESTHETIC_PRESETS } from '../data/artworks';
import { usePrototypeStore } from '../store/usePrototypeStore';
import { cn } from '../utils/cn';

export function SettingsView() {
  const {
    aesthetic,
    setAesthetic,
    theme,
    toggleTheme,
    defaultReadingMode,
    setDefaultReadingMode,
    byok,
    updateByok,
    testByokConnection,
    setOverlay,
  } = usePrototypeStore();

  return (
    <div className="max-w-[820px] mx-auto px-4 sm:px-6 lg:px-10 py-6 lg:py-9 space-y-7">
      <div className="space-y-1">
        <h1 className="font-display text-[26px] font-semibold">偏好设置</h1>
        <p className="text-[13.5px] text-[var(--ps-ink-muted)]">
          配置界面美学、默认阅读模式以及本机 BYOK 大模型密钥。
        </p>
      </div>

      {/* Appearance & Aesthetic */}
      <section className="ps-card p-5 sm:p-6 space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="text-[16px] font-semibold">外观与视觉美学</h2>
          <button
            type="button"
            onClick={toggleTheme}
            className="inline-flex items-center gap-1.5 h-8 px-3 rounded-full border border-[var(--ps-border)] text-[12.5px] font-medium"
          >
            {theme === 'dark' ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
            {theme === 'dark' ? '浅色书页' : '深色墨夜'}
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          {AESTHETIC_PRESETS.map((preset) => {
            const active = aesthetic === preset.id;
            return (
              <button
                key={preset.id}
                type="button"
                onClick={() => setAesthetic(preset.id)}
                className={cn(
                  'p-3.5 rounded-[12px] border text-left space-y-2 transition-colors',
                  active
                    ? 'border-[var(--ps-accent)] bg-[var(--ps-accent-soft)]'
                    : 'border-[var(--ps-border)] hover:border-[var(--ps-border-strong)]',
                )}
              >
                <div className="flex items-center justify-between">
                  <div className="flex -space-x-1">
                    <span className="w-4 h-4 rounded-full border border-black/10" style={{ backgroundColor: preset.lightSwatch }} />
                    <span className="w-4 h-4 rounded-full border border-black/10" style={{ backgroundColor: preset.accentSwatch }} />
                    <span className="w-4 h-4 rounded-full border border-black/10" style={{ backgroundColor: preset.warmSwatch }} />
                  </div>
                  {active && <Check className="w-4 h-4 text-[var(--ps-accent)]" />}
                </div>
                <div>
                  <p className="text-[13.5px] font-semibold">{preset.name}</p>
                  <p className="text-[11.5px] text-[var(--ps-ink-muted)] mt-0.5">{preset.enName}</p>
                </div>
              </button>
            );
          })}
        </div>
      </section>

      {/* Reading Default Mode */}
      <section className="ps-card p-5 sm:p-6 flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-1">
          <h2 className="text-[16px] font-semibold">默认阅读模式</h2>
          <p className="text-[13px] text-[var(--ps-ink-secondary)]">
            默认「沉浸模式」仅运行本机 MiniLM 检索，不会在滚动时自动外发云端请求。
          </p>
        </div>
        <div className="flex p-1 rounded-full bg-[var(--ps-bg-subtle)] border border-[var(--ps-border)]">
          {(['immersive', 'sky'] as const).map((m) => (
            <button
              key={m}
              type="button"
              onClick={() => setDefaultReadingMode(m)}
              className={cn(
                'h-8 px-4 rounded-full text-[13px] font-medium transition-colors',
                defaultReadingMode === m
                  ? 'bg-[var(--ps-surface)] text-[var(--ps-accent)] shadow-[var(--ps-shadow-sm)]'
                  : 'text-[var(--ps-ink-secondary)]',
              )}
            >
              {m === 'immersive' ? '沉浸模式' : '思跃模式'}
            </button>
          ))}
        </div>
      </section>

      {/* Multi-protocol BYOK Card */}
      <section className="ps-card p-5 sm:p-6 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-1">
            <h2 className="text-[16px] font-semibold flex items-center gap-2">
              <KeyRound className="w-4 h-4 text-[var(--ps-accent)]" />
              自定义生成模型密钥（BYOK）
            </h2>
            <p className="text-[12.5px] text-[var(--ps-ink-muted)]">
              API Key 仅保存在本机设备中，后端不落库、不记录日志；支持 OpenAI 与 Anthropic 兼容协议。
            </p>
          </div>
          <label className="inline-flex items-center gap-2 text-[13px] font-medium">
            <input
              type="checkbox"
              checked={byok.enabled}
              onChange={(e) => updateByok({ enabled: e.target.checked })}
              className="w-4 h-4 accent-[var(--ps-accent)]"
            />
            启用 BYOK
          </label>
        </div>

        <div className="flex gap-2 p-1 rounded-[10px] bg-[var(--ps-bg-subtle)] w-fit">
          {(['openai', 'anthropic'] as const).map((proto) => (
            <button
              key={proto}
              type="button"
              onClick={() =>
                updateByok({
                  protocol: proto,
                  baseUrl:
                    proto === 'openai' ? 'https://api.openai.com/v1' : 'https://api.anthropic.com',
                  model: proto === 'openai' ? 'gpt-4.1-mini' : 'claude-3-7-sonnet-latest',
                })
              }
              className={cn(
                'h-8 px-3.5 rounded-[7px] text-[12.5px] font-medium transition-colors',
                byok.protocol === proto
                  ? 'bg-[var(--ps-surface)] text-[var(--ps-ink)] shadow-[var(--ps-shadow-sm)]'
                  : 'text-[var(--ps-ink-secondary)]',
              )}
            >
              {proto === 'openai' ? 'OpenAI 兼容' : 'Anthropic 兼容'}
            </button>
          ))}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-[13.5px]">
          <label className="space-y-1.5 sm:col-span-2">
            <span className="text-[12.5px] font-medium text-[var(--ps-ink-secondary)]">API Base URL</span>
            <input
              type="url"
              value={byok.baseUrl}
              onChange={(e) => updateByok({ baseUrl: e.target.value })}
              className="w-full h-10 px-3 rounded-[10px] border border-[var(--ps-border-strong)] bg-[var(--ps-surface)] font-mono-data text-base sm:text-[13px]"
            />
          </label>
          <label className="space-y-1.5">
            <span className="text-[12.5px] font-medium text-[var(--ps-ink-secondary)]">模型名称</span>
            <input
              type="text"
              value={byok.model}
              onChange={(e) => updateByok({ model: e.target.value })}
              className="w-full h-10 px-3 rounded-[10px] border border-[var(--ps-border-strong)] bg-[var(--ps-surface)] font-mono-data text-base sm:text-[13px]"
            />
          </label>
          <label className="space-y-1.5">
            <span className="text-[12.5px] font-medium text-[var(--ps-ink-secondary)]">API Key（本机存储）</span>
            <input
              type="password"
              value={byok.apiKeyMask}
              onChange={(e) => updateByok({ apiKeyMask: e.target.value })}
              placeholder="sk-…"
              className="w-full h-10 px-3 rounded-[10px] border border-[var(--ps-border-strong)] bg-[var(--ps-surface)] font-mono-data text-base sm:text-[13px]"
            />
          </label>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
          <button
            type="button"
            onClick={testByokConnection}
            disabled={byok.lastTestStatus === 'testing'}
            className="inline-flex items-center gap-2 h-9 px-4 rounded-[var(--ps-radius-control)] border border-[var(--ps-border-strong)] text-[13px] font-medium hover:border-[var(--ps-accent)] hover:text-[var(--ps-accent)]"
          >
            {byok.lastTestStatus === 'testing' && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
            测试连通性（模拟）
          </button>
          {byok.lastTestStatus === 'ok' && (
            <span className="inline-flex items-center gap-1.5 text-[12.5px] text-[var(--ps-success)] tabular-nums">
              <CheckCircle2 className="w-4 h-4" />
              连通正常 · {byok.lastTestLatencyMs} ms
            </span>
          )}
        </div>
      </section>

      {/* Device & About */}
      <section className="ps-card p-5 flex flex-wrap items-center justify-between gap-3 text-[13.5px]">
        <div>
          <p className="font-medium">设备标识与版本</p>
          <p className="text-[12px] text-[var(--ps-ink-muted)] font-mono-data mt-0.5">
            Device UUID: 4f8a21c0-demo-pagesail-v12
          </p>
        </div>
        <button
          type="button"
          onClick={() => setOverlay('aboutOpen', true)}
          className="inline-flex items-center gap-1.5 h-9 px-3.5 rounded-[var(--ps-radius-control)] border border-[var(--ps-border)] text-[13px] hover:border-[var(--ps-accent)]"
        >
          <Info className="w-4 h-4" />
          关于页航
        </button>
      </section>
    </div>
  );
}
