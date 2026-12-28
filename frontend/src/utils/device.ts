import { validate as isUUID, v4 as uuidv4 } from 'uuid';

const DEVICE_UUID_KEY = 'readverse_device_uuid';
const DEVICE_SECRET_KEY = 'readverse_device_secret';

const randomSecret = (): string => {
  const bytes = new Uint8Array(32);
  const cryptoRef = globalThis.crypto;
  if (cryptoRef?.getRandomValues) {
    cryptoRef.getRandomValues(bytes);
    return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  }
  return `${uuidv4().replace(/-/g, '')}${uuidv4().replace(/-/g, '')}`;
};

export const normalizeConfiguredDeviceUUID = (value?: string | null): string | null => {
  const fixedUUID = value?.trim();
  if (!fixedUUID) {
    return null;
  }
  if (isUUID(fixedUUID)) {
    return fixedUUID;
  }
  console.warn(`[Init] Ignoring invalid VITE_DEVICE_UUID: ${fixedUUID}`);
  return null;
};

export const getOrCreateDeviceUUID = (): string => {
  const fixedUUID = normalizeConfiguredDeviceUUID(import.meta.env?.VITE_DEVICE_UUID);
  const storage = typeof window !== 'undefined' ? window.localStorage : localStorage;
  if (fixedUUID) {
    const currentUUID = storage.getItem(DEVICE_UUID_KEY);
    if (currentUUID !== fixedUUID) {
      storage.setItem(DEVICE_UUID_KEY, fixedUUID);
      console.log(`[Init] Using fixed Device UUID from env: ${fixedUUID}`);
    }
    return fixedUUID;
  }

  const existingUUID = storage.getItem(DEVICE_UUID_KEY);

  if (existingUUID && isUUID(existingUUID)) {
    return existingUUID;
  }

  const newUUID = uuidv4();
  storage.setItem(DEVICE_UUID_KEY, newUUID);
  if (existingUUID) {
    console.warn(`[Init] Replaced invalid cached Device UUID: ${existingUUID}`);
  }
  console.log(`[Init] Assigned new Device UUID: ${newUUID}`);
  return newUUID;
};

export const tryInitDeviceIdentity = (): { ok: true; uuid: string } | { ok: false; error: unknown } => {
  try {
    return { ok: true, uuid: getOrCreateDeviceUUID() };
  } catch (error) {
    return { ok: false, error };
  }
};

export const getOrCreateDeviceSecret = (): string => {
  const storage = typeof window !== 'undefined' ? window.localStorage : localStorage;
  const existingSecret = storage.getItem(DEVICE_SECRET_KEY);
  if (existingSecret && /^[A-Za-z0-9._~+-]{32,256}$/.test(existingSecret)) {
    return existingSecret;
  }

  const newSecret = randomSecret();
  storage.setItem(DEVICE_SECRET_KEY, newSecret);
  return newSecret;
};
