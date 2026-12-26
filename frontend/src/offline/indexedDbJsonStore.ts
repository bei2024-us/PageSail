const OFFLINE_JSON_DB_NAME = 'readverse.offline.large-cache.v1';
const OFFLINE_JSON_STORE_NAME = 'records';

let testMemoryStore: Map<string, unknown> | null = null;

export const canUseIndexedDbJsonStore = (): boolean =>
  testMemoryStore !== null || typeof indexedDB !== 'undefined';

const cloneRecord = <T>(value: T): T => {
  if (typeof structuredClone === 'function') {
    return structuredClone(value);
  }
  return JSON.parse(JSON.stringify(value)) as T;
};

const openOfflineJsonDb = async (): Promise<IDBDatabase> =>
  new Promise((resolve, reject) => {
    const request = indexedDB.open(OFFLINE_JSON_DB_NAME, 1);

    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(OFFLINE_JSON_STORE_NAME)) {
        db.createObjectStore(OFFLINE_JSON_STORE_NAME);
      }
    };

    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('open offline indexedDB failed'));
  });

export const putIndexedDbJsonRecord = async (key: string, value: unknown): Promise<void> => {
  if (testMemoryStore) {
    testMemoryStore.set(key, cloneRecord(value));
    return;
  }
  if (typeof indexedDB === 'undefined') {
    return;
  }

  const db = await openOfflineJsonDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction(OFFLINE_JSON_STORE_NAME, 'readwrite');
      transaction.objectStore(OFFLINE_JSON_STORE_NAME).put(value, key);
      transaction.oncomplete = () => resolve();
      transaction.onerror = () =>
        reject(transaction.error ?? new Error('write offline indexedDB record failed'));
      transaction.onabort = () =>
        reject(transaction.error ?? new Error('abort offline indexedDB record write'));
    });
  } finally {
    db.close();
  }
};

export const getIndexedDbJsonRecord = async <T>(key: string): Promise<T | null> => {
  if (testMemoryStore) {
    const value = testMemoryStore.get(key);
    return value === undefined ? null : cloneRecord(value) as T;
  }
  if (typeof indexedDB === 'undefined') {
    return null;
  }

  const db = await openOfflineJsonDb();
  try {
    return await new Promise<T | null>((resolve, reject) => {
      const transaction = db.transaction(OFFLINE_JSON_STORE_NAME, 'readonly');
      const request = transaction.objectStore(OFFLINE_JSON_STORE_NAME).get(key);
      transaction.oncomplete = () => resolve((request.result as T | undefined) ?? null);
      request.onerror = () =>
        reject(request.error ?? new Error('read offline indexedDB record failed'));
      transaction.onabort = () =>
        reject(transaction.error ?? new Error('abort offline indexedDB record read'));
    });
  } finally {
    db.close();
  }
};

export const deleteIndexedDbJsonRecord = async (key: string): Promise<void> => {
  if (testMemoryStore) {
    testMemoryStore.delete(key);
    return;
  }
  if (typeof indexedDB === 'undefined') {
    return;
  }

  const db = await openOfflineJsonDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction(OFFLINE_JSON_STORE_NAME, 'readwrite');
      transaction.objectStore(OFFLINE_JSON_STORE_NAME).delete(key);
      transaction.oncomplete = () => resolve();
      transaction.onerror = () =>
        reject(transaction.error ?? new Error('delete offline indexedDB record failed'));
      transaction.onabort = () =>
        reject(transaction.error ?? new Error('abort offline indexedDB record delete'));
    });
  } finally {
    db.close();
  }
};

export const __installIndexedDbJsonMemoryStoreForTests = (): Map<string, unknown> => {
  testMemoryStore = new Map();
  return testMemoryStore;
};

export const __resetIndexedDbJsonMemoryStoreForTests = (): void => {
  testMemoryStore = null;
};
