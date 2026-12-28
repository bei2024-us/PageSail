import { getOrCreateDeviceUUID } from '../utils/device';
import { matchesTermPhrase } from './connections';
import { normalizeLocalRagText } from './localRagTokenizer';

const TERMINOLOGY_STORE_KEY = 'readverse.offline.terminology.v1';
const MAX_TERM_CHARS = 120;
const MAX_DOMAIN_CHARS = 64;
const MAX_DOC_ID_CHARS = 128;
const MAX_ANCHOR_CHARS = 240;

export type ConfirmedTermStatus = 'confirmed' | 'revoked';

export type ConfirmedTermEntry = {
  id: string;
  left: string;
  right: string;
  domain?: string;
  sourceDocId?: string | null;
  sourceAnchor?: string | null;
  status: ConfirmedTermStatus;
  allowRagIndex?: boolean;
  localRevision?: number;
  remoteId?: string | null;
  remoteUpdatedAt?: string | null;
  hasConflict?: boolean;
  updatedAt: string;
};

export type TerminologyTombstone = {
  localId: string;
  remoteId?: string | null;
  left: string;
  right: string;
  domain?: string;
  deletedAt: string;
};

export type ConfirmedTermMatch = {
  entry: ConfirmedTermEntry;
  matchedTerm: string;
  expandedTerm: string;
  direction: 'left_to_right' | 'right_to_left';
};

type TerminologyStoreState = {
  deviceUuid: string;
  version: number;
  entries: ConfirmedTermEntry[];
  tombstones?: TerminologyTombstone[];
};

const clampChars = (value: unknown, maxChars: number): string =>
  typeof value === 'string' ? Array.from(value.trim()).slice(0, maxChars).join('') : '';

const resolveDeviceUuid = (deviceUuid?: string): string => {
  const trimmed = typeof deviceUuid === 'string' ? deviceUuid.trim() : '';
  return trimmed || getOrCreateDeviceUUID();
};

const buildScopedKey = (deviceUuid: string): string => `${TERMINOLOGY_STORE_KEY}:${deviceUuid}`;

const normalizeDomain = (value: unknown): string | undefined => {
  const clamped = clampChars(value, MAX_DOMAIN_CHARS);
  return clamped || undefined;
};

const normalizeOptionalField = (value: unknown, maxChars: number): string | null => {
  if (value === null || value === undefined) {
    return null;
  }
  const clamped = clampChars(value, maxChars);
  return clamped || null;
};

const isValidTermPair = (left: string, right: string): boolean => {
  const normLeft = normalizeLocalRagText(left);
  const normRight = normalizeLocalRagText(right);
  return normLeft.length >= 2 && normRight.length >= 2 && normLeft !== normRight;
};

const pairDedupKey = (left: string, right: string, domain?: string): string => {
  const [a, b] = [normalizeLocalRagText(left), normalizeLocalRagText(right)].sort();
  const normalizedDomain = (domain || '').trim().toLowerCase();
  return `${normalizedDomain}\0${a}\0${b}`;
};

const normalizeEntry = (value: unknown): ConfirmedTermEntry | null => {
  if (!value || typeof value !== 'object') {
    return null;
  }
  const candidate = value as Partial<ConfirmedTermEntry>;
  if (typeof candidate.id !== 'string' || !candidate.id.trim()) {
    return null;
  }
  const left = clampChars(candidate.left, MAX_TERM_CHARS);
  const right = clampChars(candidate.right, MAX_TERM_CHARS);
  if (!isValidTermPair(left, right)) {
    return null;
  }
  if (candidate.status !== 'confirmed' && candidate.status !== 'revoked') {
    return null;
  }
  const status: ConfirmedTermStatus = candidate.status;
  const domain = normalizeDomain(candidate.domain);
  const entry: ConfirmedTermEntry = {
    id: candidate.id.trim(),
    left,
    right,
    ...(domain ? { domain } : {}),
    ...(candidate.sourceDocId !== undefined
      ? { sourceDocId: normalizeOptionalField(candidate.sourceDocId, MAX_DOC_ID_CHARS) }
      : {}),
    ...(candidate.sourceAnchor !== undefined
      ? { sourceAnchor: normalizeOptionalField(candidate.sourceAnchor, MAX_ANCHOR_CHARS) }
      : {}),
    status,
    ...(candidate.allowRagIndex !== undefined
      ? { allowRagIndex: Boolean(candidate.allowRagIndex) && status === 'confirmed' }
      : {}),
    ...(candidate.remoteId !== undefined
      ? { remoteId: normalizeOptionalField(candidate.remoteId, MAX_DOC_ID_CHARS) }
      : {}),
    ...(candidate.remoteUpdatedAt !== undefined
      ? { remoteUpdatedAt: normalizeOptionalField(candidate.remoteUpdatedAt, MAX_DOC_ID_CHARS) }
      : {}),
    ...(candidate.hasConflict !== undefined ? { hasConflict: Boolean(candidate.hasConflict) } : {}),
    updatedAt:
      typeof candidate.updatedAt === 'string' && candidate.updatedAt.trim()
        ? candidate.updatedAt
        : new Date(0).toISOString(),
  };
  return entry;
};

const normalizeTombstone = (value: unknown): TerminologyTombstone | null => {
  if (!value || typeof value !== 'object') {
    return null;
  }
  const candidate = value as Partial<TerminologyTombstone>;
  if (typeof candidate.localId !== 'string' || !candidate.localId.trim()) {
    return null;
  }
  const left = clampChars(candidate.left, MAX_TERM_CHARS);
  const right = clampChars(candidate.right, MAX_TERM_CHARS);
  if (!left || !right) {
    return null;
  }
  const domain = normalizeDomain(candidate.domain);
  return {
    localId: candidate.localId.trim(),
    ...(candidate.remoteId !== undefined
      ? { remoteId: normalizeOptionalField(candidate.remoteId, MAX_DOC_ID_CHARS) }
      : {}),
    left,
    right,
    ...(domain ? { domain } : {}),
    deletedAt:
      typeof candidate.deletedAt === 'string' && candidate.deletedAt.trim()
        ? candidate.deletedAt
        : new Date(0).toISOString(),
  };
};

let terminologyParseCache: { key: string; raw: string; state: TerminologyStoreState } | null = null;

const readState = (deviceUuid?: string): TerminologyStoreState => {
  const resolvedDeviceUuid = resolveDeviceUuid(deviceUuid);
  const key = buildScopedKey(resolvedDeviceUuid);
  if (typeof window === 'undefined' || !window.localStorage) {
    return { deviceUuid: resolvedDeviceUuid, version: 0, entries: [] };
  }
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) {
      if (terminologyParseCache?.key === key) {
        terminologyParseCache = null;
      }
      return { deviceUuid: resolvedDeviceUuid, version: 0, entries: [] };
    }
    if (terminologyParseCache && terminologyParseCache.key === key && terminologyParseCache.raw === raw) {
      return terminologyParseCache.state;
    }
    const parsed = JSON.parse(raw) as Partial<TerminologyStoreState>;
    const entries = Array.isArray(parsed.entries)
      ? parsed.entries
          .map(normalizeEntry)
          .filter((item): item is ConfirmedTermEntry => Boolean(item))
      : [];
    const parsedVersion = Number(parsed.version);
    const tombstones = Array.isArray(parsed.tombstones)
      ? parsed.tombstones
          .map(normalizeTombstone)
          .filter((item): item is TerminologyTombstone => Boolean(item))
      : [];
    const state: TerminologyStoreState = {
      deviceUuid: typeof parsed.deviceUuid === 'string' && parsed.deviceUuid.trim()
        ? parsed.deviceUuid
        : resolvedDeviceUuid,
      version: Number.isFinite(parsedVersion) && parsedVersion >= 0 ? Math.floor(parsedVersion) : 0,
      entries,
      tombstones,
    };
    terminologyParseCache = { key, raw, state };
    return state;
  } catch {
    if (terminologyParseCache?.key === key) {
      terminologyParseCache = null;
    }
    return { deviceUuid: resolvedDeviceUuid, version: 0, entries: [] };
  }
};

const writeState = (state: TerminologyStoreState, deviceUuid?: string): boolean => {
  const resolvedDeviceUuid = resolveDeviceUuid(deviceUuid ?? state.deviceUuid);
  const key = buildScopedKey(resolvedDeviceUuid);
  if (typeof window === 'undefined' || !window.localStorage) {
    return false;
  }
  try {
    const nextState: TerminologyStoreState = {
      deviceUuid: resolvedDeviceUuid,
      version: state.version,
      entries: state.entries,
      tombstones: state.tombstones ?? [],
    };
    const raw = JSON.stringify(nextState);
    window.localStorage.setItem(key, raw);
    terminologyParseCache = { key, raw, state: nextState };
    return true;
  } catch {
    return false;
  }
};

const generateTermId = (): string => {
  const cryptoRef = (globalThis as { crypto?: Crypto }).crypto;
  if (cryptoRef?.randomUUID) {
    return cryptoRef.randomUUID();
  }
  return `term-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
};

const matchesDomainFilter = (
  entryDomain: string | undefined,
  filterDomain: string | undefined,
  includeUnscoped: boolean,
): boolean => {
  if (!filterDomain) {
    return true;
  }
  const target = filterDomain.trim().toLowerCase();
  if (!target) {
    return true;
  }
  if (!entryDomain) {
    return includeUnscoped;
  }
  return entryDomain.trim().toLowerCase() === target;
};

export const getTerminologyVersion = (deviceUuid?: string): number =>
  readState(deviceUuid).version;

export const listConfirmedTerms = (options?: {
  status?: ConfirmedTermStatus | 'all';
  domain?: string;
  includeUnscoped?: boolean;
  deviceUuid?: string;
}): ConfirmedTermEntry[] => {
  const statusFilter = options?.status ?? 'confirmed';
  const includeUnscoped = options?.includeUnscoped ?? false;
  const entries = readState(options?.deviceUuid).entries;
  return entries
    .filter((entry) => {
      if (statusFilter !== 'all' && entry.status !== statusFilter) {
        return false;
      }
      return matchesDomainFilter(entry.domain, options?.domain, includeUnscoped);
    })
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
};

export const upsertConfirmedTerm = (
  input: {
    id?: string;
    left: string;
    right: string;
    domain?: string;
    sourceDocId?: string | null;
    sourceAnchor?: string | null;
    allowRagIndex?: boolean;
    remoteId?: string | null;
    remoteUpdatedAt?: string | null;
  },
  deviceUuid?: string,
): ConfirmedTermEntry | null => {
  const left = clampChars(input.left, MAX_TERM_CHARS);
  const right = clampChars(input.right, MAX_TERM_CHARS);
  if (!isValidTermPair(left, right)) {
    return null;
  }
  const domain = normalizeDomain(input.domain);
  const state = readState(deviceUuid);
  const dedupKey = pairDedupKey(left, right, domain);
  const requestedId = input.id?.trim();
  const existingIndex = state.entries.findIndex(
    (entry) =>
      (requestedId && entry.id === requestedId) ||
      pairDedupKey(entry.left, entry.right, entry.domain) === dedupKey,
  );
  const now = new Date().toISOString();

  let saved: ConfirmedTermEntry;
  let nextEntries: ConfirmedTermEntry[];

  if (existingIndex >= 0) {
    const existing = state.entries[existingIndex];
    saved = {
      id: existing.id,
      left,
      right,
      ...(domain ? { domain } : {}),
      sourceDocId:
        input.sourceDocId !== undefined
          ? normalizeOptionalField(input.sourceDocId, MAX_DOC_ID_CHARS)
          : (existing.sourceDocId ?? null),
      sourceAnchor:
        input.sourceAnchor !== undefined
          ? normalizeOptionalField(input.sourceAnchor, MAX_ANCHOR_CHARS)
          : (existing.sourceAnchor ?? null),
      status: 'confirmed',
      allowRagIndex:
        input.allowRagIndex !== undefined ? Boolean(input.allowRagIndex) : Boolean(existing.allowRagIndex),
      remoteId:
        input.remoteId !== undefined
          ? normalizeOptionalField(input.remoteId, MAX_DOC_ID_CHARS)
          : (existing.remoteId ?? null),
      remoteUpdatedAt:
        input.remoteUpdatedAt !== undefined
          ? normalizeOptionalField(input.remoteUpdatedAt, MAX_DOC_ID_CHARS)
          : (existing.remoteUpdatedAt ?? null),
      ...(existing.hasConflict ? { hasConflict: true } : {}),
      updatedAt: now,
    };
    nextEntries = state.entries.map((entry, idx) => (idx === existingIndex ? saved : entry));
  } else {
    saved = {
      id: requestedId || generateTermId(),
      left,
      right,
      ...(domain ? { domain } : {}),
      sourceDocId: normalizeOptionalField(input.sourceDocId, MAX_DOC_ID_CHARS),
      sourceAnchor: normalizeOptionalField(input.sourceAnchor, MAX_ANCHOR_CHARS),
      status: 'confirmed',
      allowRagIndex: Boolean(input.allowRagIndex),
      ...(input.remoteId !== undefined
        ? { remoteId: normalizeOptionalField(input.remoteId, MAX_DOC_ID_CHARS) }
        : {}),
      ...(input.remoteUpdatedAt !== undefined
        ? { remoteUpdatedAt: normalizeOptionalField(input.remoteUpdatedAt, MAX_DOC_ID_CHARS) }
        : {}),
      updatedAt: now,
    };
    nextEntries = [saved, ...state.entries];
  }

  // Re-adding the same pair clears any prior tombstone for that pair.
  const nextTombstones = (state.tombstones ?? []).filter(
    (t) => t.localId !== saved.id && pairDedupKey(t.left, t.right, t.domain) !== dedupKey,
  );

  const persisted = writeState(
    {
      deviceUuid: state.deviceUuid,
      version: state.version + 1,
      entries: nextEntries,
      tombstones: nextTombstones,
    },
    deviceUuid,
  );
  return persisted ? saved : null;
};

export const updateConfirmedTerm = (
  id: string,
  patch: Partial<
    Pick<
      ConfirmedTermEntry,
      | 'left'
      | 'right'
      | 'domain'
      | 'sourceDocId'
      | 'sourceAnchor'
      | 'status'
      | 'allowRagIndex'
      | 'remoteId'
      | 'remoteUpdatedAt'
      | 'hasConflict'
    >
  >,
  deviceUuid?: string,
): ConfirmedTermEntry | null => {
  const targetId = id.trim();
  if (!targetId) {
    return null;
  }
  const state = readState(deviceUuid);
  const existing = state.entries.find((entry) => entry.id === targetId);
  if (!existing) {
    return null;
  }
  const left = patch.left !== undefined ? clampChars(patch.left, MAX_TERM_CHARS) : existing.left;
  const right = patch.right !== undefined ? clampChars(patch.right, MAX_TERM_CHARS) : existing.right;
  if (!isValidTermPair(left, right)) {
    return null;
  }
  const domain = patch.domain !== undefined ? normalizeDomain(patch.domain) : existing.domain;
  const status: ConfirmedTermStatus = patch.status === 'revoked'
    ? 'revoked'
    : patch.status === 'confirmed'
      ? 'confirmed'
      : existing.status;
  const allowRagIndex =
    status === 'revoked'
      ? false
      : patch.allowRagIndex !== undefined
        ? Boolean(patch.allowRagIndex)
        : Boolean(existing.allowRagIndex);

  const updated: ConfirmedTermEntry = {
    id: existing.id,
    left,
    right,
    ...(domain ? { domain } : {}),
    sourceDocId:
      patch.sourceDocId !== undefined
        ? normalizeOptionalField(patch.sourceDocId, MAX_DOC_ID_CHARS)
        : (existing.sourceDocId ?? null),
    sourceAnchor:
      patch.sourceAnchor !== undefined
        ? normalizeOptionalField(patch.sourceAnchor, MAX_ANCHOR_CHARS)
        : (existing.sourceAnchor ?? null),
    status,
    allowRagIndex,
    remoteId:
      patch.remoteId !== undefined
        ? normalizeOptionalField(patch.remoteId, MAX_DOC_ID_CHARS)
        : (existing.remoteId ?? null),
    remoteUpdatedAt:
      patch.remoteUpdatedAt !== undefined
        ? normalizeOptionalField(patch.remoteUpdatedAt, MAX_DOC_ID_CHARS)
        : (existing.remoteUpdatedAt ?? null),
    ...(patch.hasConflict !== undefined
      ? { hasConflict: Boolean(patch.hasConflict) }
      : (existing.hasConflict ? { hasConflict: true } : {})),
    localRevision: (existing.localRevision ?? 0) + 1,
    updatedAt: new Date().toISOString(),
  };

  const persisted = writeState(
    {
      deviceUuid: state.deviceUuid,
      version: state.version + 1,
      entries: state.entries.map((entry) => (entry.id === targetId ? updated : entry)),
      tombstones: state.tombstones ?? [],
    },
    deviceUuid,
  );
  return persisted ? updated : null;
};

export const setConfirmedTermSyncMeta = (
  id: string,
  meta: {
    remoteId?: string | null;
    remoteUpdatedAt?: string | null;
    allowRagIndex?: boolean;
    hasConflict?: boolean;
    expectedLocalRevision?: number;
  },
  deviceUuid?: string,
): boolean => {
  const targetId = id.trim();
  if (!targetId) return false;
  const state = readState(deviceUuid);
  const idx = state.entries.findIndex((entry) => entry.id === targetId);
  if (idx < 0) return false;
  const existing = state.entries[idx];
  const currentRevision = existing.localRevision ?? 0;
  if (
    meta.expectedLocalRevision !== undefined &&
    currentRevision !== meta.expectedLocalRevision
  ) {
    // Reject stale sync receipt so it cannot revert a newer local allowRagIndex toggle.
    return false;
  }
  const updated: ConfirmedTermEntry = {
    ...existing,
    localRevision: currentRevision,
    remoteId: meta.remoteId !== undefined ? meta.remoteId : (existing.remoteId ?? null),
    remoteUpdatedAt:
      meta.remoteUpdatedAt !== undefined ? meta.remoteUpdatedAt : (existing.remoteUpdatedAt ?? null),
    ...(meta.allowRagIndex !== undefined
      ? { allowRagIndex: Boolean(meta.allowRagIndex) && existing.status === 'confirmed' }
      : {}),
    ...(meta.hasConflict !== undefined
      ? { hasConflict: Boolean(meta.hasConflict) }
      : (existing.hasConflict ? { hasConflict: true } : {})),
    updatedAt:
      meta.hasConflict === true
        ? existing.updatedAt
        : (meta.remoteUpdatedAt ?? existing.updatedAt),
  };
  return writeState(
    {
      ...state,
      entries: state.entries.map((entry, i) => (i === idx ? updated : entry)),
    },
    deviceUuid,
  );
};

export const revokeConfirmedTerm = (
  id: string,
  deviceUuid?: string,
): ConfirmedTermEntry | null => {
  const targetId = id.trim();
  if (!targetId) {
    return null;
  }
  const state = readState(deviceUuid);
  const existing = state.entries.find((entry) => entry.id === targetId);
  if (!existing) {
    return null;
  }
  const revoked: ConfirmedTermEntry = {
    ...existing,
    status: 'revoked',
    allowRagIndex: false,
    updatedAt: new Date().toISOString(),
  };
  const persisted = writeState(
    {
      deviceUuid: state.deviceUuid,
      version: state.version + 1,
      entries: state.entries.map((entry) => (entry.id === targetId ? revoked : entry)),
      tombstones: state.tombstones ?? [],
    },
    deviceUuid,
  );
  return persisted ? revoked : null;
};

export const deleteConfirmedTerm = (
  id: string,
  deviceUuid?: string,
  options?: { recordTombstone?: boolean },
): boolean => {
  const targetId = id.trim();
  if (!targetId) {
    return false;
  }
  const state = readState(deviceUuid);
  const removed = state.entries.find((entry) => entry.id === targetId);
  if (!removed) {
    return false;
  }
  const nextEntries = state.entries.filter((entry) => entry.id !== targetId);
  const existingTombstones = state.tombstones ?? [];
  const nextTombstones =
    options?.recordTombstone === false
      ? existingTombstones
      : [
          {
            localId: removed.id,
            ...(removed.remoteId ? { remoteId: removed.remoteId } : {}),
            left: removed.left,
            right: removed.right,
            ...(removed.domain ? { domain: removed.domain } : {}),
            deletedAt: new Date().toISOString(),
          },
          ...existingTombstones.filter((t) => t.localId !== removed.id),
        ];
  return writeState(
    {
      deviceUuid: state.deviceUuid,
      version: state.version + 1,
      entries: nextEntries,
      tombstones: nextTombstones,
    },
    deviceUuid,
  );
};

export const listTerminologyTombstones = (deviceUuid?: string): TerminologyTombstone[] => [
  ...(readState(deviceUuid).tombstones ?? []),
];

export const clearTerminologyTombstone = (localId: string, deviceUuid?: string): boolean => {
  const targetId = localId.trim();
  if (!targetId) return false;
  const state = readState(deviceUuid);
  const existing = state.tombstones ?? [];
  const next = existing.filter((t) => t.localId !== targetId);
  if (next.length === existing.length) return false;
  return writeState({ ...state, tombstones: next }, deviceUuid);
};

export const expandQueryWithConfirmedTerms = (
  query: string,
  options?: {
    domain?: string;
    includeUnscoped?: boolean;
    deviceUuid?: string;
  },
): ConfirmedTermMatch[] => {
  const normalizedQuery = normalizeLocalRagText(query);
  if (!normalizedQuery) {
    return [];
  }
  const hasDomain = Boolean(options?.domain && options.domain.trim());
  const includeUnscoped = options?.includeUnscoped ?? hasDomain;
  const entries = listConfirmedTerms({
    status: 'confirmed',
    domain: options?.domain,
    includeUnscoped,
    deviceUuid: options?.deviceUuid,
  });
  const matches: ConfirmedTermMatch[] = [];
  for (const entry of entries) {
    const normalizedLeft = normalizeLocalRagText(entry.left);
    const normalizedRight = normalizeLocalRagText(entry.right);
    if (matchesTermPhrase(normalizedQuery, normalizedLeft)) {
      matches.push({
        entry,
        matchedTerm: entry.left,
        expandedTerm: entry.right,
        direction: 'left_to_right',
      });
    } else if (matchesTermPhrase(normalizedQuery, normalizedRight)) {
      matches.push({
        entry,
        matchedTerm: entry.right,
        expandedTerm: entry.left,
        direction: 'right_to_left',
      });
    }
  }
  return matches;
};

export const __clearTerminologyStoreCacheForTests = (): void => {
  terminologyParseCache = null;
};

export const __resetTerminologyStoreForTests = (deviceUuid?: string): void => {
  const resolvedDeviceUuid = resolveDeviceUuid(deviceUuid);
  const key = buildScopedKey(resolvedDeviceUuid);
  if (terminologyParseCache?.key === key || !deviceUuid) {
    terminologyParseCache = null;
  }
  if (typeof window === 'undefined' || !window.localStorage) {
    return;
  }
  window.localStorage.removeItem(key);
};
