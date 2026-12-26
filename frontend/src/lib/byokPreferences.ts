import { getOrCreateDeviceUUID } from '../utils/device';
import type { OpenMode } from './readerRagLocalFirst';

export type ByokLlmProtocol = 'openai_chat' | 'openai_responses' | 'anthropic_messages';

export type ByokStorageMode = 'local' | 'session';

type ByokStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
type ByokStoragePair = {
  localStorage?: ByokStorage | null;
  sessionStorage?: ByokStorage | null;
};

export type ByokConfig = {
  storageMode?: ByokStorageMode;
  enabled: boolean;
  protocol: ByokLlmProtocol;
  baseUrl: string;
  apiKey: string;
  model: string;
};

export type ByokPreset = {
  id: string;
  label: string;
  protocol: ByokLlmProtocol;
  baseUrl: string;
  modelPlaceholder: string;
};

export const BYOK_PROTOCOL_OPTIONS: Array<{
  value: ByokLlmProtocol;
  label: string;
  shortLabel: string;
  defaultBaseUrl: string;
}> = [
  {
    value: 'openai_chat',
    label: 'OpenAI 兼容（Chat）',
    shortLabel: 'Chat',
    defaultBaseUrl: 'https://api.openai.com/v1',
  },
  {
    value: 'openai_responses',
    label: 'OpenAI Responses',
    shortLabel: 'Responses',
    defaultBaseUrl: 'https://api.openai.com/v1',
  },
  {
    value: 'anthropic_messages',
    label: 'Anthropic 兼容（Messages）',
    shortLabel: 'Anthropic',
    defaultBaseUrl: 'https://api.anthropic.com',
  },
];

export const BYOK_PRESETS: ByokPreset[] = [
  {
    id: 'openai-chat',
    label: 'OpenAI Chat',
    protocol: 'openai_chat',
    baseUrl: 'https://api.openai.com/v1',
    modelPlaceholder: 'gpt-4o-mini',
  },
  {
    id: 'openai-responses',
    label: 'OpenAI Responses',
    protocol: 'openai_responses',
    baseUrl: 'https://api.openai.com/v1',
    modelPlaceholder: 'gpt-4.1-mini',
  },
  {
    id: 'anthropic',
    label: 'Anthropic Claude',
    protocol: 'anthropic_messages',
    baseUrl: 'https://api.anthropic.com',
    modelPlaceholder: 'claude-3-5-sonnet-latest',
  },
  {
    id: 'deepseek',
    label: 'DeepSeek',
    protocol: 'openai_chat',
    baseUrl: 'https://api.deepseek.com/v1',
    modelPlaceholder: 'deepseek-chat',
  },
  {
    id: 'dashscope',
    label: '通义千问（兼容）',
    protocol: 'openai_chat',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    modelPlaceholder: 'qwen-plus',
  },
];

const STORAGE_PREFIX = 'pagesail.byok.v1:';
const SUPPORTED_PROTOCOLS = new Set<ByokLlmProtocol>([
  'openai_chat',
  'openai_responses',
  'anthropic_messages',
]);

export const DEFAULT_BYOK_CONFIG: ByokConfig = {
  storageMode: 'local',
  enabled: false,
  protocol: 'openai_chat',
  baseUrl: 'https://api.openai.com/v1',
  apiKey: '',
  model: '',
};

export const getByokStorageKey = (deviceUuid?: string): string =>
  `${STORAGE_PREFIX}${deviceUuid || getOrCreateDeviceUUID()}`;

const hasControlChars = (value: string): boolean => {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 32 || code === 127) return true;
  }
  return false;
};

export const isHttpsPublicUrlFormat = (rawUrl: string): boolean => {
  const trimmed = rawUrl.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') return false;
    if (!parsed.hostname) return false;
    if (parsed.username || parsed.password) return false;
    return true;
  } catch {
    return false;
  }
};

export const normalizeByokProtocol = (value: unknown): ByokLlmProtocol => {
  if (typeof value === 'string' && SUPPORTED_PROTOCOLS.has(value as ByokLlmProtocol)) {
    return value as ByokLlmProtocol;
  }
  return 'openai_chat';
};

export const validateByokConfig = (
  config: ByokConfig,
  options: { requireComplete?: boolean } = {},
): string | null => {
  const requireComplete = options.requireComplete ?? config.enabled;
  if (!SUPPORTED_PROTOCOLS.has(config.protocol)) {
    return '不支持的协议类型';
  }
  if (!requireComplete && !config.apiKey.trim() && !config.model.trim()) {
    return null;
  }
  const apiKey = config.apiKey.trim();
  if (apiKey.length < 8 || apiKey.length > 512 || hasControlChars(apiKey)) {
    return '请填写有效的 API Key（8–512 个字符，不含控制字符）';
  }
  const model = config.model.trim();
  if (model.length < 1 || model.length > 128 || hasControlChars(model)) {
    return '请填写有效的模型名称（1–128 个字符）';
  }
  const baseUrl = config.baseUrl.trim();
  if (baseUrl && !isHttpsPublicUrlFormat(baseUrl)) {
    return 'Base URL 必须为不含内嵌凭据的 HTTPS 地址';
  }
  return null;
};

export const resolveByokStorageMode = (config?: Partial<ByokConfig> | null): ByokStorageMode =>
  config?.storageMode === 'session' ? 'session' : 'local';

const browserStorage = (): ByokStoragePair => typeof window === 'undefined' ? globalThis : window;

const readConfig = (
  storage: Pick<Storage, 'getItem'> | ByokStoragePair,
  key: string,
  mode?: ByokStorageMode,
): ByokConfig | null => {
  try {
    const source = 'getItem' in storage ? storage : mode === 'session' ? storage.sessionStorage : storage.localStorage;
    const raw = source?.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<ByokConfig> | null;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const protocol = normalizeByokProtocol(parsed.protocol);
    const defaultBaseUrl =
      BYOK_PROTOCOL_OPTIONS.find((item) => item.value === protocol)?.defaultBaseUrl ??
      DEFAULT_BYOK_CONFIG.baseUrl;
    return {
      storageMode: mode ?? resolveByokStorageMode(parsed),
      enabled: Boolean(parsed.enabled),
      protocol,
      baseUrl: typeof parsed.baseUrl === 'string' && parsed.baseUrl.trim() ? parsed.baseUrl.trim() : defaultBaseUrl,
      apiKey: typeof parsed.apiKey === 'string' ? parsed.apiKey.trim() : '',
      model: typeof parsed.model === 'string' ? parsed.model.trim() : '',
    };
  } catch {
    return null;
  }
};

export const loadByokConfig = (
  storage: Pick<Storage, 'getItem'> | ByokStoragePair | null = browserStorage(),
  deviceUuid?: string,
): ByokConfig => {
  try {
    if (!storage) return { ...DEFAULT_BYOK_CONFIG };
    const key = getByokStorageKey(deviceUuid);
    const config = 'getItem' in storage
      ? readConfig(storage, key)
      : readConfig(storage, key, 'session') ?? readConfig(storage, key, 'local');
    return config ?? { ...DEFAULT_BYOK_CONFIG };
  } catch {
    return { ...DEFAULT_BYOK_CONFIG };
  }
};

const removeConfig = (pair: ByokStoragePair, key: string, slot: keyof ByokStoragePair): boolean => {
  try {
    pair[slot]?.removeItem(key);
    return true;
  } catch {
    return false;
  }
};

export const saveByokConfig = (
  config: ByokConfig,
  storage: Pick<Storage, 'setItem'> | ByokStoragePair | null = browserStorage(),
  deviceUuid?: string,
): boolean => {
  if (!storage) return false;
  try {
    const key = getByokStorageKey(deviceUuid);
    const storageMode = resolveByokStorageMode(config);
    const sanitized: ByokConfig = {
      storageMode,
      enabled: Boolean(config.enabled),
      protocol: normalizeByokProtocol(config.protocol),
      baseUrl: config.baseUrl.trim().replace(/\/+$/, ''),
      apiKey: config.apiKey.trim(),
      model: config.model.trim(),
    };
    const value = JSON.stringify(sanitized);
    if ('setItem' in storage) {
      storage.setItem(key, value);
      return true;
    }
    if (storageMode === 'session') {
      // Honor the request to stop persisting the key even if session storage is blocked.
      const removed = removeConfig(storage, key, 'localStorage');
      const session = storage.sessionStorage;
      if (!session) return false;
      session.setItem(key, value);
      return removed;
    }
    const local = storage.localStorage;
    if (!local) return false;
    const previousLocalValue = local.getItem(key);
    local.setItem(key, value);
    if (removeConfig(storage, key, 'sessionStorage')) {
      return true;
    }
    try {
      if (previousLocalValue === null) {
        local.removeItem(key);
      } else {
        local.setItem(key, previousLocalValue);
      }
    } catch {
      // The caller still receives false; do not replace the original storage failure.
    }
    return false;
  } catch {
    return false;
  }
};

export const clearByokConfig = (
  storage: Pick<Storage, 'removeItem'> | ByokStoragePair | null = browserStorage(),
  deviceUuid?: string,
): boolean => {
  if (!storage) return false;
  try {
    const key = getByokStorageKey(deviceUuid);
    if ('removeItem' in storage) {
      storage.removeItem(key);
      return true;
    }
    const localCleared = removeConfig(storage, key, 'localStorage');
    const sessionCleared = removeConfig(storage, key, 'sessionStorage');
    return localCleared && sessionCleared;
  } catch {
    return false;
  }
};

export const buildByokHeaders = (
  config: ByokConfig,
  options: { forceInclude?: boolean } = {},
): Record<string, string> => {
  const shouldInclude = options.forceInclude ? true : config.enabled;
  if (!shouldInclude) return {};
  if (validateByokConfig(config, { requireComplete: true }) !== null) {
    return {};
  }
  const headers: Record<string, string> = {
    'X-LLM-Protocol': config.protocol,
    'X-LLM-Api-Key': config.apiKey.trim(),
    'X-LLM-Model': config.model.trim(),
  };
  const trimmedBaseUrl = config.baseUrl.trim().replace(/\/+$/, '');
  if (trimmedBaseUrl) {
    headers['X-LLM-Base-Url'] = trimmedBaseUrl;
  }
  return headers;
};

export const buildByokHeadersForSession = (
  config: ByokConfig,
  openMode: OpenMode,
): Record<string, string> => {
  // Contract 3 hard guard: temporary reading sessions never auto-send BYOK credentials.
  if (openMode !== 'library') {
    return {};
  }
  return buildByokHeaders(config);
};

export const buildByokHeadersForExplicitEphemeralRequest = (
  config: ByokConfig,
  options: { userConfirmedDisclosure: boolean },
): Record<string, string> => {
  // Explicit user-confirmed disclosure gate for one-shot ephemeral selection actions.
  if (!options.userConfirmedDisclosure) {
    return {};
  }
  return buildByokHeaders(config);
};
