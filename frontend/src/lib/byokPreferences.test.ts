import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ByokSettingsCard from '../components/ByokSettingsCard';
import {
  DEFAULT_BYOK_CONFIG,
  buildByokHeaders,
  buildByokHeadersForExplicitEphemeralRequest,
  buildByokHeadersForSession,
  clearByokConfig,
  getByokStorageKey,
  loadByokConfig,
  saveByokConfig,
  validateByokConfig,
  type ByokConfig,
} from './byokPreferences';

const createMemoryStorage = () => {
  const store = new Map<string, string>();
  return {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, value);
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
  };
};

test('save/load/clear byok config is isolated per device UUID', () => {
  const storage = createMemoryStorage();
  const cfg: ByokConfig = {
    enabled: true,
    protocol: 'anthropic_messages',
    baseUrl: 'https://api.anthropic.com/',
    apiKey: 'sk-ant-test-12345678',
    model: 'claude-3-5-sonnet-latest',
  };

  saveByokConfig(cfg, storage, 'dev-a');
  const loadedA = loadByokConfig(storage, 'dev-a');
  const loadedB = loadByokConfig(storage, 'dev-b');

  assert.equal(getByokStorageKey('dev-a'), 'pagesail.byok.v1:dev-a');
  assert.equal(loadedA.enabled, true);
  assert.equal(loadedA.protocol, 'anthropic_messages');
  assert.equal(loadedA.baseUrl, 'https://api.anthropic.com');
  assert.equal(loadedA.apiKey, 'sk-ant-test-12345678');
  assert.deepEqual(loadedB, DEFAULT_BYOK_CONFIG);

  clearByokConfig(storage, 'dev-a');
  assert.deepEqual(loadByokConfig(storage, 'dev-a'), DEFAULT_BYOK_CONFIG);
});

test('validateByokConfig enforces HTTPS-only URL, key length, and model', () => {
  const valid: ByokConfig = {
    enabled: true,
    protocol: 'openai_responses',
    baseUrl: 'https://api.openai.com/v1',
    apiKey: 'sk-proj-test-12345678',
    model: 'gpt-4.1-mini',
  };
  assert.equal(validateByokConfig(valid), null);
  assert.ok(validateByokConfig({ ...valid, baseUrl: 'http://api.openai.com/v1' }));
  assert.ok(validateByokConfig({ ...valid, baseUrl: 'https://user:pass@api.openai.com/v1' }));
  assert.ok(validateByokConfig({ ...valid, apiKey: 'short' }));
  assert.ok(validateByokConfig({ ...valid, model: '' }));
  assert.ok(validateByokConfig({ ...valid, apiKey: 'sk-bad\nkey-12345' }));
  assert.equal(validateByokConfig({ ...DEFAULT_BYOK_CONFIG, enabled: false }), null);
});

test('buildByokHeaders emits all protocol headers only when enabled and valid', () => {
  const cfg: ByokConfig = {
    enabled: true,
    protocol: 'openai_responses',
    baseUrl: 'https://api.openai.com/v1/',
    apiKey: 'sk-test-abcdef123456',
    model: 'gpt-4.1-mini',
  };

  assert.deepEqual(buildByokHeaders(cfg), {
    'X-LLM-Protocol': 'openai_responses',
    'X-LLM-Api-Key': 'sk-test-abcdef123456',
    'X-LLM-Model': 'gpt-4.1-mini',
    'X-LLM-Base-Url': 'https://api.openai.com/v1',
  });
  assert.deepEqual(buildByokHeaders({ ...cfg, enabled: false }), {});
  assert.deepEqual(buildByokHeaders({ ...cfg, enabled: false }, { forceInclude: true }), {
    'X-LLM-Protocol': 'openai_responses',
    'X-LLM-Api-Key': 'sk-test-abcdef123456',
    'X-LLM-Model': 'gpt-4.1-mini',
    'X-LLM-Base-Url': 'https://api.openai.com/v1',
  });
});

test('buildByokHeadersForSession blocks temporary and read-later modes (Contract 3)', () => {
  const cfg: ByokConfig = {
    enabled: true,
    protocol: 'openai_chat',
    baseUrl: 'https://api.openai.com/v1',
    apiKey: 'sk-test-abcdef123456',
    model: 'gpt-4o-mini',
  };

  assert.deepEqual(buildByokHeadersForSession(cfg, 'temp_view'), {});
  assert.deepEqual(buildByokHeadersForSession(cfg, 'read_later'), {});
  assert.equal(buildByokHeadersForSession(cfg, 'library')['X-LLM-Protocol'], 'openai_chat');
});

test('buildByokHeadersForExplicitEphemeralRequest requires explicit disclosure confirmation', () => {
  const cfg: ByokConfig = {
    enabled: true,
    protocol: 'anthropic_messages',
    baseUrl: 'https://api.anthropic.com',
    apiKey: 'sk-ant-test-12345678',
    model: 'claude-3-5-sonnet-latest',
  };

  assert.deepEqual(
    buildByokHeadersForExplicitEphemeralRequest(cfg, { userConfirmedDisclosure: false }),
    {},
  );
  assert.deepEqual(
    buildByokHeadersForExplicitEphemeralRequest(cfg, { userConfirmedDisclosure: true }),
    {
      'X-LLM-Protocol': 'anthropic_messages',
      'X-LLM-Api-Key': 'sk-ant-test-12345678',
      'X-LLM-Model': 'claude-3-5-sonnet-latest',
      'X-LLM-Base-Url': 'https://api.anthropic.com',
    },
  );
  assert.deepEqual(
    buildByokHeadersForExplicitEphemeralRequest(
      { ...cfg, enabled: false },
      { userConfirmedDisclosure: true },
    ),
    {},
  );
});

const pair = () => ({ localStorage: createMemoryStorage(), sessionStorage: createMemoryStorage() });
const localConfig: ByokConfig = { ...DEFAULT_BYOK_CONFIG, apiKey: 'test-local-key', model: 'test' };
const sessionConfig: ByokConfig = { ...localConfig, storageMode: 'session', apiKey: 'test-session-key' };
const key = getByokStorageKey('dev-a');

test('switching BYOK storage removes the previous copy in both directions', () => {
  const storage = pair();
  saveByokConfig(localConfig, storage, 'dev-a');
  saveByokConfig(sessionConfig, storage, 'dev-a');
  assert.equal(storage.localStorage.getItem(key), null);
  assert.deepEqual(loadByokConfig(storage.sessionStorage, 'dev-a'), sessionConfig);
  saveByokConfig(localConfig, storage, 'dev-a');
  assert.equal(storage.sessionStorage.getItem(key), null);
  assert.deepEqual(loadByokConfig(storage.localStorage, 'dev-a'), localConfig);
});

test('BYOK uses the actual storage mode, prioritizes session and clears both copies', () => {
  const storage = pair();
  storage.localStorage.setItem(key, JSON.stringify({ ...localConfig, storageMode: 'session' }));
  storage.sessionStorage.setItem(key, JSON.stringify({ ...sessionConfig, storageMode: 'local' }));
  assert.deepEqual(loadByokConfig(storage, 'dev-a'), sessionConfig);
  storage.sessionStorage.setItem(key, '{');
  assert.deepEqual(loadByokConfig(storage, 'dev-a'), localConfig);
  saveByokConfig(sessionConfig, storage.sessionStorage, 'dev-a');
  clearByokConfig(storage, 'dev-a');
  assert.equal(storage.sessionStorage.getItem(key), null);
  assert.equal(storage.localStorage.getItem(key), null);
});

test('single storage normalizes legacy and unknown modes and preserves session mode', () => {
  const storage = createMemoryStorage();
  for (const storageMode of [undefined, 'invalid']) {
    storage.setItem(key, JSON.stringify({ ...localConfig, storageMode }));
    assert.deepEqual(loadByokConfig(storage, 'dev-a'), localConfig);
  }
  saveByokConfig(sessionConfig, storage, 'dev-a');
  assert.deepEqual(loadByokConfig(storage, 'dev-a'), sessionConfig);
});

test('omitted storage uses browser globals for session and local modes', (t) => {
  const storage = pair();
  for (const [name, value] of Object.entries(storage)) {
    const original = Object.getOwnPropertyDescriptor(globalThis, name);
    t.after(() => {
      if (original) Object.defineProperty(globalThis, name, original);
      else Reflect.deleteProperty(globalThis, name);
    });
    Object.defineProperty(globalThis, name, { configurable: true, value });
  }
  saveByokConfig(localConfig, undefined, 'dev-a');
  assert.deepEqual(loadByokConfig(undefined, 'dev-a'), localConfig);
  saveByokConfig(sessionConfig, undefined, 'dev-a');
  assert.equal(storage.localStorage.getItem(key), null);
  assert.deepEqual(loadByokConfig(undefined, 'dev-a'), sessionConfig);
  clearByokConfig(undefined, 'dev-a');
  assert.equal(storage.sessionStorage.getItem(key), null);
});

test('restricted storage does not crash, persist a session key or prevent other cleanup', () => {
  const localStorage = createMemoryStorage();
  const blocked = { localStorage, get sessionStorage(): never { throw new Error('blocked'); } };
  saveByokConfig(localConfig, localStorage, 'dev-a');
  assert.deepEqual(loadByokConfig(blocked, 'dev-a'), localConfig);
  assert.equal(saveByokConfig(sessionConfig, blocked, 'dev-a'), false);
  assert.equal(localStorage.getItem(key), null);
  const sessionStorage = createMemoryStorage();
  saveByokConfig(sessionConfig, sessionStorage, 'dev-a');
  const restricted = { sessionStorage, get localStorage(): never { throw new Error('blocked'); } };
  assert.deepEqual(loadByokConfig(restricted, 'dev-a'), sessionConfig);
  assert.equal(clearByokConfig(restricted, 'dev-a'), false);
  assert.equal(sessionStorage.getItem(key), null);
});

test('switching to local rolls back the local write when session cleanup is blocked', () => {
  const localStorage = createMemoryStorage();
  localStorage.setItem(key, JSON.stringify(localConfig));
  const blocked = {
    localStorage,
    get sessionStorage(): never {
      throw new Error('blocked');
    },
  };

  assert.equal(saveByokConfig({ ...localConfig, apiKey: 'replacement-key' }, blocked, 'dev-a'), false);
  assert.equal(localStorage.getItem(key), JSON.stringify(localConfig));
});

test('ByokSettingsCard renders both storage choices without a browser', () => {
  const html = renderToStaticMarkup(createElement(ByokSettingsCard, { isDarkMode: false }));
  assert.match(html, /密钥保存方式/);
  assert.match(html, /仅本次会话/);
  assert.match(html, /长期保存在本机/);
});
