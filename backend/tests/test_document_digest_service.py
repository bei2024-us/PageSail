"""Unit tests for podcast_llm_adapter and document_digest_service."""

from __future__ import annotations

import json
from types import SimpleNamespace
from unittest.mock import patch

import pytest
from fastapi import FastAPI, Request
from fastapi.testclient import TestClient

from app.core.byok import ByokLlmConfig
from app.services.byok_llm_client import ByokUpstreamError
from app.services.document_digest_service import (
    MAX_COMPRESSED_CHARS,
    compress_document_for_digest,
    compute_document_content_hash,
    get_or_create_document_digest,
)
from app.services.podcast_llm_adapter import (
    PodcastLlmError,
    ResolvedPodcastLlm,
    complete_podcast_llm_text,
    extract_json_object,
    resolve_podcast_llm_for_request,
    resolve_podcast_llm_optional,
)


class _FakeQuery:
    def __init__(self, table: _FakeTable, op: str, payload=None) -> None:
        self._table = table
        self._op = op
        self._payload = payload
        self._filters: list[tuple[str, str, object]] = []
        self._limit: int | None = None

    def eq(self, col: str, val: object) -> _FakeQuery:
        self._filters.append(("eq", col, val))
        return self

    def in_(self, col: str, vals: list) -> _FakeQuery:
        self._filters.append(("in", col, list(vals)))
        return self

    def order(self, *_args, **_kwargs) -> _FakeQuery:
        return self

    def limit(self, n: int) -> _FakeQuery:
        self._limit = n
        return self

    def _matches(self, row: dict) -> bool:
        for op, col, val in self._filters:
            if op == "eq" and row.get(col) != val:
                return False
            if op == "in" and row.get(col) not in val:
                return False
        return True

    def execute(self):
        if self._op == "select":
            rows = [dict(r) for r in self._table.rows if self._matches(r)]
            if self._limit is not None:
                rows = rows[: self._limit]
            return SimpleNamespace(data=rows)
        if self._op == "insert":
            items = self._payload if isinstance(self._payload, list) else [self._payload]
            inserted = []
            for item in items:
                row = dict(item)
                key = (
                    row.get("device_uuid"),
                    row.get("doc_id"),
                    row.get("content_hash"),
                    row.get("digest_version"),
                )
                for existing in self._table.rows:
                    existing_key = (
                        existing.get("device_uuid"),
                        existing.get("doc_id"),
                        existing.get("content_hash"),
                        existing.get("digest_version"),
                    )
                    if existing_key == key:
                        raise RuntimeError("23505 duplicate key value violates unique constraint document_digests_device_doc_hash_ver_unique")
                self._table.rows.append(row)
                inserted.append(dict(row))
            return SimpleNamespace(data=inserted)
        if self._op == "delete":
            kept = [r for r in self._table.rows if not self._matches(r)]
            deleted = [r for r in self._table.rows if self._matches(r)]
            self._table.rows[:] = kept
            return SimpleNamespace(data=deleted)
        return SimpleNamespace(data=[])


class _FakeTable:
    def __init__(self, rows: list[dict] | None = None) -> None:
        self.rows: list[dict] = list(rows or [])

    def select(self, *_args, **_kwargs) -> _FakeQuery:
        return _FakeQuery(self, "select")

    def insert(self, payload) -> _FakeQuery:
        return _FakeQuery(self, "insert", payload)

    def delete(self) -> _FakeQuery:
        return _FakeQuery(self, "delete")


class _FakeClient:
    def __init__(self) -> None:
        self.tables: dict[str, _FakeTable] = {}

    def table(self, name: str) -> _FakeTable:
        return self.tables.setdefault(name, _FakeTable())


def _sample_llm(kind: str = "platform") -> ResolvedPodcastLlm:
    if kind == "byok":
        return ResolvedPodcastLlm(
            byok=ByokLlmConfig(
                protocol="openai_chat",
                base_url="https://api.example.com/v1",
                api_key="sk-test-byok-key-123456",
                model="gpt-test",
            ),
            provider_kind="byok",
            model_label="gpt-test",
        )
    return ResolvedPodcastLlm(byok=None, provider_kind="platform", model_label="qwen-test")


def test_long_document_compression_respects_budget_and_preserves_anchors() -> None:
    sections = []
    for i in range(40):
        sections.append(f"## 第 {i + 1} 节 核心论点\n\n" + ("这是一段很长的实验分析内容，用于测试预压缩预算控制与锚点映射。" * 25))
    raw_content = "\n\n".join(sections)
    assert len(raw_content) > 30_000

    blocks, all_paragraphs = compress_document_for_digest("doc-1", "超长测试文档", raw_content)
    assert blocks
    assert all_paragraphs
    total_text_and_heading = sum(len(b["text"]) + len(b.get("heading", "")) for b in blocks)
    assert total_text_and_heading <= MAX_COMPRESSED_CHARS

    by_idx = {p.index: p.paragraph_id for p in all_paragraphs}
    for block in blocks:
        assert block["paragraph_index"] in by_idx
        assert block["paragraph_id"] == by_idx[block["paragraph_index"]]


def test_digest_cache_hit_skips_llm_and_content_change_invalidates() -> None:
    client = _FakeClient()
    doc = {
        "id": "doc-1",
        "title": "混合检索实践",
        "raw_content": "# 混合检索实践\n\n向量召回擅长语义相似匹配。\n\n关键词检索擅长精确术语匹配，两者结合需要 RRF 融合。",
    }
    calls = 0

    def fake_complete(_resolved, **_kwargs) -> str:
        nonlocal calls
        calls += 1
        return json.dumps(
            {
                "one_liner": "混合检索通过融合向量与关键词召回提升准确率。",
                "core_claims": [{"claim": "RRF 可平衡双路召回分数。", "paragraph_index": 0}],
                "key_evidence": [{"detail": "精确术语依赖关键词召回。", "paragraph_index": 1}],
                "tensions": ["融合权重需要根据查询类型调整。"],
            },
            ensure_ascii=False,
        )

    first = get_or_create_document_digest(
        client=client,
        device_uuid="dev-1",
        doc=doc,
        resolved_llm=_sample_llm(),
        complete_fn=fake_complete,
    )
    assert first.cache_hit is False
    assert calls == 1
    assert first.one_liner == "混合检索通过融合向量与关键词召回提升准确率。"
    assert first.paragraph_refs

    second = get_or_create_document_digest(
        client=client,
        device_uuid="dev-1",
        doc=doc,
        resolved_llm=None,  # Even with no LLM, cache hit must succeed with 0 calls.
        complete_fn=fake_complete,
    )
    assert second.cache_hit is True
    assert second.content_hash == first.content_hash
    assert calls == 1

    updated_doc = {**doc, "raw_content": doc["raw_content"] + "\n\n新增重排阶段可进一步降低误召回。"}
    assert compute_document_content_hash(updated_doc["title"], updated_doc["raw_content"]) != first.content_hash
    third = get_or_create_document_digest(
        client=client,
        device_uuid="dev-1",
        doc=updated_doc,
        resolved_llm=_sample_llm(),
        complete_fn=fake_complete,
    )
    assert third.cache_hit is False
    assert calls == 2


def test_digest_fails_loud_without_llm_no_deterministic_fallback() -> None:
    client = _FakeClient()
    doc = {"id": "doc-1", "title": "测试", "raw_content": "正文内容。"}
    with pytest.raises(PodcastLlmError) as exc_info:
        get_or_create_document_digest(
            client=client,
            device_uuid="dev-1",
            doc=doc,
            resolved_llm=None,
        )
    assert exc_info.value.error_code == "byok_required"
    assert exc_info.value.status_code == 403
    assert client.table("document_digests").rows == []


def test_digest_retries_once_on_invalid_json_and_drops_hallucinated_indices() -> None:
    client = _FakeClient()
    doc = {"id": "doc-1", "title": "测试文章", "raw_content": "第一段内容。\n\n第二段内容。"}
    attempts = 0

    def flaky_complete(_resolved, **_kwargs) -> str:
        nonlocal attempts
        attempts += 1
        if attempts == 1:
            return "not-json-at-all"
        return """```json
        {
          "one_liner": "主旨说明",
          "core_claims": [
            {"claim": "合法论点", "paragraph_index": 0},
            {"claim": "越界引用论点", "paragraph_index": 999}
          ],
          "key_evidence": [{"detail": "关键依据", "paragraph_index": 99}],
          "tensions": ["边界争议"]
        }
        ```"""

    digest = get_or_create_document_digest(
        client=client,
        device_uuid="dev-1",
        doc=doc,
        resolved_llm=_sample_llm(),
        complete_fn=flaky_complete,
    )
    assert attempts == 2
    assert digest.core_claims[0]["paragraph_index"] == 0
    assert "paragraph_index" not in digest.core_claims[1]
    assert "paragraph_index" not in digest.key_evidence[0]
    assert all(ref["paragraph_index"] in {0, 1} for ref in digest.paragraph_refs)


def test_digest_persistent_invalid_json_raises_fail_loud_error() -> None:
    client = _FakeClient()
    doc = {"id": "doc-1", "title": "测试文章", "raw_content": "第一段内容。"}
    attempts = 0

    def always_bad(_resolved, **_kwargs) -> str:
        nonlocal attempts
        attempts += 1
        return "broken output"

    with pytest.raises(PodcastLlmError) as exc_info:
        get_or_create_document_digest(
            client=client,
            device_uuid="dev-1",
            doc=doc,
            resolved_llm=_sample_llm(),
            complete_fn=always_bad,
        )
    assert attempts == 2
    assert exc_info.value.error_code == "llm_invalid_output"


def test_podcast_llm_adapter_routing_and_secret_redaction() -> None:
    app = FastAPI()

    @app.get("/resolve")
    def _resolve(request: Request):
        resolved = resolve_podcast_llm_for_request(request, "dev-1")
        return {"provider": resolved.provider_kind, "model": resolved.model_label}

    @app.get("/resolve-opt")
    def _resolve_opt(request: Request):
        resolved = resolve_podcast_llm_optional(request, "dev-1")
        return {"present": resolved is not None}

    tc = TestClient(app)

    # 1. Quota == 0 and no BYOK -> 403 byok_required (optional returns None).
    with patch("app.core.byok.settings") as mock_byok_settings:
        mock_byok_settings.byok_platform_free_daily_quota = 0
        mock_byok_settings.qwen_api_key = "sk-platform-secret-abc123"
        with pytest.raises(PodcastLlmError) as exc_info:
            resolve_podcast_llm_for_request(
                SimpleNamespace(headers={}, app=SimpleNamespace(state=SimpleNamespace())),  # type: ignore[arg-type]
                "dev-1",
            )
        assert exc_info.value.error_code == "byok_required"
        assert tc.get("/resolve-opt").json() == {"present": False}

    # 2. BYOK preferred over platform fallback.
    with (
        patch("app.core.byok.settings") as mock_byok_settings,
        patch("app.core.byok.validate_public_http_url"),
    ):
        mock_byok_settings.byok_platform_free_daily_quota = -1
        mock_byok_settings.qwen_api_key = "sk-platform-secret-abc123"
        mock_byok_settings.qwen_text_model = "qwen-platform"
        resp = tc.get(
            "/resolve",
            headers={
                "X-LLM-Api-Key": "sk-user-byok-key-987654",
                "X-LLM-Model": "custom-model",
                "X-LLM-Base-Url": "https://api.openai.com/v1",
            },
        )
        assert resp.status_code == 200
        assert resp.json() == {"provider": "byok", "model": "custom-model"}

    # 3. Platform fallback used when quota == -1 and no BYOK header.
    with (
        patch("app.core.byok.settings") as mock_byok_settings,
        patch("app.services.podcast_llm_adapter.settings") as mock_adapter_settings,
    ):
        mock_byok_settings.byok_platform_free_daily_quota = -1
        mock_byok_settings.qwen_api_key = "sk-platform-secret-abc123"
        mock_adapter_settings.qwen_text_model = "qwen3.7-max"
        resp = tc.get("/resolve")
        assert resp.status_code == 200
        assert resp.json() == {"provider": "platform", "model": "qwen3.7-max"}

    # 4. Upstream error message never leaks secret key.
    def failing_complete(config, **_kwargs):
        raise ByokUpstreamError("byok_upstream_error", f"bad key {config.api_key}")

    with pytest.raises(PodcastLlmError) as exc_info:
        complete_podcast_llm_text(
            _sample_llm("byok"),
            system_prompt="sys",
            user_prompt="usr",
            byok_complete_fn=failing_complete,
        )
    assert "sk-test-byok-key-123456" not in exc_info.value.user_message
    assert "[REDACTED]" in exc_info.value.user_message


def test_extract_json_object_handles_fenced_and_wrapped_text() -> None:
    assert extract_json_object('```json\n{"a": 1}\n```') == {"a": 1}
    assert extract_json_object('前缀说明 {"b": "ok"} 尾注') == {"b": "ok"}
    assert extract_json_object("no json") is None
