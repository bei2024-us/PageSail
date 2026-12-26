"""Offline coverage of the real middleware stack."""
import logging
from types import SimpleNamespace
from unittest.mock import Mock

from fastapi.testclient import TestClient
import pytest

import main
from app.api.v1 import reader_qa
from app.core.deps import get_device_uuid
from app.services.reader_qa_service import ReaderQaContext

DEVICE = '11111111-1111-1111-1111-111111111111'
ORIGIN = 'http://localhost:5173'
STREAM = '/api/v1/reader/qa/stream'


@pytest.fixture
def client(monkeypatch):
    monkeypatch.setitem(main.app.dependency_overrides, get_device_uuid, lambda: DEVICE)
    monkeypatch.setitem(main.app.dependency_overrides, reader_qa.enforce_paid_rate_limit, lambda: None)
    with TestClient(main.app) as client:
        yield client


def check_headers(response):
    assert response.headers['X-Content-Type-Options'] == 'nosniff'
    assert response.headers['X-Frame-Options'] == 'DENY'
    assert response.headers['Referrer-Policy'] == 'no-referrer'
    assert response.headers['Permissions-Policy'] == 'camera=(), geolocation=(), microphone=(self)'


def test_preflight_allowlist(client):
    requested = ('X-Device-UUID,X-Device-Secret,X-Idempotency-Key,X-LLM-Api-Key,X-LLM-Protocol,'
                 'X-LLM-Model,X-LLM-Base-Url,Range,Authorization,Content-Type,Accept')
    headers = {'Origin': ORIGIN, 'Access-Control-Request-Method': 'POST',
               'Access-Control-Request-Headers': requested}
    response = client.options(STREAM, headers=headers)
    assert response.status_code == 200
    check_headers(response)
    assert response.headers['access-control-allow-origin'] == ORIGIN
    assert set(requested.lower().split(',')) <= set(response.headers['access-control-allow-headers'].lower().split(', '))
    assert set(response.headers['access-control-allow-methods'].split(', ')) == {
        'GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'HEAD',
    }
    rejected = client.options(STREAM, headers={**headers, 'Access-Control-Request-Headers': 'X-Evil-Header'})
    assert rejected.status_code == 400
    assert 'x-evil-header' not in rejected.headers.get('access-control-allow-headers', '').lower()
    evil = client.options(STREAM, headers={**headers, 'Origin': 'https://evil.example'})
    assert 'access-control-allow-origin' not in evil.headers


def test_security_headers(client, monkeypatch):
    monkeypatch.setattr(main.settings, 'byok_platform_free_daily_quota', 0)
    response = client.get('/health', headers={'Origin': ORIGIN})
    check_headers(response)
    assert 'cache-control' not in response.headers
    assert set(response.headers['access-control-expose-headers'].split(', ')) == {
        'Accept-Ranges', 'Content-Range', 'Content-Length', 'Retry-After',
    }
    for response in (client.get('/api/v1/llm/status'), client.get('/health', headers={'X-LLM-Api-Key': 'key'}),
                     client.get('/api/v1/translations/ephemeral')):
        check_headers(response)
        assert response.headers['cache-control'] == 'no-store'
    device_response = client.get('/api/v1/documents')
    check_headers(device_response)
    assert device_response.headers['cache-control'] == 'private, no-store'


def test_unhandled_500_cors_headers_are_limited_to_allowed_origins(monkeypatch):
    def fail_db():
        raise RuntimeError('provider-secret=sk-provider-secret')

    monkeypatch.setattr(main, 'check_db_connection', fail_db)
    with TestClient(main.app, raise_server_exceptions=False) as error_client:
        allowed = error_client.get('/health?deep=true', headers={'Origin': ORIGIN})
        disallowed = error_client.get('/health?deep=true', headers={'Origin': 'https://evil.example'})

    assert allowed.status_code == disallowed.status_code == 500
    assert allowed.headers['access-control-allow-origin'] == ORIGIN
    assert allowed.headers['access-control-allow-credentials'] == 'true'
    assert allowed.headers['vary'] == 'Origin'
    assert 'access-control-allow-origin' not in disallowed.headers
    assert 'provider-secret' not in allowed.text


def test_stream_cache_and_done(client, monkeypatch):
    async def stream(*args, **kwargs):
        yield '<<<rvp-test>>>offline-'
        yield 'platform-key'

    monkeypatch.setattr(main.settings, 'qwen_api_key', 'offline-platform-key')
    monkeypatch.setattr(reader_qa, 'get_supabase_client', Mock())
    monkeypatch.setattr(reader_qa, '_assert_current_doc_exists', Mock())
    monkeypatch.setattr(reader_qa, 'resolve_generative_llm_access', Mock(return_value=SimpleNamespace(
        byok=None, free_quota_remaining=None)))
    monkeypatch.setattr(reader_qa, 'build_reader_qa_context', Mock(return_value=ReaderQaContext(
        [], False, None, 'sys', 'user', 77)))
    monkeypatch.setattr(reader_qa, 'astream_reader_question_answer', stream)
    response = client.post(STREAM, json={'question': '问题', 'current_doc_id': DEVICE,
                                         'current_paragraph_id': 'p1', 'current_paragraph_text': '正文'})
    assert response.status_code == 200
    check_headers(response)
    assert response.headers['cache-control'] == 'no-cache, no-store'
    assert 'event: done\ndata: {"answer": "[REDACTED]"}' in response.text


def test_platform_stream_error_log_redacts_provider_secret(client, monkeypatch, caplog):
    async def failed_stream(*args, **kwargs):
        raise RuntimeError('provider body offline-platform-key')
        yield ''

    caplog.set_level(logging.DEBUG)
    monkeypatch.setattr(main.settings, 'qwen_api_key', 'offline-platform-key')
    monkeypatch.setattr(reader_qa, 'get_supabase_client', Mock())
    monkeypatch.setattr(reader_qa, '_assert_current_doc_exists', Mock())
    monkeypatch.setattr(reader_qa, 'resolve_generative_llm_access', Mock(return_value=SimpleNamespace(
        byok=None, free_quota_remaining=None)))
    monkeypatch.setattr(reader_qa, 'build_reader_qa_context', Mock(return_value=ReaderQaContext(
        [], False, None, 'sys', 'user', 77)))
    monkeypatch.setattr(reader_qa, 'astream_reader_question_answer', failed_stream)

    response = client.post(STREAM, json={'question': '问题', 'current_doc_id': DEVICE,
                                         'current_paragraph_id': 'p1', 'current_paragraph_text': '正文'})
    assert response.status_code == 200
    assert 'event: error' in response.text
    assert 'offline-platform-key' not in caplog.text
