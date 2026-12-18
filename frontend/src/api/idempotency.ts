import { v4 as uuidv4, v5 as uuidv5 } from 'uuid';

const KEY_PREFIX = 'readverse:pending-idempotency:v1:';
const QUEUE_PREFIX = 'readverse:queue-idempotency:v1:';
const TASK_NAMESPACE = 'd2a7c23f-91c3-4f19-8528-650405f67357';
const memory = new Map<string, string>();

const fingerprintKey = (kind: string, fingerprint: string): string => {
  let hash = 2166136261;
  for (let i = 0; i < fingerprint.length; i += 1) {
    hash = Math.imul(hash ^ fingerprint.charCodeAt(i), 16777619);
  }
  return `${KEY_PREFIX}${kind}:${fingerprint.length}:${(hash >>> 0).toString(16)}`;
};

export const withPersistentIdempotency = async <T>(
  kind: string,
  fingerprint: string,
  request: (key: string) => Promise<T>,
  explicitKey?: string,
): Promise<T> => {
  const storageKey = fingerprintKey(kind, fingerprint);
  let key = explicitKey || memory.get(storageKey);
  if (!key) {
    try {
      key = localStorage.getItem(storageKey) || undefined;
    } catch {
      // Private mode can disable localStorage; the in-memory key still handles retries.
    }
  }
  key ||= uuidv4();
  memory.set(storageKey, key);
  try {
    localStorage.setItem(storageKey, key);
  } catch {
    // Keep the in-memory key for this session.
  }
  const result = await request(key);
  memory.delete(storageKey);
  try {
    localStorage.removeItem(storageKey);
  } catch {
    // The server has acknowledged this operation; no local cleanup is required.
  }
  return result;
};

export const idempotencyKeyForTask = (taskId: string, kind: string, fingerprint: string): string => {
  const queueKey = `${QUEUE_PREFIX}${taskId}`;
  let key = memory.get(queueKey);
  try {
    key ||= localStorage.getItem(queueKey) || undefined;
    key ||= localStorage.getItem(fingerprintKey(kind, fingerprint)) || undefined;
  } catch {
    // In-memory fallback below.
  }
  key ||= memory.get(fingerprintKey(kind, fingerprint));
  key ||= uuidv5(taskId, TASK_NAMESPACE);
  memory.set(queueKey, key);
  try { localStorage.setItem(queueKey, key); } catch { /* in-memory fallback */ }
  return key;
};

export const clearTaskIdempotencyKey = (taskId: string): void => {
  const queueKey = `${QUEUE_PREFIX}${taskId}`;
  memory.delete(queueKey);
  try { localStorage.removeItem(queueKey); } catch { /* already acknowledged */ }
};
