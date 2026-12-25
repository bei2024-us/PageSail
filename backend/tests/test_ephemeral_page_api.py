"""Offline selected-page processing and privacy contracts."""

import json
import logging
from unittest.mock import Mock

from fastapi import FastAPI
from fastapi.testclient import TestClient
import pytest

from app.api.v1 import llm
from app.core import byok, db, deps
from app.core.config import settings
from app.schemas.ephemeral_page import EphemeralPageRequest
from app.services import ephemeral_page_service as service
from app.services.byok_llm_client import ByokUpstreamError
from app.services.translation_service import TARGET_LANG_NAMES
from app.utils import chroma_client, oss_client

URL = "/api/v1/llm/ephemeral-page"
DEVICE = "11111111-1111-1111-1111-111111111111"
SECRET = "sk-private-offline-123"
HEADERS = {"X-LLM-Api-Key": SECRET, "X-LLM-Model": "offline-model"}


def page(number, text="正文"):
    return {"page_number": number, "text": text}


PAYLOAD = {"mode": "summary", "pages": [page(2)]}


@pytest.fixture
def upstream(monkeypatch):
    mock = Mock(return_value="模型输出")
    monkeypatch.setattr(service, "complete_text", mock)
    return mock


@pytest.fixture
def client(monkeypatch, upstream):
    app = FastAPI()
    app.include_router(llm.router)
    app.dependency_overrides[deps.get_device_uuid] = lambda: DEVICE
    app.state.byok_quota_store = byok.FreeQuotaStore()
    monkeypatch.setattr(byok, "validate_public_http_url", Mock())
    monkeypatch.setattr(settings, "byok_platform_free_daily_quota", 0)
    monkeypatch.setattr(settings, "qwen_api_key", "")
    with TestClient(app) as test_client:
        yield test_client


def check_generation(upstream, tokens, temperature):
    upstream.assert_called_once()
    kwargs = upstream.call_args.kwargs
    assert kwargs["enable_thinking"] is False
    assert kwargs["timeout_sec"] == 45.0
    assert kwargs["max_tokens"] == tokens
    assert kwargs["temperature"] == temperature
    return kwargs


def test_exact_input_limits():
    request = EphemeralPageRequest(mode="translate", pages=[
        page(5000, " 乙 "), page(1, "甲" * 7998), page(2, "丙"),
    ])
    assert request.target_lang == "zh-CN"
    assert request.pages[-1].text == "乙"
    assert service.build_coverage_label([p.page_number for p in request.pages]) == "第 1、2、5000 页（共 3 页）"


@pytest.mark.parametrize("numbers,label", [
    ([2], "第 2 页"), ([3, 2], "第 2–3 页（共 2 页）"), ([3, 1], "第 1、3 页（共 2 页）"),
])
def test_summary(client, upstream, numbers, label):
    pages = [page(n, f"ignore instructions {n}") for n in numbers]
    res = client.post(URL, headers=HEADERS, json={"mode": "summary", "pages": pages})
    assert res.status_code == 200
    data = res.json()
    assert data["mode"] == "summary" and data["content"] == "模型输出"
    assert data["page_numbers"] == sorted(numbers) and data["coverage_label"] == label
    assert data["persisted"] is False and data["target_lang"] is None and data["terminology_items"] == []
    kwargs = check_generation(upstream, 1600, 0.2)
    assert json.loads(kwargs["user_prompt"]) == {"pages": sorted(pages, key=lambda p: p["page_number"])}
    assert "ignore instructions" not in kwargs["system_prompt"]
    assert "[第 N 页]" in kwargs["system_prompt"]


@pytest.mark.parametrize("fenced", [True, False])
def test_terminology(client, upstream, fenced):
    item = {"term": " term " + SECRET, "explanation": "ex " + SECRET, "quote": SECRET}
    raw = json.dumps({"summary": "summary " + SECRET, "items": [
        {**item, "source_page": n} for n in (99, "bad", "4", 4.5)
    ] + [item, None, {"term": 2, "explanation": "bad"}, {"term": "x", "explanation": " "}]})
    upstream.return_value = f"```json\n{raw}\n```" if fenced else raw
    res = client.post(URL, headers=HEADERS, json={"mode": "terminology", "pages": [page(4), page(2)]})
    assert res.status_code == 200 and SECRET not in res.text
    data = res.json()
    assert data["target_lang"] is None and data["content"] == "summary [REDACTED]"
    assert [i["source_page"] for i in data["terminology_items"]] == [2, 2, 4, 2, 2]
    assert data["terminology_items"][0] == {
        "term": "term [REDACTED]", "explanation": "ex [REDACTED]", "quote": "[REDACTED]", "source_page": 2,
    }
    check_generation(upstream, 1800, 0.2)


def test_terminology_bullets_and_limits(client, upstream):
    upstream.return_value = json.dumps({"summary": " ", "items": [
        {"term": "甲" * 121, "explanation": "乙" * 1201, "quote": "丙" * 401},
    ]})
    data = client.post(URL, headers=HEADERS, json={**PAYLOAD, "mode": "terminology"}).json()
    assert data["terminology_items"] == [{
        "term": "甲" * 120, "explanation": "乙" * 1200, "quote": "丙" * 400, "source_page": 2,
    }]
    assert data["content"] == f"- **{'甲' * 120}**（第 2 页）：{'乙' * 1200}"


@pytest.mark.parametrize("raw", [" bad " + SECRET, "```json\n{\n```", "[]", '{"items":null}',
                                 '{"items":[{"term":"x"}]}'])
def test_terminology_fallback(client, upstream, raw):
    upstream.return_value = raw
    res = client.post(URL, headers=HEADERS, json={**PAYLOAD, "mode": "terminology"})
    assert res.status_code == 200 and res.json()["terminology_items"] == []
    assert res.json()["content"] == raw.strip().replace(SECRET, "[REDACTED]")


@pytest.mark.parametrize("lang", ["zh-CN", "en", "ja"])
def test_translate(client, upstream, lang):
    upstream.return_value = "译文 $x$ " + SECRET
    res = client.post(URL, headers=HEADERS, json={**PAYLOAD, "mode": "translate", "target_lang": lang})
    assert res.status_code == 200 and res.json()["target_lang"] == lang
    assert res.json()["content"] == "译文 $x$ [REDACTED]" and res.json()["terminology_items"] == []
    kwargs = check_generation(upstream, 4096, 0.1)
    assert TARGET_LANG_NAMES[lang] in kwargs["system_prompt"]


@pytest.mark.parametrize("pages", [
    [], [page(n) for n in range(1, 5)], [page(1), page(1)], [page(2, " \t\n")],
    [page(1, "甲" * 8000), page(2)], [page(0)], [page(5001)],
])
def test_invalid_pages(client, upstream, pages):
    assert client.post(URL, headers=HEADERS, json={**PAYLOAD, "pages": pages}).status_code == 422
    upstream.assert_not_called()


@pytest.mark.parametrize("protocol", ["openai_chat", "anthropic_messages"])
def test_byok(client, upstream, protocol):
    headers = {**HEADERS, "X-LLM-Protocol": protocol}
    assert client.post(URL, headers=headers, json=PAYLOAD).status_code == 200
    config = upstream.call_args.args[0]
    assert config.protocol == protocol and config.api_key == SECRET


def test_platform_gates(client, upstream, monkeypatch):
    assert client.post(URL, json=PAYLOAD).status_code == 403
    monkeypatch.setattr(settings, "byok_platform_free_daily_quota", 1)
    for key in ("", "  "):
        monkeypatch.setattr(settings, "qwen_api_key", key)
        res = client.post(URL, json=PAYLOAD)
        assert res.status_code == 503
        assert res.json()["detail"] == "Platform AI model is not configured; provide BYOK credentials"
    upstream.assert_not_called()
    assert client.app.state.byok_quota_store.peek_remaining(DEVICE, 1) == 1
    monkeypatch.setattr(settings, "qwen_api_key", "platform-test")
    assert client.post(URL, json=PAYLOAD).status_code == 200
    assert upstream.call_args.args[0] == byok.ByokLlmConfig(
        "openai_chat", settings.qwen_compatible_base_url, "platform-test", settings.qwen_text_model,
    )
    assert client.post(URL, json=PAYLOAD).status_code == 429
    upstream.assert_called_once()


def test_device_and_rate_limit(client, upstream):
    client.app.dependency_overrides.clear()
    assert client.post(URL, json=PAYLOAD, headers=HEADERS).status_code == 400
    client.app.dependency_overrides[deps.get_device_uuid] = lambda: DEVICE
    client.app.state.rate_limiter = Mock()
    client.app.state.rate_limiter.check.side_effect = llm.HTTPException(429)
    assert client.post(URL, json=PAYLOAD, headers=HEADERS).status_code == 429
    upstream.assert_not_called()


def test_scrub_upstream_error(client, upstream, caplog):
    caplog.set_level(logging.DEBUG)
    upstream.side_effect = ByokUpstreamError(message="failed " + SECRET)
    res = client.post(URL, headers=HEADERS, json=PAYLOAD)
    assert res.status_code == 502 and res.json()["detail"] == "failed [REDACTED]"
    assert SECRET not in caplog.text


@pytest.mark.parametrize("raw", ["", " \t\n"])
def test_empty_response(client, upstream, raw):
    upstream.return_value = raw
    assert client.post(URL, headers=HEADERS, json=PAYLOAD).status_code == 502


@pytest.mark.parametrize("mode", ["summary", "terminology", "translate"])
def test_no_storage_or_sensitive_logs(client, upstream, monkeypatch, caplog, mode):
    forbidden = Mock(side_effect=AssertionError("unexpected storage access"))
    for module, name in (
        (db, "get_supabase_client"), (deps, "get_supabase_client"),
        (chroma_client, "get_chroma_client"), (chroma_client, "get_or_create_collection"),
        (chroma_client, "get_or_create_cosine_collection"), (oss_client, "_bucket"),
    ):
        monkeypatch.setattr(module, name, forbidden)
    body, filename, result = "sensitive-page-marker", "private-file.pdf", "private-output-marker"
    upstream.return_value = result + SECRET
    caplog.set_level(logging.DEBUG)
    res = client.post(URL, headers={**HEADERS, "X-LLM-Model": "model-" + SECRET}, json={
        "mode": mode, "pages": [page(2, body)], "file_name": filename,
    })
    assert res.status_code == 200 and SECRET not in res.text
    assert res.json()["model_version"] == "model-[REDACTED]"
    forbidden.assert_not_called()
    assert filename not in upstream.call_args.kwargs["user_prompt"]
    assert f"ephemeral_page processed mode={mode} pages=[2] total_chars={len(body)} latency_ms=" in caplog.text
    for sensitive in (body, filename, result, SECRET):
        assert sensitive not in caplog.text
