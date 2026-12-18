import { getOrCreateDeviceUUID } from '../utils/device';

const MIND_SYNC_AUTO_CHECK_KEY = 'readverse.mind-sync.auto-check.v1';
const activeChecks = new Set<string>();

export const MIND_SYNC_AUTO_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;

const getStorage = (): Storage | null => {
  if (typeof window === 'undefined') {
    return null;
  }
  return window.localStorage;
};

const buildStorageKey = (): string | null => {
  try {
    return `${MIND_SYNC_AUTO_CHECK_KEY}:${getOrCreateDeviceUUID()}`;
  } catch {
    return null;
  }
};

const readLastCheckedAtMs = (): number | null => {
  const storage = getStorage();
  const key = buildStorageKey();
  if (!storage || !key) {
    return null;
  }
  try {
    const raw = storage.getItem(key);
    if (!raw) {
      return null;
    }
    const parsed = JSON.parse(raw) as { checkedAt?: unknown };
    if (typeof parsed.checkedAt !== 'string') {
      return null;
    }
    const timestamp = Date.parse(parsed.checkedAt);
    return Number.isFinite(timestamp) ? timestamp : null;
  } catch {
    return null;
  }
};

export const shouldRunMindSyncAutoCheck = (
  nowMs = Date.now(),
  intervalMs = MIND_SYNC_AUTO_CHECK_INTERVAL_MS,
): boolean => {
  const lastCheckedAtMs = readLastCheckedAtMs();
  if (lastCheckedAtMs === null) {
    return true;
  }
  return nowMs - lastCheckedAtMs >= intervalMs;
};

export const markMindSyncAutoCheck = (nowMs = Date.now()): void => {
  const storage = getStorage();
  const key = buildStorageKey();
  if (!storage || !key) {
    return;
  }
  try {
    storage.setItem(key, JSON.stringify({ checkedAt: new Date(nowMs).toISOString() }));
  } catch {
    // Best effort only: auto-check throttling must never block page rendering.
  }
};

export const reserveMindSyncAutoCheck = (
  nowMs = Date.now(),
  intervalMs = MIND_SYNC_AUTO_CHECK_INTERVAL_MS,
): boolean => {
  const key = buildStorageKey();
  if (!key || activeChecks.has(key) || !shouldRunMindSyncAutoCheck(nowMs, intervalMs)) {
    return false;
  }
  activeChecks.add(key);
  return true;
};

export const finishMindSyncAutoCheck = (succeeded: boolean, nowMs = Date.now()): void => {
  const key = buildStorageKey();
  if (!key) return;
  activeChecks.delete(key);
  if (succeeded) markMindSyncAutoCheck(nowMs);
};
