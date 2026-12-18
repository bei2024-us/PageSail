const STORAGE_KEY = 'readverse:pending-vector-sync:v1';
const MAX_ATTEMPTS = 6;
type Pending = Record<string, number>;
let fallback: Pending = {};
let hasMemory = false;

const read = (): Pending => {
  if (hasMemory) return { ...fallback };
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return Object.fromEntries(Object.entries(parsed).filter(([id, attempts]) =>
        Boolean(id) && typeof attempts === 'number' && attempts >= 0 && attempts <= MAX_ATTEMPTS));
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
    if (id && !(id in pending)) pending[id] = 0;
  }
  write(pending);
};

export const pendingVectorSyncDocIds = (): string[] =>
  Object.entries(read()).filter(([, attempts]) => attempts < MAX_ATTEMPTS).map(([id]) => id);

export const clearPendingVectorSyncForDocs = (docIds: string[]): void => {
  const pending = read();
  for (const id of docIds) delete pending[id];
  write(pending);
};

export const recordVectorSyncAttempt = (docIds: string[], completedDocIds: string[]): string[] => {
  const completed = new Set(completedDocIds);
  const pending = read();
  const failed: string[] = [];
  for (const id of docIds) {
    if (!(id in pending)) continue;
    if (completed.has(id)) {
      delete pending[id];
    } else {
      pending[id] = Math.min(MAX_ATTEMPTS, pending[id] + 1);
      if (pending[id] === MAX_ATTEMPTS) failed.push(id);
    }
  }
  write(pending);
  return failed;
};
