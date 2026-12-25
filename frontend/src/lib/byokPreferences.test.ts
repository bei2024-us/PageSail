import assert from 'node:assert/strict';
import test from 'node:test';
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
