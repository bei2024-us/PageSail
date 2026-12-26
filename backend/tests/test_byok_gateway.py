"""Offline BYOK wire contracts, access policy and secret handling."""

from concurrent.futures import ThreadPoolExecutor
import json
import logging
from threading import Event
from unittest.mock import Mock

from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient
import httpx
import pytest

from app.api.v1 import llm, reader_qa
from app.core import byok
from app.core.config import settings
from app.core.deps import get_device_uuid
from app.core.rate_limit import RateLimiter
from app.schemas.reader_qa import ReaderQaSource
from app.services import byok_llm_client as gateway, parser_service, reader_qa_service as qa

DEVICE = "11111111-1111-1111-1111-111111111111"
SECRET = "sk-private-test-abcdef"
HEADERS = {"X-LLM-Api-Key": SECRET, "X-LLM-Model": "offline-model"}
PAYLOAD = {"current_doc_id": DEVICE, "current_paragraph_id": "p1", "current_paragraph_text": "段落",
           "question": "问题", "rag_hits": []}
PROBE = "/api/v1/llm/test-connection"
STATUS = "/api/v1/llm/status"
STREAM = "/api/v1/reader/qa/stream"
CHAT = "openai_chat"
RESPONSES = "openai_responses"
ANTHROPIC = "anthropic_messages"
URLS = {
    CHAT: "https://api.openai.com/v1/chat/completions",
    RESPONSES: "https://api.openai.com/v1/responses",
    ANTHROPIC: "https://api.anthropic.com/v1/messages",
}


@pytest.fixture
def client(monkeypatch):
    app = FastAPI()
    app.include_router(llm.router)
    app.include_router(reader_qa.router)
    app.dependency_overrides[get_device_uuid] = lambda: DEVICE
    app.state.byok_quota_store = byok.FreeQuotaStore()
    monkeypatch.setattr(settings, "byok_platform_free_daily_quota", 0)
    monkeypatch.setattr(settings, "qwen_api_key", "")
    monkeypatch.setattr(reader_qa, "get_supabase_client", Mock())
    monkeypatch.setattr(reader_qa, "_assert_current_doc_exists", Mock())
    context = qa.ReaderQaContext([], False, None, "sys", "user", 77)
    monkeypatch.setattr(reader_qa, "build_reader_qa_context", Mock(return_value=context))
    monkeypatch.setattr(qa, "_stream_answer", lambda *args: iter(["platform"]))
    with TestClient(app) as test_client:
        yield test_client


@pytest.fixture
def upstream(client, monkeypatch):
    real_client = httpx.Client
    real_async_client = httpx.AsyncClient
    handler = Mock()
    validator = Mock()
    monkeypatch.setattr(byok, "validate_public_http_url", validator)

    def create(**kwargs):
        assert kwargs["follow_redirects"] is False
        assert kwargs["trust_env"] == settings.ai_trust_env_proxy
        return real_client(transport=httpx.MockTransport(handler), **kwargs)

    monkeypatch.setattr(httpx, "Client", create)
    class MockAsyncClient(real_async_client):
        def __init__(self, **kwargs):
            super().__init__(transport=httpx.MockTransport(handler), **kwargs)

    monkeypatch.setattr(httpx, "AsyncClient", MockAsyncClient)
    return handler


def events(response):
    assert response.status_code == 200
    return [(block.splitlines()[0][7:], json.loads(block.splitlines()[1][6:]))
            for block in response.text.strip().split("\n\n")]


def sse(*items):
    data = []
    for item in items:
        if item == "[DONE]":
            data.append(json.dumps({"choices": [{"delta": {}, "finish_reason": "stop"}]}))
        data.append(json.dumps(item) if isinstance(item, dict) else item)
    return httpx.Response(200, text=": keepalive\n\n" + "".join(f"data: {line}\n\n" for line in data))


def delta(protocol, text):
    if protocol == CHAT:
        return {"choices": [{"delta": {"content": text}}]}
    if protocol == RESPONSES:
        return {"type": "response.output_text.delta", "delta": text}
    return {"type": "content_block_delta", "delta": {"type": "text_delta", "text": text}}


def check_request(request, protocol, system, user, tokens, temp, stream=False):
    assert str(request.url) == URLS[protocol]
    assert request.headers["content-type"] == "application/json"
    expected = {"model": "offline-model"}
    if protocol == ANTHROPIC:
        assert request.headers["x-api-key"] == SECRET
        assert request.headers["anthropic-version"] == "2023-06-01"
        assert "authorization" not in request.headers
    else:
        assert request.headers["authorization"] == f"Bearer {SECRET}"
        assert "x-api-key" not in request.headers
    if protocol == RESPONSES:
        expected.update(instructions=system, input=user, max_output_tokens=tokens)
    else:
        expected.update(max_tokens=tokens, temperature=temp, messages=[{"role": "user", "content": user}])
        if protocol == CHAT:
            expected["messages"].insert(0, {"role": "system", "content": system})
        else:
            expected["system"] = system
    if stream:
        expected["stream"] = True
    assert json.loads(request.content) == expected


@pytest.mark.parametrize("protocol,body,stop", [
    (CHAT, {"choices": [{"message": {"content": "OK"}}]}, "[DONE]"),
    (RESPONSES, {"output_text": "OK"}, {"type": "response.completed"}),
    (RESPONSES, {"output": [{"content": [{"type": "text", "text": "O"},
                                         {"type": "output_text", "text": "K"}]}]}, {"type": "response.completed"}),
    (ANTHROPIC, {"content": [{"type": "text", "text": "O"}, {"type": "thinking", "text": "skip"},
                             {"type": "text", "text": "K"}]}, {"type": "message_stop"}),
])
def test_protocol_wire_contract(client, upstream, protocol, body, stop):
    headers = {**HEADERS, "X-LLM-Protocol": protocol}
    upstream.side_effect = [httpx.Response(200, json=body), httpx.Response(200, json=body),
                            sse(delta(protocol, "甲"), delta(protocol, "乙"), stop, "invalid")]
    config = byok.ByokLlmConfig(protocol, URLS[protocol] + "/", SECRET, "offline-model")
    assert gateway.complete_text(config, system_prompt="a", user_prompt="b") == "OK"
    probe = client.post(PROBE, headers=headers)
    assert probe.status_code == 200
    result = probe.json()
    assert result.pop("latency_ms") >= 0
    assert result == {"ok": True, "protocol": protocol, "model": "offline-model"}
    byok.validate_public_http_url.assert_called_once_with(byok.DEFAULT_BASE_URLS[protocol], allow_http=False)
    headers["X-LLM-Base-Url"] = ("https://api.anthropic.com/v1" if protocol == ANTHROPIC else URLS[protocol]) + "/"
    meta, first, second, done = events(client.post(STREAM, headers=headers, json=PAYLOAD))
    assert meta[0] == "meta" and meta[1]["byok_used"] is True
    assert meta[1]["llm_protocol"] == protocol and meta[1]["free_quota_remaining"] is None
    assert first == ("delta", {"content": "甲"}) and second == ("delta", {"content": "乙"})
    assert done == ("done", {"answer": "甲乙"})
    direct, ping, stream = [call.args[0] for call in upstream.call_args_list]
    check_request(direct, protocol, "a", "b", 120, 0.2)
    check_request(ping, protocol, "Reply OK.", "Ping", 16, 0.0)
    assert ping.extensions["timeout"]["read"] == 15.0
    assert ping.extensions["timeout"]["connect"] == 3.0
    check_request(stream, protocol, "sys", "user", 77, 0.25, stream=True)


@pytest.mark.parametrize("url", [
    "http://api.openai.com/v1", "https://127.0.0.1/v1", "https://10.0.0.1/v1", "https://localhost/v1",
    "https://user:pass@api.openai.com/v1", "https://[::1]/v1", "https://169.254.169.254/v1",
    "https://[bad/v1", f"https://provider.invalid/{SECRET}", "https://internal.invalid/v1",
])
def test_real_ssrf_validation(client, monkeypatch, url):
    import socket
    monkeypatch.setattr(socket, "getaddrinfo", lambda *a, **kw: [(0, 0, 0, '', ('192.168.1.1', 0))])
    monkeypatch.setattr(llm, "complete_text", Mock(side_effect=AssertionError))
    response = client.post(PROBE, headers={**HEADERS, "X-LLM-Base-Url": url})
    assert response.status_code == 400 and SECRET not in response.text
    assert response.json()["detail"]["code"] == "invalid_byok_base_url"


@pytest.mark.parametrize("field,value,code", [
    ("Protocol", "invalid", "invalid_byok_protocol"), ("Model", "", "invalid_byok_model"),
    ("Model", "x" * 129, "invalid_byok_model"), ("Model", "bad\x7f", "invalid_byok_model"),
    ("Api-Key", "short", "invalid_byok_api_key"), ("Api-Key", SECRET + "\t", "invalid_byok_api_key"),
    ("Api-Key", "x" * 513, "invalid_byok_api_key"), ("Api-Key", "  ", "byok_headers_required"),
])
def test_invalid_headers(client, field, value, code):
    response = client.post(PROBE, headers={**HEADERS, f"X-LLM-{field}": value})
    assert response.status_code == 400 and response.json()["detail"]["code"] == code
    assert SECRET not in response.text


def test_missing_headers(client):
    assert client.post(PROBE).json()["detail"]["code"] == "byok_headers_required"
    assert client.post(PROBE, headers={"X-LLM-Api-Key": SECRET}).json()["detail"]["code"] == "invalid_byok_model"


def test_paid_routes_share_limit_before_quota_or_upstream(client, upstream, monkeypatch):
    client.app.state.rate_limiter = RateLimiter(
        per_device_per_min=1, per_device_per_day=10, per_ip_per_min=10, global_per_day=100,
    )
    monkeypatch.setattr(settings, "byok_platform_free_daily_quota", 2)
    monkeypatch.setattr(settings, "qwen_api_key", "platform")
    upstream.return_value = httpx.Response(200, json={"choices": [{"message": {"content": "OK"}}]})
    assert client.post(PROBE, headers=HEADERS).json()["ok"]
    assert client.post(STREAM, json=PAYLOAD).status_code == 429
    assert client.post(PROBE, headers=HEADERS).status_code == 429
    assert client.get(STATUS).json()["free_quota_remaining"] == 2
    reader_qa.get_supabase_client.assert_not_called()
    upstream.assert_called_once()


@pytest.mark.parametrize("status,code", [(302, "byok_redirect_blocked"), (401, "byok_auth_error"),
                                      (403, "byok_auth_error"), (429, "byok_rate_limited"),
                                      (500, "byok_upstream_error")])
def test_upstream_failure(client, upstream, caplog, status, code):
    caplog.set_level(logging.DEBUG)
    config = byok.ByokLlmConfig(CHAT, URLS[CHAT], SECRET, "test")
    assert SECRET not in repr(config) + str(config)
    upstream.side_effect = lambda request: httpx.Response(
        status, text="raw-provider-secret " + SECRET, headers={"location": "https://localhost/private"})
    with pytest.raises(gateway.ByokUpstreamError) as error:
        gateway.complete_text(config, system_prompt="sys", user_prompt="user")
    assert error.value.error_code == code
    probe = client.post(PROBE, headers=HEADERS)
    assert probe.status_code == 200 and probe.json()["ok"] is False
    assert probe.json()["error_code"] == code and probe.json()["latency_ms"] >= 0
    response = client.post(STREAM, headers=HEADERS, json=PAYLOAD)
    assert events(response)[-1] == ("error", {"code": code, "message": probe.json()["message"]})
    assert upstream.call_count == 3
    diagnostics = str(error.value) + response.text + probe.text + caplog.text
    assert SECRET not in diagnostics and "raw-provider-secret" not in diagnostics


def test_secret_in_stream_and_exceptions(client, upstream, caplog, monkeypatch):
    caplog.set_level(logging.DEBUG)
    upstream.side_effect = [sse(delta(CHAT, SECRET[:6]), delta(CHAT, SECRET[6:]), "[DONE]"),
                            sse({"type": "error", "error": SECRET}), httpx.ReadTimeout(SECRET)]
    response = client.post(STREAM, headers=HEADERS, json=PAYLOAD)
    assert events(response)[-1] == ("done", {"answer": "[REDACTED]"})
    failure = client.post(STREAM, headers=HEADERS, json=PAYLOAD)
    assert events(failure)[-1][1]["code"] == "byok_upstream_error"
    timeout = client.post(PROBE, headers=HEADERS)
    assert timeout.json()["error_code"] == "byok_upstream_error"
    error = gateway.ByokUpstreamError("byok_auth_error", SECRET)
    monkeypatch.setattr(llm, "complete_text", Mock(side_effect=error))
    assert client.post(PROBE, headers=HEADERS).json()["message"] == "[REDACTED]"
    monkeypatch.setattr(reader_qa, "stream_reader_question_answer", Mock(side_effect=[error, RuntimeError(SECRET)]))
    assert events(client.post(STREAM, headers=HEADERS, json=PAYLOAD))[-1][1]["message"] == "[REDACTED]"
    generic = client.post(STREAM, headers=HEADERS, json=PAYLOAD)
    assert events(generic)[-1][1]["code"] == "internal_error"
    assert SECRET not in caplog.text + response.text + failure.text + timeout.text + generic.text


def test_reader_meta_sources_redact_byok_key(client, upstream, monkeypatch):
    source = ReaderQaSource(
        source_type="rag_doc",
        doc_id=DEVICE,
        title=f"title {SECRET}",
        snippet=f"snippet {SECRET}",
        section_title=f"section {SECRET}",
    )
    monkeypatch.setattr(
        reader_qa,
        "resolve_generative_llm_access",
        Mock(return_value=byok.ResolvedLlmAccess(
            byok.ByokLlmConfig(CHAT, URLS[CHAT], SECRET, "offline-model"),
            False,
            None,
        )),
    )
    monkeypatch.setattr(
        reader_qa,
        "build_reader_qa_context",
        Mock(return_value=qa.ReaderQaContext([source], False, None, "sys", "user", 77)),
    )
    upstream.return_value = sse(delta(CHAT, "ok"), "[DONE]")

    response = client.post(STREAM, headers=HEADERS, json=PAYLOAD)
    meta = events(response)[0][1]
    assert SECRET not in json.dumps(meta, ensure_ascii=False)
    assert meta["sources"][0]["title"] == "title [REDACTED]"
    assert meta["sources"][0]["snippet"] == "snippet [REDACTED]"


def test_quota_and_status(client, upstream, monkeypatch):
    def status(mode, limit, remaining):
        assert client.get(STATUS).json() == {
            "platform_fallback_mode": mode, "free_daily_quota": limit, "free_quota_remaining": remaining,
            "supported_protocols": [CHAT, RESPONSES, ANTHROPIC],
        }

    status("disabled", 0, 0)
    assert client.post(STREAM, json=PAYLOAD).status_code == 403
    monkeypatch.setattr(settings, "byok_platform_free_daily_quota", 2)
    assert client.post(STREAM, json=PAYLOAD).status_code == 503
    reader_qa.get_supabase_client.assert_not_called()
    upstream.side_effect = lambda request: sse(delta(CHAT, "OK"), "[DONE]")
    assert events(client.post(STREAM, headers=HEADERS, json=PAYLOAD))[0][1]["byok_used"]
    status("quota", 2, 2)
    monkeypatch.setattr(settings, "qwen_api_key", "offline-platform-key")
    upstream.side_effect = lambda request: sse(delta(CHAT, "platform"), "[DONE]")
    for left in (1, 0):
        meta, _, done = events(client.post(STREAM, json=PAYLOAD))
        assert meta[1]["free_quota_remaining"] == left and not meta[1]["byok_used"]
        assert meta[1]["llm_protocol"] is None and done[1]["answer"] == "platform"
        status("quota", 2, left)
    rejected = client.post(STREAM, json=PAYLOAD)
    assert rejected.status_code == 429 and int(rejected.headers["Retry-After"]) > 0
    assert rejected.json()["detail"]["code"] == "free_quota_exceeded"
    upstream.side_effect = lambda request: sse(delta(CHAT, "OK"), "[DONE]")
    assert events(client.post(STREAM, headers=HEADERS, json=PAYLOAD))[-1][1]["answer"] == "OK"
    status("quota", 2, 0)
    monkeypatch.setattr(settings, "byok_platform_free_daily_quota", -1)
    status("unlimited", None, None)
    assert events(client.post(STREAM, json=PAYLOAD))[0][1]["free_quota_remaining"] is None


@pytest.mark.parametrize("durable", [False, True])
def test_atomic_daily_quota(tmp_path, durable):
    now = 86398

    def store():
        if durable:
            return byok.SqliteFreeQuotaStore(tmp_path / "rate.sqlite", clock=lambda: now)
        return byok.FreeQuotaStore(clock=lambda: now)

    first = store()
    assert first.consume(DEVICE, 3) == 2
    second = store() if durable else first
    assert second.peek_remaining(DEVICE, 3) == 2

    def attempt(i):
        try:
            return (first if i % 2 else second).consume(DEVICE, 3)
        except HTTPException as exc:
            assert exc.status_code == 429 and exc.headers["Retry-After"] == "2"
            return -1

    with ThreadPoolExecutor(8) as pool:
        assert sorted(pool.map(attempt, range(12))) == [-1] * 10 + [0, 1]
    assert first.peek_remaining("other", 3) == 3
    now += 2
    assert first.peek_remaining(DEVICE, 3) == 3
    assert second.consume(DEVICE, 3) == 2


def test_summary_preserves_prompt(upstream):
    config = byok.ByokLlmConfig(CHAT, URLS[CHAT], SECRET, "offline-model")
    upstream.return_value = httpx.Response(200, json={"choices": [{"message": {"content": "摘要"}}]})
    markdown = "![image](example)\n" + "资料" * 2500
    assert parser_service.summarize_with_qwen(markdown, byok_config=config) == "摘要"
    messages = parser_service._build_summary_messages(parser_service.clean_markdown_for_summary(markdown), max_chars=4500)
    check_request(upstream.call_args.args[0], CHAT, messages[0]["content"], messages[1]["content"], 120, 0.2)


@pytest.mark.parametrize('protocol', [CHAT, RESPONSES, ANTHROPIC])
def test_truncated_stream(client, upstream, protocol):
    partial = delta(protocol, 'partial')
    with pytest.raises(gateway.ByokUpstreamError) as exc:
        list(gateway._deltas(sse(partial), protocol))
    assert exc.value.error_code == 'byok_stream_truncated'
    upstream.return_value = sse(partial)
    stream = events(client.post(STREAM, headers={**HEADERS, 'X-LLM-Protocol': protocol}, json=PAYLOAD))
    assert [kind for kind, _ in stream] == ['meta', 'delta', 'error']
    assert stream[-1][1]['code'] == 'byok_stream_truncated'


def test_alternate_stream_terminators():
    assert list(gateway._deltas(sse(delta(CHAT, 'ok'), {'choices': [{'finish_reason': 'stop'}]}), CHAT)) == ['ok']
    assert list(gateway._deltas(sse(delta(RESPONSES, 'ok'), '[DONE]'), RESPONSES)) == ['ok']
    with pytest.raises(gateway.ByokUpstreamError):
        list(gateway._deltas(sse('[DONE]'), ANTHROPIC))


def test_stream_line_limit_applies_before_unterminated_line_assembly():
    response = httpx.Response(200, content=b"data: " + b"x" * (gateway._MAX_SSE_LINE_BYTES + 1))
    with pytest.raises(gateway.ByokUpstreamError) as exc:
        list(gateway._deltas(response, CHAT, max_wire_bytes=2 * gateway._MAX_SSE_LINE_BYTES))
    assert exc.value.error_code == "byok_response_too_large"


def test_non_stream_size_limit_stops_reading(upstream):
    class Oversized(httpx.SyncByteStream):
        def __iter__(self):
            yield b" " * (2 * 1024 * 1024)
            yield b"x"
            pytest.fail("read beyond the byte limit")

    upstream.return_value = httpx.Response(200, stream=Oversized())
    config = byok.ByokLlmConfig(CHAT, URLS[CHAT], SECRET, "offline-model")
    with pytest.raises(gateway.ByokUpstreamError) as exc:
        gateway.complete_text(config, system_prompt="a", user_prompt="b")
    assert exc.value.error_code == "byok_response_too_large" and SECRET not in str(exc.value)
    assert upstream.return_value.is_closed


@pytest.mark.parametrize("protocol,host,model,setting,expected", [
    (CHAT, "dashscope.aliyuncs.com", "alias", False, True),
    (CHAT, "us.dashscope.aliyuncs.com:443", "alias", False, True),
    (CHAT, "qianwenaiapi.com", "alias", False, True),
    (CHAT, "api.qianwenaiapi.com", "alias", False, True),
    (CHAT, "proxy.example", "Qwen3", False, True),
    (CHAT, "notqianwenaiapi.com", "alias", False, False),
    (CHAT, "dashscope.aliyuncs.com.example", "alias", False, False),
    (CHAT, "dashscope.aliyuncs.com", "qwen", True, False),
    (RESPONSES, "dashscope.aliyuncs.com", "qwen", False, False),
    (ANTHROPIC, "qianwenaiapi.com", "qwen", False, False),
])
@pytest.mark.parametrize("stream", [False, True])
def test_thinking_payload(client, upstream, monkeypatch, protocol, host, model, setting, expected, stream):
    if stream:
        monkeypatch.setattr(settings, "qwen_reader_qa_enable_thinking", setting)
        stop = {"type": "message_stop"} if protocol == ANTHROPIC else "[DONE]"
        upstream.return_value = sse(delta(protocol, "answer"), stop)
        headers = {**HEADERS, "X-LLM-Protocol": protocol, "X-LLM-Base-Url": f"https://{host}/v1", "X-LLM-Model": model}
        assert events(client.post(STREAM, headers=headers, json=PAYLOAD))[-1][0] == "done"
    else:
        upstream.return_value = httpx.Response(200, json={
            "choices": [{"message": {"content": "OK"}}], "output_text": "OK",
            "content": [{"type": "text", "text": "OK"}],
        })
        config = byok.ByokLlmConfig(protocol, f"https://{host}/v1", SECRET, model)
        assert gateway.complete_text(config, system_prompt="a", user_prompt="b", enable_thinking=setting) == "OK"
    body = json.loads(upstream.call_args.args[0].content)
    if expected:
        assert body["enable_thinking"] is False
    else:
        assert "enable_thinking" not in body


def test_reader_ping_during_slow_delta(client, upstream, monkeypatch):
    def slow(*args, **kwargs):
        yield "first"
        Event().wait(0.06)
        yield "second"

    monkeypatch.setattr(reader_qa, "_PING_INTERVAL", 0.01)
    monkeypatch.setattr(reader_qa, "stream_reader_question_answer", slow)
    response = client.post(STREAM, headers=HEADERS, json={**PAYLOAD, "qa_tier": "auto"})
    assert response.status_code == 200
    text = response.text
    assert text.index("first") < text.index(": ping\n\n", text.index("first")) < text.index("second")
    assert text.endswith('event: done\ndata: {"answer": "firstsecond"}\n\n')
