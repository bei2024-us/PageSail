import assert from 'node:assert/strict';
import test from 'node:test';
import { validate as isUUID } from 'uuid';

import { getOrCreateDeviceSecret, getOrCreateDeviceUUID, normalizeConfiguredDeviceUUID, tryInitDeviceIdentity } from './device';

class MemoryStorage {
  private readonly values = new Map<string, string>();

  getItem(key: string): string | null {
    return this.values.get(key) ?? null;
  }

  setItem(key: string, value: string): void {
    this.values.set(key, value);
  }
}

const installStorage = (deviceUUID?: string): MemoryStorage => {
  const storage = new MemoryStorage();
  if (deviceUUID) {
    storage.setItem('readverse_device_uuid', deviceUUID);
  }
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: { localStorage: storage },
  });
  return storage;
};

test('keeps an existing valid device UUID', () => {
  const existing = 'c3652aba-708e-5c0d-842e-4fa3f81aaea8';
  installStorage(existing);

  assert.equal(getOrCreateDeviceUUID(), existing);
});

test('replaces an invalid legacy device identifier with a UUID', () => {
  const storage = installStorage('wangshanchong');

  const generated = getOrCreateDeviceUUID();

  assert.equal(isUUID(generated), true);
  assert.equal(storage.getItem('readverse_device_uuid'), generated);
  assert.notEqual(generated, 'wangshanchong');
});

test('ignores invalid configured device UUID values', () => {
  assert.equal(normalizeConfiguredDeviceUUID('wangshanchong'), null);
  assert.equal(normalizeConfiguredDeviceUUID('  '), null);
});

test('keeps valid configured device UUID values', () => {
  const fixedUUID = 'c3652aba-708e-5c0d-842e-4fa3f81aaea8';
  assert.equal(normalizeConfiguredDeviceUUID(` ${fixedUUID} `), fixedUUID);
});

test('creates and reuses a per-device secret', () => {
  const storage = installStorage();

  const generated = getOrCreateDeviceSecret();

  assert.match(generated, /^[A-Za-z0-9._~+-]{32,256}$/);
  assert.equal(storage.getItem('readverse_device_secret'), generated);
  assert.equal(getOrCreateDeviceSecret(), generated);
});

test('replaces invalid cached device secret', () => {
  const storage = installStorage();
  storage.setItem('readverse_device_secret', 'too-short');

  const generated = getOrCreateDeviceSecret();

  assert.notEqual(generated, 'too-short');
  assert.equal(storage.getItem('readverse_device_secret'), generated);
});

test('tryInitDeviceIdentity returns failure cleanly when localStorage throws', () => {
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      localStorage: {
        getItem() { throw new Error('SecurityError'); },
        setItem() { throw new Error('SecurityError'); },
      },
    },
  });
  const result = tryInitDeviceIdentity();
  assert.equal(result.ok, false);
});
