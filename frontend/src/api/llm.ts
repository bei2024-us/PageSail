import { apiFetch } from './client';
import {
  buildByokHeaders,
  type ByokConfig,
  type ByokLlmProtocol,
} from '../lib/byokPreferences';

export type LlmFallbackMode = 'disabled' | 'quota' | 'unlimited';

export type LlmStatusResponse = {
  platform_fallback_mode: LlmFallbackMode;
  free_daily_quota: number | null;
  free_quota_remaining: number | null;
  supported_protocols: ByokLlmProtocol[];
};

export type ByokTestConnectionResult = {
  ok: boolean;
  protocol: ByokLlmProtocol;
  model: string;
  latency_ms: number;
  error_code?: string;
  message?: string;
};

export const fetchLlmStatus = async (): Promise<LlmStatusResponse> =>
  apiFetch<LlmStatusResponse>('/api/v1/llm/status', { method: 'GET' });

export const testByokConnection = async (
  config: ByokConfig,
): Promise<ByokTestConnectionResult> => {
  const byokHeaders = buildByokHeaders(config, { forceInclude: true });
  if (!byokHeaders['X-LLM-Api-Key']) {
    throw new Error('请先填写有效的 HTTPS 地址、模型名称与 API Key');
  }
  return apiFetch<ByokTestConnectionResult>('/api/v1/llm/test-connection', {
    method: 'POST',
    headers: byokHeaders,
    timeoutMs: 30_000,
  });
};
