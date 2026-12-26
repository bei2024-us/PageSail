import { useEffect, useState } from 'react';
import { CheckCircle2, Eye, EyeOff, KeyRound, Loader2, RotateCcw, ShieldCheck, XCircle } from 'lucide-react';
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

const providerKeyClearedNotice = '服务商已切换，出于安全考虑，之前服务商的 API Key 已清除，请重新填写。';

export default function ByokSettingsCard({ isDarkMode }: { isDarkMode: boolean }) {
  const [config, setConfig] = useState<ByokConfig>(() => loadByokConfig());
  const storageMode = resolveByokStorageMode(config);
  const [showKey, setShowKey] = useState(false);
  const [status, setStatus] = useState<LlmStatusResponse | null>(null);
  const [statusError, setStatusError] = useState('');
  const [notice, setNotice] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<ByokTestConnectionResult | null>(null);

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
      setConfig(loadByokConfig());
      setTestResult(null);
      setNotice({ tone: 'ok', text: '已同步其他标签页的 BYOK 配置变更。' });
    };
    window.addEventListener('storage', handleStorage);
    return () => window.removeEventListener('storage', handleStorage);
  }, []);

  const inputClass = cn(
    'w-full rounded-xl border px-3 py-2 text-base sm:text-sm outline-none transition-colors',
    isDarkMode
      ? 'border-white/10 bg-[#151518] text-gray-100 placeholder:text-gray-500 focus:border-[#9F7AEA]'
      : 'border-black/10 bg-[#FAFAFA] text-gray-900 placeholder:text-gray-400 focus:border-[#6B46C1]',
  );

  const segmentClass = (active: boolean) =>
    cn(
      'flex-1 rounded-lg py-1.5 px-2 text-xs font-medium transition-colors',
      active
        ? isDarkMode
          ? 'bg-[#2C2C2E] text-gray-100 shadow-sm'
          : 'bg-white text-gray-900 shadow-sm'
        : 'text-gray-500',
    );

  const activePreset = BYOK_PRESETS.find(
    (item) => item.protocol === config.protocol && item.baseUrl === config.baseUrl.trim().replace(/\/+$/, ''),
  );
  const modelPlaceholder = activePreset?.modelPlaceholder ?? '例如 gpt-4o-mini / claude-3-5-sonnet-latest';

  const handleProtocolChange = (protocol: ByokLlmProtocol) => {
    const prevDefault = BYOK_PROTOCOL_OPTIONS.find((item) => item.value === config.protocol)?.defaultBaseUrl;
    const nextDefault = BYOK_PROTOCOL_OPTIONS.find((item) => item.value === protocol)?.defaultBaseUrl ?? config.baseUrl;
    const nextBaseUrl = !config.baseUrl.trim()
      || config.baseUrl.trim().replace(/\/+$/, '') === prevDefault
      ? nextDefault
      : config.baseUrl;
    const shouldClearKey = Boolean(config.apiKey.trim())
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
    const shouldClearKey = Boolean(config.apiKey.trim())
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
      return;
    }
    if (!saveByokConfig(config)) {
      setNotice({ tone: 'error', text: '未能完成保存或清除旧密钥，请检查浏览器存储权限。' });
      return;
    }
    const text = storageMode === 'session'
      ? '已保存（仅本次会话，关闭标签页后清除）'
      : config.enabled ? '已保存并启用自带模型（仅存本机）' : '已保存（当前未启用 BYOK）';
    setNotice({ tone: 'ok', text });
  };

  const handleClear = () => {
    const cleared = clearByokConfig();
    setConfig({ ...DEFAULT_BYOK_CONFIG });
    setTestResult(null);
    setNotice(cleared
      ? { tone: 'ok', text: '已清除本机与当前会话保存的 API Key 与模型配置' }
      : { tone: 'error', text: '未能清除全部配置，请检查浏览器存储权限。' });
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
    <section
      className={cn(
        'rounded-[28px] border p-5 backdrop-blur-xl',
        isDarkMode ? 'border-white/8 bg-[#1C1C1E]/82' : 'border-black/5 bg-white/88',
      )}
    >
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className={cn('text-[11px] uppercase tracking-[0.28em]', isDarkMode ? 'text-gray-500' : 'text-gray-400')}>
            BYOK LLM
          </p>
          <h2 className={cn('mt-2 text-base font-semibold', isDarkMode ? 'text-gray-100' : 'text-gray-900')}>
            自带模型（BYOK）
          </h2>
          <p className={cn('mt-1 text-sm leading-6', isDarkMode ? 'text-gray-400' : 'text-gray-600')}>
            支持 OpenAI Chat、OpenAI Responses 与 Anthropic 兼容协议；密钥仅保存在当前设备。
          </p>
        </div>
        <div
          className={cn(
            'flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl',
            isDarkMode ? 'bg-white/6 text-[#D6BCFA]' : 'bg-[#F4F0FF] text-[#6B46C1]',
          )}
        >
          <KeyRound className="h-5 w-5" />
        </div>
      </div>

      <div
        className={cn(
          'mt-4 flex items-center gap-2 rounded-2xl border px-3.5 py-2.5 text-xs leading-5',
          status?.platform_fallback_mode === 'disabled'
            ? isDarkMode
              ? 'border-amber-500/25 bg-amber-500/10 text-amber-200'
              : 'border-amber-200 bg-amber-50 text-amber-800'
            : isDarkMode
              ? 'border-white/8 bg-white/[0.03] text-gray-300'
              : 'border-black/5 bg-[#F8F7FC] text-gray-600',
        )}
      >
        <ShieldCheck className="h-4 w-4 shrink-0" />
        <span>{statusBadgeText}</span>
      </div>

      <div className="mt-4 space-y-4">
        <div className="flex items-center justify-between">
          <span className={cn('text-sm font-medium', isDarkMode ? 'text-gray-200' : 'text-gray-700')}>
            启用自带模型
          </span>
          <button
            type="button"
            role="switch"
            aria-checked={config.enabled}
            onClick={() => {
              setNotice(null);
              setConfig((prev) => ({ ...prev, enabled: !prev.enabled }));
            }}
            className={cn(
              'relative inline-flex h-6 w-11 items-center rounded-full transition-colors',
              config.enabled
                ? 'bg-[#6B46C1]'
                : isDarkMode
                  ? 'bg-gray-700'
                  : 'bg-gray-300',
            )}
          >
            <span
              className={cn(
                'inline-block h-4 w-4 transform rounded-full bg-white transition-transform',
                config.enabled ? 'translate-x-6' : 'translate-x-1',
              )}
            />
          </button>
        </div>

        <div className="space-y-2">
          <span className={cn('text-sm font-medium', isDarkMode ? 'text-gray-300' : 'text-gray-600')}>协议类型</span>
          <div className={cn('flex rounded-xl p-1', isDarkMode ? 'bg-gray-800' : 'bg-gray-100')}>
            {BYOK_PROTOCOL_OPTIONS.map((option) => (
              <button
                key={option.value}
                type="button"
                onClick={() => handleProtocolChange(option.value)}
                className={segmentClass(config.protocol === option.value)}
              >
                {option.shortLabel}
              </button>
            ))}
          </div>
          <p className={cn('text-[11px]', isDarkMode ? 'text-gray-500' : 'text-gray-400')}>
            当前：{BYOK_PROTOCOL_OPTIONS.find((item) => item.value === config.protocol)?.label}
          </p>
        </div>

        <div className="space-y-2">
          <span className={cn('text-xs font-medium', isDarkMode ? 'text-gray-400' : 'text-gray-500')}>快捷预设</span>
          <div className="flex flex-wrap gap-1.5">
            {BYOK_PRESETS.map((preset) => (
              <button
                key={preset.id}
                type="button"
                onClick={() => handlePreset(preset.id)}
                className={cn(
                  'rounded-full border px-3 py-1 text-xs transition-colors',
                  activePreset?.id === preset.id
                    ? isDarkMode
                      ? 'border-[#9F7AEA] bg-[#332840] text-[#D6BCFA]'
                      : 'border-[#6B46C1] bg-[#F4F0FF] text-[#6B46C1]'
                    : isDarkMode
                      ? 'border-white/10 bg-white/5 text-gray-300 hover:bg-white/10'
                      : 'border-black/10 bg-white text-gray-600 hover:bg-gray-50',
                )}
              >
                {preset.label}
              </button>
            ))}
          </div>
        </div>

        <div className="space-y-1.5">
          <label htmlFor="byok-base-url" className={cn('block text-sm font-medium', isDarkMode ? 'text-gray-300' : 'text-gray-600')}>
            Base URL（仅 HTTPS）
          </label>
          <input
            id="byok-base-url"
            type="url"
            value={config.baseUrl}
            onChange={(event) => {
              setTestResult(null);
              setConfig((prev) => ({ ...prev, baseUrl: event.target.value }));
            }}
            placeholder="https://api.openai.com/v1"
            className={inputClass}
          />
        </div>

        <div className="space-y-1.5">
          <label htmlFor="byok-model" className={cn('block text-sm font-medium', isDarkMode ? 'text-gray-300' : 'text-gray-600')}>
            模型名称
          </label>
          <input
            id="byok-model"
            type="text"
            value={config.model}
            onChange={(event) => {
              setTestResult(null);
              setConfig((prev) => ({ ...prev, model: event.target.value }));
            }}
            placeholder={modelPlaceholder}
            className={inputClass}
          />
        </div>

        <div className="space-y-1.5">
          <label htmlFor="byok-api-key" className={cn('block text-sm font-medium', isDarkMode ? 'text-gray-300' : 'text-gray-600')}>
            API Key
          </label>
          <div className="relative">
            <input
              id="byok-api-key"
              type={showKey ? 'text' : 'password'}
              autoComplete="off"
              value={config.apiKey}
              onChange={(event) => {
                setTestResult(null);
                setConfig((prev) => ({ ...prev, apiKey: event.target.value }));
              }}
              placeholder="仅保存在本机浏览器/设备，后端不落库不打日志"
              className={cn(inputClass, 'pr-10')}
            />
            <button
              type="button"
              aria-label={showKey ? '隐藏 API Key' : '显示 API Key'}
              onClick={() => setShowKey((prev) => !prev)}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600"
            >
              {showKey ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
            </button>
          </div>
        </div>

        <fieldset className="min-w-0 space-y-1.5">
          <legend className={cn('text-sm font-medium', isDarkMode ? 'text-gray-300' : 'text-gray-600')}>
            密钥保存方式
          </legend>
          <div className={cn('flex rounded-xl p-1', isDarkMode ? 'bg-gray-800' : 'bg-gray-100')}>
            {STORAGE_OPTIONS.map(({ value, label, hint }) => (
              <button
                key={value}
                type="button"
                value={value}
                title={hint}
                aria-pressed={storageMode === value}
                className={cn(segmentClass(storageMode === value), 'min-h-[36px]')}
                onClick={() => {
                  setNotice(null);
                  setConfig((prev) => ({ ...prev, storageMode: value }));
                }}
              >
                {label}
              </button>
            ))}
          </div>
          <p className={cn('grid text-[11px] leading-5', isDarkMode ? 'text-gray-400' : 'text-gray-500')}>
            {STORAGE_OPTIONS.map(({ value, hint }) => (
              <span key={value} className={cn('col-start-1 row-start-1', storageMode !== value && 'invisible')}>
                {hint}
              </span>
            ))}
          </p>
        </fieldset>

        {notice && (
          <p
            role="status"
            className={cn(
              'rounded-xl px-3 py-2 text-xs',
              notice.tone === 'ok'
                ? isDarkMode
                  ? 'bg-emerald-500/15 text-emerald-200'
                  : 'bg-emerald-50 text-emerald-700'
                : isDarkMode
                  ? 'bg-red-500/15 text-red-200'
                  : 'bg-red-50 text-red-700',
            )}
          >
            {notice.text}
          </p>
        )}

        {testResult && (
          <div
            role="status"
            className={cn(
              'flex items-start gap-2 rounded-xl px-3 py-2 text-xs leading-5',
              testResult.ok
                ? isDarkMode
                  ? 'bg-emerald-500/15 text-emerald-200'
                  : 'bg-emerald-50 text-emerald-700'
                : isDarkMode
                  ? 'bg-red-500/15 text-red-200'
                  : 'bg-red-50 text-red-700',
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

        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={handleSave}
            className="flex-1 rounded-full bg-[#6B46C1] px-4 py-2 text-xs font-medium text-white transition-colors hover:bg-[#5B3AA8]"
          >
            保存配置
          </button>
          <button
            type="button"
            disabled={testing}
            onClick={() => void handleTest()}
            className={cn(
              'inline-flex flex-1 items-center justify-center gap-1.5 rounded-full border px-4 py-2 text-xs font-medium transition-colors disabled:opacity-60',
              isDarkMode
                ? 'border-white/10 bg-white/5 text-gray-200 hover:bg-white/10'
                : 'border-black/10 bg-white text-gray-700 hover:bg-gray-50',
            )}
          >
            {testing && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            测试连通性
          </button>
          <button
            type="button"
            onClick={handleClear}
            className={cn(
              'inline-flex items-center justify-center gap-1 rounded-full border px-3 py-2 text-xs font-medium transition-colors',
              isDarkMode
                ? 'border-white/10 bg-white/5 text-gray-300 hover:bg-white/10'
                : 'border-black/10 bg-white text-gray-600 hover:bg-gray-50',
            )}
          >
            <RotateCcw className="h-3.5 w-3.5" />
            清除
          </button>
        </div>

        <p className={cn('text-[11px] leading-5', isDarkMode ? 'text-gray-500' : 'text-gray-400')}>
          说明：密钥经 HTTPS 请求头透传，后端不落库、不记日志。Embedding 向量仍由平台统一管理以保证检索空间一致。微信/QQ 临时阅读会话不会自动外发您的密钥或文件。
        </p>
      </div>
    </section>
  );
}
