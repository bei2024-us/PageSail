const STORAGE_KEY = 'readverse:pending-vector-sync:v1';
const MAX_ATTEMPTS = 6;
type Pending = Record<string, { attempts: number; nextRetryAt: number }>;
let fallback: Pending = {};
let hasMemory = false;

const read = (): Pending => {
  if (hasMemory) return { ...fallback };
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const pending: Pending = Object.create(null);
      for (const [id, value] of Object.entries(parsed)) {
        const { attempts, nextRetryAt } = typeof value === 'number'
          ? { attempts: value, nextRetryAt: 0 }
          : value ?? {};
        if (id && Number.isInteger(attempts) && attempts >= 0 && attempts <= MAX_ATTEMPTS &&
            Number.isFinite(nextRetryAt) && nextRetryAt >= 0) {
          pending[id] = { attempts, nextRetryAt };
        }
      }
      return pending;
    }
  } catch {
    // Storage may be unavailable or contain an older incompatible value.
  }
  return { ...fallback };
};

const write = (pending: Pending): void => {
  fallback = pending;
  hasMemory = true;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(pending));
  } catch {
    // Keep in memory for this session.
  }
};

export const queuePendingVectorSync = (docIds: string[]): void => {
  const pending = read();
  for (const id of docIds) {
    if (id && !(id in pending)) pending[id] = { attempts: 0, nextRetryAt: 0 };
  }
  write(pending);
};

export const pendingVectorSyncDocIds = (now = Date.now()): string[] =>
  Object.entries(read())
    .filter(([, state]) => state.attempts < MAX_ATTEMPTS && state.nextRetryAt <= now)
    .slice(0, 100)
    .map(([id]) => id);

export const clearPendingVectorSyncForDocs = (docIds: string[]): void => {
  const pending = read();
  for (const id of docIds) delete pending[id];
  write(pending);
};

const recordAttempt = (docIds: string[], completedDocIds: string[], transportErrorAt?: number): string[] => {
  const completed = new Set(completedDocIds);
  const pending = read();
  const failed: string[] = [];
  for (const id of new Set(docIds)) {
    if (!Object.prototype.hasOwnProperty.call(pending, id)) continue;
    if (completed.has(id)) {
      delete pending[id];
    } else {
      const attempts = Math.min(MAX_ATTEMPTS, pending[id].attempts + 1);
      const nextRetryAt = transportErrorAt === undefined ? 0
        : transportErrorAt + Math.min(10 * 60_000, 15_000 * 2 ** Math.max(0, attempts - 1));
      pending[id] = { attempts, nextRetryAt };
      if (attempts === MAX_ATTEMPTS) failed.push(id);
    }
  }
  write(pending);
  return failed;
};

export const recordVectorSyncAttempt = (docIds: string[], completedDocIds: string[]): string[] =>
  recordAttempt(docIds, completedDocIds);

export const recordVectorSyncTransportError = (docIds: string[], now = Date.now()): string[] =>
  recordAttempt(docIds, [], now);
