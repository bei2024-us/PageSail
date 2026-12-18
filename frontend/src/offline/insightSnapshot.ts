import { getOrCreateDeviceUUID } from '../utils/device';
import type { InsightTreeGenerateResponse } from '../types/insightTree';

const INSIGHT_SNAPSHOT_KEY = 'readverse.offline.insight-snapshot.v1';

export type InsightSnapshot = {
  deviceUuid: string;
  updatedAt: string;
  data: InsightTreeGenerateResponse;
};

const buildScopedKey = (): string => `${INSIGHT_SNAPSHOT_KEY}:${getOrCreateDeviceUUID()}`;

export const readInsightSnapshot = (): InsightSnapshot | null => {
  if (typeof window === 'undefined') {
    return null;
  }
  try {
    const raw = window.localStorage.getItem(buildScopedKey());
    if (!raw) {
      return null;
    }
    const parsed = JSON.parse(raw) as Partial<InsightSnapshot>;
    if (
      typeof parsed.deviceUuid !== 'string' ||
      typeof parsed.updatedAt !== 'string' ||
      !parsed.data ||
      typeof parsed.data !== 'object' ||
      !Array.isArray((parsed.data as InsightTreeGenerateResponse).nodes) ||
      !Array.isArray((parsed.data as InsightTreeGenerateResponse).edges)
    ) {
      return null;
    }
    return parsed as InsightSnapshot;
  } catch {
    return null;
  }
};

export const writeInsightSnapshot = (data: InsightTreeGenerateResponse): InsightSnapshot => {
  const snapshot: InsightSnapshot = {
    deviceUuid: getOrCreateDeviceUUID(),
    updatedAt: new Date().toISOString(),
    data,
  };
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(buildScopedKey(), JSON.stringify(snapshot));
    } catch {
      // A failed offline backup must not discard a successful server response.
    }
  }
  return snapshot;
};
