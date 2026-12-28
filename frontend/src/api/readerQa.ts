import { buildApiUrl } from './client';
import { buildByokHeaders, loadByokConfig } from '../lib/byokPreferences';
import type { ReaderQaRequest, ReaderQaResponse, ReaderQaSource } from '../types/readerQa';
import type { ReaderQaScope, ResolvedReaderQaTier } from '../lib/readerTieredQa';
import { getOrCreateDeviceSecret, getOrCreateDeviceUUID } from '../utils/device';

type ReaderQaStreamHandlers = {
  onMeta?: (meta: {
    sources: ReaderQaSource[];
    used_rag: boolean;
    degraded_note?: string | null;
    byok_used?: boolean;
    llm_protocol?: string | null;
    free_quota_remaining?: number | null;
    resolved_tier?: ResolvedReaderQaTier | null;
    resolved_scope?: ReaderQaScope | null;
    rcs_screened_count?: number;
  }) => void;
  onDelta?: (content: string) => void;
};

export const formatReaderQaErrorMessage = (status: number, body: unknown): string | null => {
  const detail =
    body && typeof body === 'object' && 'detail' in body
      ? (body as { detail?: unknown }).detail
      : null;
  const code =
    detail && typeof detail === 'object' && 'code' in detail && typeof (detail as { code?: unknown }).code === 'string'
      ? (detail as { code: string }).code
      : null;
  const message =
    detail && typeof detail === 'object' && 'message' in detail && typeof (detail as { message?: unknown }).message === 'string'
      ? (detail as { message: string }).message
      : null;

  if (status === 403 && code === 'byok_required') {
    return message || '请先在「设置 → 自带模型（BYOK）」中配置 API Key 后再使用问答';
  }
  if (status === 429 && code === 'free_quota_exceeded') {
    return message || '今日免费体验额度已用完，请在「设置 → 自带模型（BYOK）」中配置 API Key';
  }
  if (status === 429) {
    return message || '请求过于频繁，请稍后再试';
  }
  return null;
};

const parseSseBlock = (block: string): { event: string; data: unknown } | null => {
  const lines = block.split('\n');
  const eventLine = lines.find((line) => line.startsWith('event:'));
  const dataLines = lines.filter((line) => line.startsWith('data:'));
  if (!eventLine || dataLines.length === 0) {
    return null;
  }

  const event = eventLine.slice('event:'.length).trim();
  const dataText = dataLines.map((line) => line.slice('data:'.length).trimStart()).join('\n');
  return {
    event,
    data: JSON.parse(dataText),
  };
};

const READER_QA_CONNECT_TIMEOUT_MS = 45_000;
const READER_QA_IDLE_TIMEOUT_MS = 45_000;

export const isLikelyNetworkFetchError = (error: unknown): boolean => {
  if (!(error instanceof TypeError)) return false;
  const message = error.message.trim();
  if (!message) return true;
  return /failed to fetch|networkerror|load failed|network request failed|\bfetch\b/i.test(message);
};

const createReaderQaTimeoutError = (
  kind: 'connect_timeout' | 'idle_timeout' | 'total_timeout',
): Error => {
  const err = new Error(
    kind === 'connect_timeout'
      ? 'AI 问答连接超时，请稍后重试或切换到「快速解释」'
      : kind === 'idle_timeout'
        ? 'AI 问答响应超时，请稍后重试或切换到「快速解释」'
        : 'AI 问答总时限已到，请稍后重试或切换到「快速解释」',
  );
  err.name = 'ReaderQaTimeoutError';
  return err;
};

export const askReaderQaStream = async (
  payload: ReaderQaRequest,
  handlers: ReaderQaStreamHandlers = {},
  options?: {
    connectTimeoutMs?: number;
    idleTimeoutMs?: number;
    totalTimeoutMs?: number;
    signal?: AbortSignal;
  },
): Promise<ReaderQaResponse> => {
  const connectTimeoutMs = options?.connectTimeoutMs ?? READER_QA_CONNECT_TIMEOUT_MS;
  const idleTimeoutMs = options?.idleTimeoutMs ?? READER_QA_IDLE_TIMEOUT_MS;
  const totalTimeoutMs = options?.totalTimeoutMs ?? 180_000;
  const connectController = new AbortController();
  let abortReason: 'external_abort' | 'connect_timeout' | 'idle_timeout' | 'total_timeout' | null = null;
  const externalSignal = options?.signal;
  const handleExternalAbort = () => {
    abortReason = 'external_abort';
    connectController.abort();
  };
  if (externalSignal?.aborted) {
    handleExternalAbort();
    throw new DOMException('The operation was aborted.', 'AbortError');
  } else {
    externalSignal?.addEventListener('abort', handleExternalAbort, { once: true });
  }
  const connectTimeoutId = window.setTimeout(() => {
    if (connectController.signal.aborted) return;
    abortReason = 'connect_timeout';
    connectController.abort();
  }, connectTimeoutMs);
  const totalTimeoutId = window.setTimeout(() => {
    if (connectController.signal.aborted) return;
    abortReason = 'total_timeout';
    connectController.abort();
  }, totalTimeoutMs);
  const byokHeaders = buildByokHeaders(loadByokConfig());
  let response: Response;
  try {
    response = await fetch(buildApiUrl('/api/v1/reader/qa/stream'), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Device-UUID': getOrCreateDeviceUUID(),
        'X-Device-Secret': getOrCreateDeviceSecret(),
        ...byokHeaders,
      },
      body: JSON.stringify(payload),
      signal: connectController.signal,
    });
  } catch (error) {
    window.clearTimeout(totalTimeoutId);
    externalSignal?.removeEventListener('abort', handleExternalAbort);
    if (abortReason === 'external_abort') {
      throw error instanceof Error && error.name === 'AbortError'
        ? error
        : new DOMException('The operation was aborted.', 'AbortError');
    }
    if (abortReason !== null && (error instanceof DOMException || error instanceof Error) && error.name === 'AbortError') {
      throw createReaderQaTimeoutError(abortReason);
    }
    throw error;
  } finally {
    window.clearTimeout(connectTimeoutId);
  }

  if (response.status === 403 || response.status === 429) {
    const errorBodyTimeoutMs = Math.min(idleTimeoutMs, 15_000);
    let errorBodyTimer: number | undefined;
    let onErrorBodyAbort: (() => void) | undefined;
    try {
      const errorBody = await Promise.race([
        response.json(),
        new Promise<never>((_, reject) => {
          onErrorBodyAbort = () => {
            if (abortReason === 'external_abort') {
              reject(new DOMException('The operation was aborted.', 'AbortError'));
            } else if (abortReason === 'total_timeout') {
              reject(createReaderQaTimeoutError('total_timeout'));
            } else {
              reject(createReaderQaTimeoutError('idle_timeout'));
            }
          };
          connectController.signal.addEventListener('abort', onErrorBodyAbort, { once: true });
          errorBodyTimer = window.setTimeout(() => {
            if (abortReason === null) abortReason = 'idle_timeout';
            connectController.abort();
          }, errorBodyTimeoutMs);
        }),
      ]).catch((error) => {
        if (abortReason === 'external_abort') {
          throw error instanceof Error && error.name === 'AbortError'
            ? error
            : new DOMException('The operation was aborted.', 'AbortError');
        }
        throw error;
      });
      const formatted = formatReaderQaErrorMessage(response.status, errorBody);
      if (formatted) {
        throw new Error(formatted);
      }
    } finally {
      if (errorBodyTimer !== undefined) window.clearTimeout(errorBodyTimer);
      if (onErrorBodyAbort) {
        connectController.signal.removeEventListener('abort', onErrorBodyAbort);
      }
      window.clearTimeout(totalTimeoutId);
      externalSignal?.removeEventListener('abort', handleExternalAbort);
    }
  }
  if (!response.ok || !response.body) {
    window.clearTimeout(totalTimeoutId);
    externalSignal?.removeEventListener('abort', handleExternalAbort);
    throw new Error(`API request failed: ${response.status} ${response.statusText}`);
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let answer = '';
  let sources: ReaderQaSource[] = [];
  let usedRag = false;
  let degradedNote: string | null = null;
  let byokUsed: boolean | undefined;
  let llmProtocol: string | null | undefined;
  let freeQuotaRemaining: number | null | undefined;
  let resolvedTier: ResolvedReaderQaTier | null | undefined;
  let resolvedScope: ReaderQaScope | null | undefined;
  let rcsScreenedCount: number | undefined;
  let receivedDone = false;

  const handleEvent = (block: string) => {
    if (receivedDone) {
      return;
    }
    const parsed = parseSseBlock(block.trim());
    if (!parsed) {
      return;
    }

    if (parsed.event === 'meta') {
      const meta = parsed.data as ReaderQaResponse;
      sources = meta.sources ?? [];
      usedRag = Boolean(meta.used_rag);
      degradedNote = meta.degraded_note ?? null;
      byokUsed = meta.byok_used;
      llmProtocol = meta.llm_protocol ?? null;
      freeQuotaRemaining = meta.free_quota_remaining ?? null;
      resolvedTier = meta.resolved_tier ?? null;
      resolvedScope = meta.resolved_scope ?? null;
      rcsScreenedCount = meta.rcs_screened_count ?? 0;
      handlers.onMeta?.({
        sources,
        used_rag: usedRag,
        degraded_note: degradedNote,
        byok_used: byokUsed,
        llm_protocol: llmProtocol,
        free_quota_remaining: freeQuotaRemaining,
        resolved_tier: resolvedTier,
        resolved_scope: resolvedScope,
        rcs_screened_count: rcsScreenedCount,
      });
      return;
    }

    if (parsed.event === 'delta') {
      const delta = parsed.data as { content?: string };
      const content = delta.content ?? '';
      answer += content;
      handlers.onDelta?.(content);
      return;
    }

    if (parsed.event === 'done') {
      receivedDone = true;
      const done = parsed.data as { answer?: string };
      if (done.answer != null) {
        answer = done.answer;
      }
      return;
    }

    if (parsed.event === 'error') {
      const errorPayload = parsed.data as { message?: string; detail?: string };
      throw new Error(errorPayload.message || errorPayload.detail || '问答请求失败，请稍后重试');
    }
  };

  try {
    while (!receivedDone) {
      const idleTimer = window.setTimeout(() => {
        if (connectController.signal.aborted) return;
        abortReason = 'idle_timeout';
        connectController.abort();
      }, idleTimeoutMs);
      try {
        const { done, value } = await reader.read();
        buffer += decoder.decode(value ?? new Uint8Array(), { stream: !done });
        const blocks = buffer.split(/\r?\n\r?\n/);
        buffer = blocks.pop() ?? '';
        for (const block of blocks) {
          handleEvent(block);
          if (receivedDone) break;
        }
        if (done) break;
      } catch (error) {
        if (abortReason === 'external_abort') {
          throw error instanceof Error && error.name === 'AbortError'
            ? error
            : new DOMException('The operation was aborted.', 'AbortError');
        }
        if (abortReason !== null && (error instanceof DOMException || error instanceof Error) && error.name === 'AbortError') {
          throw createReaderQaTimeoutError(abortReason);
        }
        throw error;
      } finally {
        window.clearTimeout(idleTimer);
      }
    }
  } finally {
    void reader.cancel().catch(() => {});
    reader.releaseLock();
    window.clearTimeout(totalTimeoutId);
    externalSignal?.removeEventListener('abort', handleExternalAbort);
  }

  if (buffer.trim()) {
    handleEvent(buffer);
  }
  if (!receivedDone) {
    throw new Error('问答连接提前中断，回答未完成，请重试');
  }

  return {
    answer,
    sources,
    used_rag: usedRag,
    degraded_note: degradedNote,
    byok_used: byokUsed,
    llm_protocol: llmProtocol,
    free_quota_remaining: freeQuotaRemaining,
    resolved_tier: resolvedTier,
    resolved_scope: resolvedScope,
    rcs_screened_count: rcsScreenedCount,
  };
};

export const askReaderQaLocalFirst = async (
  payload: ReaderQaRequest,
  handlers: ReaderQaStreamHandlers = {},
  options?: Parameters<typeof askReaderQaStream>[2],
): Promise<ReaderQaResponse> => {
  const isOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
  if (isOffline) {
    throw new Error('当前已离线，AI 问答需要联网；已缓存的资料仍可阅读和本地检索');
  }
  try {
    return await askReaderQaStream(payload, handlers, options);
  } catch (error) {
    // Android WebView may report navigator.onLine=true even after its radios
    // are disabled. Only classify genuine network fetch errors as offline;
    // preserve timeouts and unrelated JS runtime TypeErrors as-is.
    if (
      error instanceof Error &&
      (error.name === 'ReaderQaTimeoutError' || error.name === 'AbortError')
    ) {
      throw error;
    }
    if (isLikelyNetworkFetchError(error)) {
      throw new Error('AI 问答需要联网；当前无法连接服务，请检查网络或后端。已缓存资料仍可阅读和本地检索');
    }
    throw error;
  }
};
