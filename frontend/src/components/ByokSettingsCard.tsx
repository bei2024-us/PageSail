import { useEffect, useRef, useState } from 'react';
import {
  CheckCircle2,
  ChevronDown,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  RotateCcw,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import { cn } from '../lib/utils';
import {
  BYOK_PRESETS,
  BYOK_PROTOCOL_OPTIONS,
  DEFAULT_BYOK_CONFIG,
  clearByokConfig,
  getByokStorageKey,
  loadByokConfig,
  resolveByokStorageMode,
  saveByokConfig,
  validateByokConfig,
  type ByokConfig,
  type ByokLlmProtocol,
} from '../lib/byokPreferences';
import {
  fetchLlmStatus,
  testByokConnection,
  type ByokTestConnectionResult,
  type LlmStatusResponse,
} from '../api/llm';
import { SettingsSectionCard } from './settings/SettingsSectionCard';

const STORAGE_OPTIONS = [
  { value: 'session', label: '仅本次会话', hint: '关闭标签页后自动清除，适合公用设备。' },
  { value: 'local', label: '长期保存在本机', hint: '保存在当前设备，下次打开时可直接复用。' },
] as const;

const normalizedOrigin = (value: string): string | null => {
  const trimmed = value.trim();
  if (!trimmed) return null;
  try {
    return new URL(trimmed).origin;
  } catch {
    return null;
  }
};

const isConfigEqual = (a: ByokConfig, b: ByokConfig): boolean =>
  a.enabled === b.enabled
  && a.protocol === b.protocol
  && a.baseUrl === b.baseUrl
  && a.model === b.model
  && a.apiKey === b.apiKey
  && resolveByokStorageMode(a) === resolveByokStorageMode(b);

const providerKeyClearedNotice =
  '服务商已切换，出于安全考虑，之前服务商的 API Key 已清除，请重新填写。';

export default function ByokSettingsCard({
  defaultExpanded = false,
}: {
  isDarkMode: boolean;
  defaultExpanded?: boolean;
}) {
  const [savedSnapshot, setSavedSnapshot] = useState<ByokConfig>(() => loadByokConfig());
  const [config, setConfig] = useState<ByokConfig>(() => savedSnapshot);
  const [expanded, setExpanded] = useState<boolean>(() => Boolean(defaultExpanded || config.enabled));
  const storageMode = resolveByokStorageMode(config);
  const isDirty = !isConfigEqual(config, savedSnapshot);
  const isDirtyRef = useRef(isDirty);
  const savedStorageModeRef = useRef(resolveByokStorageMode(savedSnapshot));
  isDirtyRef.current = isDirty;
  savedStorageModeRef.current = resolveByokStorageMode(savedSnapshot);
  const [showKey, setShowKey] = useState(false);
  const [status, setStatus] = useState<LlmStatusResponse | null>(null);
  const [statusError, setStatusError] = useState('');
  const [notice, setNotice] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<ByokTestConnectionResult | null>(null);

  useEffect(() => {
    if (defaultExpanded) {
      setExpanded(true);
    }
  }, [defaultExpanded]);

  useEffect(() => {
    let active = true;
    void fetchLlmStatus()
      .then((res) => {
        if (!active) return;
        setStatus(res);
        setStatusError('');
      })
      .catch(() => {
        if (!active) return;
        setStatusError('暂未连上后端服务，仅显示本机配置状态');
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const storageKey = getByokStorageKey();
    const handleStorage = (event: StorageEvent) => {
      if (event.key !== storageKey && event.key !== null) return;
      if (event.storageArea && event.storageArea !== window.localStorage) return;
      if (savedStorageModeRef.current === 'session') return;
      const reloaded = loadByokConfig();
      if (isDirtyRef.current) {
        setSavedSnapshot(reloaded);
        setNotice({
          tone: 'ok',
          text: '其他标签页已更新 BYOK 配置；当前未保存草稿已保留。',
        });
        return;
      }
      setSavedSnapshot(reloaded);
      setConfig(reloaded);
      if (reloaded.enabled) setExpanded(true);
      setTestResult(null);
      setNotice({ tone: 'ok', text: '已同步其他标签页的 BYOK 配置变更。' });
    };
    window.addEventListener('storage', handleStorage);
    return () => window.removeEventListener('storage', handleStorage);
  }, []);

  const inputClass =
    'ps-select min-h-10 w-full px-3 py-2 text-base sm:text-sm placeholder:text-[color:var(--ps-ink-muted)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ps-accent)]';
  const segmentClass = (active: boolean) =>
    cn(
      'min-h-10 flex-1 px-1.5 text-xs font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ps-accent)]',
      active ? 'ps-btn-primary' : 'ps-btn-ghost',
    );

  const activePreset = BYOK_PRESETS.find(
    (item) =>
      item.protocol === config.protocol
      && item.baseUrl === config.baseUrl.trim().replace(/\/+$/, ''),
  );
  const modelPlaceholder =
    activePreset?.modelPlaceholder ?? '例如 gpt-4o-mini / claude-3-5-sonnet-latest';
  const protocolShortLabel =
    BYOK_PROTOCOL_OPTIONS.find((item) => item.value === config.protocol)?.shortLabel ??
    config.protocol;
  const storageLabel =
    STORAGE_OPTIONS.find((item) => item.value === storageMode)?.label ?? '仅本次会话';

  const summaryText = config.enabled
    ? `已开启 · ${protocolShortLabel}${config.model.trim() ? ` · ${config.model.trim()}` : ''} · ${storageLabel}`
    : config.model.trim() || config.apiKey.trim()
      ? `未启用（已保留本机草稿：${protocolShortLabel}${config.model.trim() ? ` · ${config.model.trim()}` : ''}）`
      : '当前使用平台默认模型';

  const handleProtocolChange = (protocol: ByokLlmProtocol) => {
    const prevDefault = BYOK_PROTOCOL_OPTIONS.find((item) => item.value === config.protocol)?.defaultBaseUrl;
    const nextDefault =
      BYOK_PROTOCOL_OPTIONS.find((item) => item.value === protocol)?.defaultBaseUrl ?? config.baseUrl;
    const nextBaseUrl =
      !config.baseUrl.trim() || config.baseUrl.trim().replace(/\/+$/, '') === prevDefault
        ? nextDefault
        : config.baseUrl;
    const shouldClearKey =
      Boolean(config.apiKey.trim())
      && normalizedOrigin(config.baseUrl) !== normalizedOrigin(nextBaseUrl);
    setTestResult(null);
    setNotice(shouldClearKey ? { tone: 'ok', text: providerKeyClearedNotice } : null);
    setConfig((prev) => ({
      ...prev,
      protocol,
      baseUrl: nextBaseUrl,
      apiKey: shouldClearKey ? '' : prev.apiKey,
    }));
  };

  const handlePreset = (presetId: string) => {
    const preset = BYOK_PRESETS.find((item) => item.id === presetId);
    if (!preset) return;
    const shouldClearKey =
      Boolean(config.apiKey.trim())
      && normalizedOrigin(config.baseUrl) !== normalizedOrigin(preset.baseUrl);
    setTestResult(null);
    setNotice(shouldClearKey ? { tone: 'ok', text: providerKeyClearedNotice } : null);
    setConfig((prev) => ({
      ...prev,
      protocol: preset.protocol,
      baseUrl: preset.baseUrl,
      model: prev.model.trim() || preset.modelPlaceholder,
      apiKey: shouldClearKey ? '' : prev.apiKey,
    }));
  };

  const handleSave = () => {
    const err = validateByokConfig(config);
    if (err) {
      setNotice({ tone: 'error', text: err });
      setExpanded(true);
      return;
    }
    if (!saveByokConfig(config)) {
      setNotice({ tone: 'error', text: '未能完成保存或清除旧密钥，请检查浏览器存储权限。' });
      return;
    }
    setSavedSnapshot({ ...config, storageMode });
    const text =
      storageMode === 'session'
        ? '已保存（仅本次会话，关闭标签页后清除）'
        : config.enabled
          ? '已保存并启用自带模型（仅存本机）'
          : '已保存（当前未启用 BYOK）';
    setNotice({ tone: 'ok', text });
  };

  const handleClear = () => {
    const cleared = clearByokConfig();
    const next = { ...DEFAULT_BYOK_CONFIG };
    setSavedSnapshot(next);
    setConfig(next);
    setTestResult(null);
    setNotice(
      cleared
        ? { tone: 'ok', text: '已清除本机与当前会话保存的 API Key 与模型配置' }
        : { tone: 'error', text: '未能清除全部配置，请检查浏览器存储权限。' },
    );
  };

  const handleTest = async () => {
    const err = validateByokConfig(config, { requireComplete: true });
    if (err) {
      setNotice({ tone: 'error', text: err });
      setTestResult(null);
      return;
    }
    setTesting(true);
    setNotice(null);
    setTestResult(null);
    try {
      const result = await testByokConnection(config);
      setTestResult(result);
    } catch (error) {
      setNotice({
        tone: 'error',
        text: error instanceof Error ? error.message : '连通性测试失败，请检查网络或配置',
      });
    } finally {
      setTesting(false);
    }
  };

  const statusBadgeText = (() => {
    if (!status) return statusError || '正在读取服务端策略…';
    if (status.platform_fallback_mode === 'disabled') {
      return '服务端未开启平台兜底：须配置 BYOK 才能调用生成式 AI';
    }
    if (status.platform_fallback_mode === 'unlimited') {
      return '当前为开发期无限兜底模式（未填 BYOK 时自动走平台默认模型）';
    }
    const remaining = status.free_quota_remaining ?? 0;
    const total = status.free_daily_quota ?? 0;
    return `今日平台免费兜底剩余 ${remaining} / ${total} 次（用尽后需配置 BYOK）`;
  })();

  return (
    <SettingsSectionCard
      eyebrow="BYOK LLM"
      title="自带模型（BYOK）"
      description="支持 OpenAI Chat、OpenAI Responses 与 Anthropic 兼容协议；密钥仅保存在当前设备。"
      saveMode="manual"
      icon={<KeyRound className="h-5 w-5" />}
    >
      <div className="space-y-4">
        <div
          className={cn(
            'flex items-center gap-2 rounded-[var(--ps-radius-control)] px-3 py-2.5 text-xs leading-5',
            status?.platform_fallback_mode === 'disabled'
              ? 'bg-[var(--ps-warn-soft)] text-[color:var(--ps-warn)]'
              : 'bg-[var(--ps-bg-subtle)] text-[color:var(--ps-ink-secondary)]',
          )}
        >
          <ShieldCheck className="h-4 w-4 shrink-0" />
          <span>{statusBadgeText}</span>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--ps-radius-panel)] border border-[var(--ps-border)] bg-[var(--ps-bg-subtle)]/40 px-4 py-3">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm font-medium text-[color:var(--ps-ink)]">启用自带模型</span>
              {isDirty && (
                <span className="ps-tag bg-[var(--ps-warn-soft)] text-[color:var(--ps-warn)]">
                  有未保存更改
                </span>
              )}
            </div>
            <p className="mt-0.5 truncate text-xs text-[color:var(--ps-ink-muted)]">{summaryText}</p>
          </div>
          <button
            type="button"
            role="switch"
            aria-label="启用自带模型"
            aria-checked={config.enabled}
            onClick={() => {
              const nextEnabled = !config.enabled;
              setNotice(null);
              if (nextEnabled) setExpanded(true);
              setConfig((prev) => ({ ...prev, enabled: nextEnabled }));
            }}
            className={cn(
              'relative inline-flex h-7 w-12 shrink-0 items-center rounded-md transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ps-accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--ps-bg)]',
              config.enabled ? 'bg-[var(--ps-accent)]' : 'bg-[var(--ps-ink-muted)]',
            )}
          >
            <span
              className={cn(
                'inline-block h-5 w-5 transform rounded-sm bg-[var(--ps-accent-ink)] transition-transform',
                config.enabled ? 'translate-x-6' : 'translate-x-1',
              )}
            />
          </button>
        </div>

        {isDirty && !expanded && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--ps-radius-control)] border border-[var(--ps-warn)]/40 bg-[var(--ps-warn-soft)] px-3.5 py-2.5 text-xs text-[color:var(--ps-warn)]">
            <span>配置状态已更改，尚未保存。</span>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handleSave}
                className="ps-btn-primary min-h-9 px-3.5 text-xs"
              >
                保存配置
              </button>
              <button
                type="button"
                onClick={() => setExpanded(true)}
                className="ps-btn-secondary min-h-9 px-3 text-xs"
              >
                展开详细配置
              </button>
            </div>
          </div>
        )}

        {notice && (
          <p
            role="status"
            className={cn(
              'break-words rounded-[var(--ps-radius-control)] px-3 py-2 text-xs',
              notice.tone === 'ok'
                ? 'bg-[var(--ps-success-soft)] text-[color:var(--ps-success)]'
                : 'bg-[var(--ps-danger-soft)] text-[color:var(--ps-danger)]',
            )}
          >
            {notice.text}
          </p>
        )}

        <details
          open={expanded}
          className="group rounded-[var(--ps-radius-panel)] border border-[var(--ps-border)] bg-[var(--ps-surface)]"
        >
          <summary
            onClick={(event) => {
              event.preventDefault();
              setExpanded((prev) => !prev);
            }}
            className="flex min-h-12 cursor-pointer list-none items-center justify-between gap-3 rounded-[var(--ps-radius-panel)] px-4 py-3 text-sm font-medium text-[color:var(--ps-ink)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ps-accent)] [&::-webkit-details-marker]:hidden"
          >
            <span className="min-w-0 truncate">
              {expanded ? '收起详细配置' : '展开详细配置（协议、地址与密钥）'}
            </span>
            <span className="flex shrink-0 items-center gap-2">
              {!expanded && (config.apiKey.trim() || config.model.trim()) && (
                <span className="ps-tag bg-[var(--ps-bg-subtle)] text-[color:var(--ps-ink-secondary)]">
                  已填写
                </span>
              )}
              <ChevronDown className="h-4 w-4 text-[color:var(--ps-ink-muted)] transition-transform duration-200 group-open:rotate-180" />
            </span>
          </summary>

          <div className="space-y-4 border-t border-[var(--ps-border)] p-4">
            <div className="space-y-2">
              <span
                id="byok-protocol-label"
                className="text-sm font-medium text-[color:var(--ps-ink-secondary)]"
              >
                协议类型
              </span>
              <div
                role="group"
                aria-labelledby="byok-protocol-label"
                className="flex gap-1 rounded-[var(--ps-radius-control)] bg-[var(--ps-bg-subtle)] p-1"
              >
                {BYOK_PROTOCOL_OPTIONS.map((option) => (
                  <button
                    key={option.value}
                    type="button"
                    onClick={() => handleProtocolChange(option.value)}
                    aria-pressed={config.protocol === option.value}
                    className={segmentClass(config.protocol === option.value)}
                  >
                    {option.shortLabel}
                  </button>
                ))}
              </div>
              <p className="text-[11px] text-[color:var(--ps-ink-muted)]">
                当前：{BYOK_PROTOCOL_OPTIONS.find((item) => item.value === config.protocol)?.label}
              </p>
            </div>

            <div className="space-y-2">
              <span
                id="byok-presets-label"
                className="text-xs font-medium text-[color:var(--ps-ink-muted)]"
              >
                快捷预设
              </span>
              <div role="group" aria-labelledby="byok-presets-label" className="flex flex-wrap gap-1.5">
                {BYOK_PRESETS.map((preset) => (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => handlePreset(preset.id)}
                    className={cn(
                      'min-h-9 px-3 text-xs',
                      activePreset?.id === preset.id ? 'ps-btn-primary' : 'ps-btn-secondary',
                    )}
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <label
                  htmlFor="byok-base-url"
                  className="block text-sm font-medium text-[color:var(--ps-ink-secondary)]"
                >
                  Base URL（仅 HTTPS）
                </label>
                <input
                  id="byok-base-url"
                  type="url"
                  value={config.baseUrl}
                  onChange={(event) => {
                    setNotice(null);
                    setTestResult(null);
                    setConfig((prev) => ({ ...prev, baseUrl: event.target.value }));
                  }}
                  placeholder="https://api.openai.com/v1"
                  className={inputClass}
                />
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="byok-model"
                  className="block text-sm font-medium text-[color:var(--ps-ink-secondary)]"
                >
                  模型名称
                </label>
                <input
                  id="byok-model"
                  type="text"
                  value={config.model}
                  onChange={(event) => {
                    setNotice(null);
                    setTestResult(null);
                    setConfig((prev) => ({ ...prev, model: event.target.value }));
                  }}
                  placeholder={modelPlaceholder}
                  className={inputClass}
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="byok-api-key"
                className="block text-sm font-medium text-[color:var(--ps-ink-secondary)]"
              >
                API Key
              </label>
              <div className="relative">
                <input
                  id="byok-api-key"
                  type={showKey ? 'text' : 'password'}
                  autoComplete="off"
                  value={config.apiKey}
                  onChange={(event) => {
                    setNotice(null);
                    setTestResult(null);
                    setConfig((prev) => ({ ...prev, apiKey: event.target.value }));
                  }}
                  placeholder="仅保存在本机浏览器/设备，后端不落库不打日志"
                  className={cn(inputClass, 'pr-12')}
                />
                <button
                  type="button"
                  aria-label={showKey ? '隐藏 API Key' : '显示 API Key'}
                  onClick={() => setShowKey((prev) => !prev)}
                  className="ps-btn-ghost absolute right-0.5 top-1/2 min-h-10 min-w-10 -translate-y-1/2 p-2"
                >
                  {showKey ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
            </div>

            <fieldset className="min-w-0 space-y-1.5">
              <legend className="text-sm font-medium text-[color:var(--ps-ink-secondary)]">
                密钥保存方式
              </legend>
              <div className="flex gap-1 rounded-[var(--ps-radius-control)] bg-[var(--ps-bg-subtle)] p-1">
                {STORAGE_OPTIONS.map(({ value, label, hint }) => (
                  <button
                    key={value}
                    type="button"
                    value={value}
                    title={hint}
                    aria-pressed={storageMode === value}
                    className={segmentClass(storageMode === value)}
                    onClick={() => {
                      setNotice(null);
                      setConfig((prev) => ({ ...prev, storageMode: value }));
                    }}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <p className="grid text-[11px] leading-5 text-[color:var(--ps-ink-muted)]">
                {STORAGE_OPTIONS.map(({ value, hint }) => (
                  <span
                    key={value}
                    className={cn('col-start-1 row-start-1', storageMode !== value && 'invisible')}
                  >
                    {hint}
                  </span>
                ))}
              </p>
            </fieldset>

            {testResult && (
              <div
                role="status"
                className={cn(
                  'flex items-start gap-2 break-words rounded-[var(--ps-radius-control)] px-3 py-2 text-xs leading-5',
                  testResult.ok
                    ? 'bg-[var(--ps-success-soft)] text-[color:var(--ps-success)]'
                    : 'bg-[var(--ps-danger-soft)] text-[color:var(--ps-danger)]',
                )}
              >
                {testResult.ok ? (
                  <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
                ) : (
                  <XCircle className="mt-0.5 h-4 w-4 shrink-0" />
                )}
                <span>
                  {testResult.ok
                    ? `连接成功（${testResult.protocol} · ${testResult.model} · ${testResult.latency_ms} ms）`
                    : `连接失败（${testResult.error_code ?? 'error'}）：${testResult.message ?? '请检查地址、模型与密钥'}`}
                </span>
              </div>
            )}

            <div className="flex flex-wrap items-center gap-2 pt-1">
              <button
                type="button"
                onClick={handleSave}
                className="ps-btn-primary min-h-10 flex-1 px-4 text-sm"
              >
                保存配置
              </button>
              <button
                type="button"
                disabled={testing}
                onClick={() => void handleTest()}
                className="ps-btn-secondary min-h-10 flex-1 whitespace-nowrap px-3 text-sm disabled:opacity-60"
              >
                {testing && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                测试连通性
              </button>
              <button
                type="button"
                onClick={handleClear}
                className="ps-btn-ghost min-h-10 px-3 text-sm"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                清除
              </button>
            </div>

            <p className="text-[11px] leading-5 text-[color:var(--ps-ink-muted)]">
              说明：密钥经 HTTPS 请求头透传，后端不落库、不记日志。Embedding 向量仍由平台统一管理以保证检索空间一致。微信/QQ 临时阅读会话不会自动外发您的密钥或文件。
            </p>
          </div>
        </details>
      </div>
    </SettingsSectionCard>
  );
}
