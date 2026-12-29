"""Unit tests for mind_sync_context_service."""

from __future__ import annotations

import json
import threading
import time
from types import SimpleNamespace

import pytest

from app.services.mind_sync_context_service import build_mind_sync_context
from app.services.podcast_llm_adapter import PodcastLlmError, ResolvedPodcastLlm


class _ThreadCheckedTable:
    def __init__(self, owner_thread: int, rows: list[dict] | None = None) -> None:
        self._owner_thread = owner_thread
        self.rows: list[dict] = list(rows or [])

    def _assert_main_thread(self) -> None:
        assert threading.get_ident() == self._owner_thread, "DB client must not be called from worker threads"

    def select(self, *_args, **_kwargs):
        self._assert_main_thread()
        return _Query(self, "select")

    def insert(self, payload):
        self._assert_main_thread()
        return _Query(self, "insert", payload)


class _Query:
    def __init__(self, table: _ThreadCheckedTable, op: str, payload=None) -> None:
        self._table = table
        self._op = op
        self._payload = payload
        self._filters: list[tuple[str, str, object]] = []
        self._limit: int | None = None

    def eq(self, col: str, val: object) -> _Query:
        self._filters.append(("eq", col, val))
        return self

    def in_(self, col: str, vals: list) -> _Query:
        self._filters.append(("in", col, list(vals)))
        return self

    def order(self, *_args, **_kwargs) -> _Query:
        return self

    def limit(self, n: int) -> _Query:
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
        self._table._assert_main_thread()
        if self._op == "select":
            rows = [dict(r) for r in self._table.rows if self._matches(r)]
            if self._limit is not None:
                rows = rows[: self._limit]
            return SimpleNamespace(data=rows)
        if self._op == "insert":
            items = self._payload if isinstance(self._payload, list) else [self._payload]
            out = []
            for item in items:
                row = dict(item)
                self._table.rows.append(row)
                out.append(dict(row))
            return SimpleNamespace(data=out)
        return SimpleNamespace(data=[])


class _ThreadCheckedClient:
    def __init__(self) -> None:
        self._owner_thread = threading.get_ident()
        self.tables: dict[str, _ThreadCheckedTable] = {}

    def table(self, name: str) -> _ThreadCheckedTable:
        assert threading.get_ident() == self._owner_thread, "DB client must stay on calling thread"
        return self.tables.setdefault(name, _ThreadCheckedTable(self._owner_thread))


def test_build_mind_sync_context_combines_digests_kg_and_memories_safely() -> None:
    client = _ThreadCheckedClient()
    dev = "dev-ctx"
    doc1 = {"id": "doc-1", "title": "文档A", "raw_content": "向量检索具有良好语义泛化能力。"}
    doc2 = {"id": "doc-2", "title": "文档B", "raw_content": "BM25 关键词检索在专有名词上更稳健。"}
    doc3 = {"id": "doc-3", "title": "文档C", "raw_content": "混合重排可综合两者优势但会增加延迟。"}

    # Seed doc1 digest cache hit so only doc2 & doc3 invoke LLM concurrently.
    from app.services.document_digest_service import DIGEST_VERSION, compute_document_content_hash

    client.table("document_digests").rows.append(
        {
            "device_uuid": dev,
            "doc_id": "doc-1",
            "content_hash": compute_document_content_hash(doc1["title"], doc1["raw_content"]),
            "digest_version": DIGEST_VERSION,
            "one_liner": "缓存命中的文档A摘要",
            "core_claims": [{"claim": "向量召回泛化好", "paragraph_index": 0}],
            "key_evidence": [],
            "tensions": [],
            "paragraph_refs": [],
            "token_estimate": 30,
            "model_label": "cached-model",
        }
    )

    # Seed KG cross-doc relation.
    client.table("knowledge_mentions").rows.extend(
        [
            {"device_uuid": dev, "node_id": "n1", "doc_id": "doc-1"},
            {"device_uuid": dev, "node_id": "n2", "doc_id": "doc-2"},
        ]
    )
    client.table("knowledge_nodes").rows.extend(
        [
            {"id": "n1", "device_uuid": dev, "label": "向量检索", "node_type": "method"},
            {"id": "n2", "device_uuid": dev, "label": "BM25", "node_type": "method"},
        ]
    )
    client.table("knowledge_edges").rows.append(
        {
            "device_uuid": dev,
            "source_node_id": "n1",
            "target_node_id": "n2",
            "relation_type": "contrasts",
            "confidence": 0.9,
            "rationale": "语义泛化与精确匹配的取舍",
        }
    )

    # Seed confirmed memory + revoked memory (revoked must be ignored).
    client.table("learning_memories").rows.extend(
        [
            {
                "device_uuid": dev,
                "status": "confirmed",
                "memory_type": "note",
                "source_doc_id": "doc-2",
                "content": "术语缩写场景一定要保留关键词检索。",
            },
            {
                "device_uuid": dev,
                "status": "revoked",
                "memory_type": "note",
                "source_doc_id": "doc-2",
                "content": "不应出现的已撤销记忆",
            },
        ]
    )

    llm_threads: list[int] = []
    call_lock = threading.Lock()
    call_count = 0

    def fake_complete(_resolved, *, user_prompt: str, **_kwargs) -> str:
        nonlocal call_count
        time.sleep(0.02)
        with call_lock:
            call_count += 1
            llm_threads.append(threading.get_ident())
        title = json.loads(user_prompt)["title"]
        return json.dumps(
            {
                "one_liner": f"{title}的核心摘要",
                "core_claims": [{"claim": f"{title}论点", "paragraph_index": 0}],
                "key_evidence": [],
                "tensions": [],
            },
            ensure_ascii=False,
        )

    bundle = build_mind_sync_context(
        client=client,
        device_uuid=dev,
        docs=[doc1, doc2, doc3],
        resolved_llm=ResolvedPodcastLlm(byok=None, provider_kind="platform", model_label="qwen-test"),
        complete_fn=fake_complete,
        max_concurrency=3,
    )
    assert bundle.cache_hits == 1
    assert bundle.cache_misses == 2
    assert call_count == 2
    assert [d.doc_id for d in bundle.digests] == ["doc-1", "doc-2", "doc-3"]
    assert bundle.digests[0].cache_hit is True
    assert bundle.digests[1].cache_hit is False
    assert len(bundle.kg_relations) == 1
    assert bundle.kg_relations[0]["cross_doc"] is True
    assert bundle.kg_relations[0]["relation"] == "contrasts"
    assert len(bundle.user_memories) == 1
    assert "不应出现" not in bundle.user_memories[0]["content"]

    packed = bundle.to_prompt_payload(max_chars=6000)
    assert len(json.dumps(packed, ensure_ascii=False, separators=(",", ":"))) <= 6000


def test_build_mind_sync_context_empty_kg_and_budget_cap() -> None:
    client = _ThreadCheckedClient()
    docs = [
        {"id": f"doc-{i}", "title": f"长文{i}", "raw_content": "示例内容。" * 50}
        for i in range(5)
    ]

    def fake_complete(_resolved, *, user_prompt: str, **_kwargs) -> str:
        return json.dumps(
            {
                "one_liner": "超长摘要" * 20,
                "core_claims": [{"claim": "论点" * 40, "paragraph_index": 0}],
                "key_evidence": [{"detail": "证据" * 40, "paragraph_index": 0}],
                "tensions": ["张力" * 30],
            },
            ensure_ascii=False,
        )

    bundle = build_mind_sync_context(
        client=client,
        device_uuid="dev-empty",
        docs=docs,
        resolved_llm=ResolvedPodcastLlm(byok=None, provider_kind="platform", model_label="qwen-test"),
        complete_fn=fake_complete,
    )
    assert bundle.kg_relations == []
    assert bundle.user_memories == []
    packed = bundle.to_prompt_payload(max_chars=800)
    assert len(json.dumps(packed, ensure_ascii=False, separators=(",", ":"))) <= 800


def test_build_mind_sync_context_fails_loud_when_miss_and_no_llm() -> None:
    client = _ThreadCheckedClient()
    with pytest.raises(PodcastLlmError) as exc_info:
        build_mind_sync_context(
            client=client,
            device_uuid="dev-no-llm",
            docs=[{"id": "doc-1", "title": "A", "raw_content": "正文"}],
            resolved_llm=None,
        )
    assert exc_info.value.error_code == "byok_required"
