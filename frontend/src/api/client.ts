import { getOrCreateDeviceSecret, getOrCreateDeviceUUID } from '../utils/device';

const API_BASE_URL = import.meta.env?.VITE_API_BASE_URL?.trim() ?? '';
const API_REQUEST_TIMEOUT_MS = 12_000;

export type ApiFetchInit = RequestInit & {
  timeoutMs?: number;
};

export const buildApiUrl = (path: string): string => {
  if (!API_BASE_URL) {
    return path;
  }

  return new URL(path, API_BASE_URL).toString();
};

export const apiFetch = async <T>(path: string, init?: ApiFetchInit): Promise<T> => {
  const { timeoutMs = API_REQUEST_TIMEOUT_MS, ...fetchInit } = init ?? {};
  const deviceUUID = getOrCreateDeviceUUID();
  const deviceSecret = getOrCreateDeviceSecret();

  const headers = new Headers(fetchInit.headers);
  headers.set('X-Device-UUID', deviceUUID);
  headers.set('X-Device-Secret', deviceSecret);

  const isFormData = typeof FormData !== 'undefined' && fetchInit.body instanceof FormData;
  if (!headers.has('Content-Type') && fetchInit.body && !isFormData) {
    headers.set('Content-Type', 'application/json');
  }

  const timeoutController = new AbortController();
  const requestController = new AbortController();
  const externalSignal = fetchInit.signal;
  let timedOut = false;
  const abortRequest = () => {
    if (!requestController.signal.aborted) {
      requestController.abort();
    }
  };
  const abortByExternalSignal = () => abortRequest();
  const abortByTimeout = () => {
    timedOut = true;
    abortRequest();
  };
  if (externalSignal?.aborted) {
    abortByExternalSignal();
  } else {
    externalSignal?.addEventListener('abort', abortByExternalSignal, { once: true });
  }
  timeoutController.signal.addEventListener('abort', abortByTimeout, { once: true });
  const timeoutId = window.setTimeout(() => {
    timeoutController.abort();
  }, timeoutMs);

  const makeAbortError = () =>
    timedOut
      ? new Error('API request timed out')
      : new DOMException('Aborted', 'AbortError');

  const raceWithAbort = async <R>(promise: Promise<R>): Promise<R> => {
    if (requestController.signal.aborted) {
      throw makeAbortError();
    }
    return await new Promise<R>((resolve, reject) => {
      const onAbort = () => reject(makeAbortError());
      requestController.signal.addEventListener('abort', onAbort, { once: true });
      promise.then(
        (value) => {
          requestController.signal.removeEventListener('abort', onAbort);
          resolve(value);
        },
        (err) => {
          requestController.signal.removeEventListener('abort', onAbort);
          reject(err);
        },
      );
    });
  };

  try {
    const response = await fetch(buildApiUrl(path), {
      ...fetchInit,
      headers,
      signal: requestController.signal,
    });

    if (!response.ok) {
      let detail = '';
      let errorCode: string | undefined;
      try {
        const contentType = response.headers.get('content-type') || '';
        if (contentType.includes('application/json')) {
          const payload = (await raceWithAbort(response.json())) as {
            detail?: unknown;
            code?: unknown;
            message?: unknown;
            trace_id?: unknown;
          };
          if (typeof payload.code === 'string' && payload.code.trim()) {
            errorCode = payload.code.trim();
          }
          const rawDetail = payload.detail;
          if (typeof rawDetail === 'string') {
            detail = rawDetail;
          } else if (rawDetail && typeof rawDetail === 'object') {
            // 后端统一错误格式 { code, trace_id, message }：优先展示 message，附 trace 便于排查。
            const obj = rawDetail as { code?: unknown; message?: unknown; trace_id?: unknown };
            if (typeof obj.code === 'string' && obj.code.trim()) {
              errorCode = obj.code.trim();
            }
            const message = typeof obj.message === 'string' ? obj.message : JSON.stringify(rawDetail);
            detail = typeof obj.trace_id === 'string' ? `${message}（trace ${obj.trace_id}）` : message;
          } else if (typeof payload.message === 'string') {
            detail = typeof payload.trace_id === 'string'
              ? `${payload.message}（trace ${payload.trace_id}）`
              : payload.message;
          } else {
            detail = '';
          }
        } else {
          detail = await raceWithAbort(response.text());
        }
      } catch (bodyErr) {
        if (
          timedOut ||
          externalSignal?.aborted ||
          (bodyErr instanceof DOMException && bodyErr.name === 'AbortError')
        ) {
          throw bodyErr;
        }
        detail = '';
      }
      const suffix = detail ? ` - ${detail}` : '';
      const error = new Error(
        `API request failed: ${response.status} ${response.statusText}${suffix}`,
      ) as Error & { status?: number; code?: string };
      error.status = response.status;
      if (errorCode) {
        error.code = errorCode;
      }
      throw error;
    }

    if (response.status === 204) {
      return undefined as T;
    }

    return (await raceWithAbort(response.json())) as T;
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') {
      if (timedOut) {
        throw new Error('API request timed out');
      }
      throw error;
    }
    throw error;
  } finally {
    window.clearTimeout(timeoutId);
    externalSignal?.removeEventListener('abort', abortByExternalSignal);
    timeoutController.signal.removeEventListener('abort', abortByTimeout);
  }
};
