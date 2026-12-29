"""Offline tests for Phase C-2 Knowledge Graph engine, API, and Migration 025 SQL."""

from __future__ import annotations

import json
from pathlib import Path
from unittest.mock import patch
from uuid import uuid4

from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api.v1 import knowledge_graph as kg_api
from app.core.byok import ByokLlmConfig
from app.services import knowledge_graph_service as kg_service
from app.services.byok_llm_client import ByokUpstreamError

_DEVICE_A = "11111111-1111-4111-8111-111111111111"
_DEVICE_B = "22222222-2222-4222-8222-222222222222"
_DOC_1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1"
_DOC_2 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2"
_DOC_3 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3"
_MEM_1 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1"
_MEM_2 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2"
_MEM_3 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb3"
_MEM_4 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb4"
_LINK_1 = "cccccccc-cccc-4ccc-8ccc-ccccccccccc1"
_LINK_2 = "cccccccc-cccc-4ccc-8ccc-ccccccccccc2"


class _Result:
    def __init__(self, data):
        self.data = data


class _InMemoryTable:
    def __init__(self, db: _InMemorySupabase, name: str):
        self.db = db
        self.name = name
        self._op = "select"
        self._payload = None
        self._filters: list[tuple[str, str, object]] = []
        self._limit: int | None = None
        self._order: tuple[str, bool] | None = None

    def select(self, _fields="*"):
        self._op = "select"
        return self

    def insert(self, payload):
        self._op = "insert"
        self._payload = payload
        return self

    def upsert(self, payload, *, on_conflict=None):
        self._op = "upsert"
        self._payload = payload
        self._on_conflict = on_conflict
        return self

    def update(self, payload):
        self._op = "update"
        self._payload = payload
        return self

    def delete(self):
        self._op = "delete"
        return self

    def eq(self, col, val):
        self._filters.append(("eq", col, val))
        return self

    def in_(self, col, vals):
        self._filters.append(("in", col, set(vals)))
        return self

    def limit(self, count: int):
        self._limit = count
        return self

    def order(self, col: str, desc: bool = False):
        self._order = (col, desc)
        return self

    def _matches(self, row: dict) -> bool:
        for op, col, val in self._filters:
            if op == "eq" and row.get(col) != val:
                return False
            if op == "in" and row.get(col) not in val:
                return False
        return True

    def _cascade_delete_node(self, device_uuid: str, node_id: str) -> None:
        self.db.tables["knowledge_aliases"] = [
            r for r in self.db.tables["knowledge_aliases"]
            if not (r.get("device_uuid") == device_uuid and r.get("node_id") == node_id)
        ]
        self.db.tables["knowledge_mentions"] = [
            r for r in self.db.tables["knowledge_mentions"]
            if not (r.get("device_uuid") == device_uuid and r.get("node_id") == node_id)
        ]
        removed_edge_ids = {
            r["id"]
            for r in self.db.tables["knowledge_edges"]
            if r.get("device_uuid") == device_uuid
            and (r.get("source_node_id") == node_id or r.get("target_node_id") == node_id)
        }
        self.db.tables["knowledge_edges"] = [
            r for r in self.db.tables["knowledge_edges"] if r["id"] not in removed_edge_ids
        ]
        self.db.tables["knowledge_evidence"] = [
            r for r in self.db.tables["knowledge_evidence"]
            if not (
                r.get("device_uuid") == device_uuid
                and (r.get("node_id") == node_id or r.get("edge_id") in removed_edge_ids)
            )
        ]

    def execute(self):
        self.db.execute_calls += 1
        rows = self.db.tables[self.name]
        if self._op == "insert":
            items = self._payload if isinstance(self._payload, list) else [self._payload]
            inserted = []
            for item in items:
                record = dict(item)
                record.setdefault("id", str(uuid4()))
                rows.append(record)
                inserted.append(dict(record))
            return _Result(inserted)

        if self._op == "upsert":
            items = self._payload if isinstance(self._payload, list) else [self._payload]
            conflict_cols = [c.strip() for c in str(self._on_conflict or "id").split(",") if c.strip()]
            upserted = []
            for item in items:
                record = dict(item)
                record.setdefault("id", str(uuid4()))
                key = tuple(record.get(c) for c in conflict_cols)
                existing = next((r for r in rows if tuple(r.get(c) for c in conflict_cols) == key), None)
                if existing is not None:
                    existing.update(record)
                    upserted.append(dict(existing))
                else:
                    rows.append(record)
                    upserted.append(dict(record))
            return _Result(upserted)

        if self._op == "update":
            updated = []
            for row in rows:
                if self._matches(row):
                    row.update(self._payload)
                    updated.append(dict(row))
            return _Result(updated)

        if self._op == "delete":
            kept = []
            deleted = []
            for row in rows:
                if self._matches(row):
                    deleted.append(dict(row))
                else:
                    kept.append(row)
            self.db.tables[self.name] = kept
            if self.name == "knowledge_nodes":
                for row in deleted:
                    self._cascade_delete_node(row["device_uuid"], row["id"])
            return _Result(deleted)

        selected = [dict(r) for r in rows if self._matches(r)]
        if self._order:
            col, desc = self._order
            selected.sort(key=lambda r: str(r.get(col) or ""), reverse=desc)
        if self._limit is not None:
            selected = selected[: self._limit]
        return _Result(selected)


class _InMemorySupabase:
    def __init__(self, *, documents=None, learning_memories=None, memory_links=None):
        self.execute_calls = 0
        self.tables = {
            "documents": list(documents or []),
            "learning_memories": list(learning_memories or []),
            "memory_links": list(memory_links or []),
            "knowledge_nodes": [],
            "knowledge_aliases": [],
            "knowledge_mentions": [],
            "knowledge_edges": [],
            "knowledge_evidence": [],
        }

    def table(self, name: str):
        if name not in self.tables:
            raise AssertionError(f"Unexpected table: {name}")
        return _InMemoryTable(self, name)


def _sample_docs():
    return [
        {
            "id": _DOC_1,
            "device_uuid": _DEVICE_A,
            "title": "第一篇笔记",
            "raw_content": (
                "# 第一篇笔记\n\n"
                "## 如何平衡离线容灾？\n\n"
                "相比纯云端方案，端云协同依赖离线容灾与分段缓存来保持阅读连续性。\n\n"
                "混合检索结合向量检索和关键词重排。"
            ),
            "parse_status": "ready",
            "created_at": "2026-12-01T00:00:00Z",
        },
        {
            "id": _DOC_2,
            "device_uuid": _DEVICE_A,
            "title": "第二篇调研",
            "raw_content": (
                "# 第二篇调研\n\n"
                "在多文档联想场景中，混合检索与端云协同共同支撑移动端长文阅读体验。"
            ),
            "parse_status": "ready",
            "created_at": "2026-12-02T00:00:00Z",
        },
        {
            "id": _DOC_3,
            "device_uuid": _DEVICE_B,
            "title": "他设备私密文档",
            "raw_content": "端云协同与其他设备的私有数据不应泄露。",
            "parse_status": "ready",
            "created_at": "2026-12-03T00:00:00Z",
        },
    ]


def _make_client():
    app = FastAPI()
    app.include_router(kg_api.router)
    return TestClient(app)


def test_migration_025_sql_invariants():
    sql_path = Path(__file__).resolve().parents[1] / "migrations" / "025_knowledge_graph_tables.sql"
    sql = sql_path.read_text(encoding="utf-8")

    for table in (
        "knowledge_nodes",
        "knowledge_aliases",
        "knowledge_mentions",
        "knowledge_edges",
        "knowledge_evidence",
    ):
        assert f"create table if not exists public.{table}" in sql
        assert f"drop table if exists public.{table};" in sql
        assert f"alter table if exists public.{table} enable row level security;" in sql
        assert sql.count(f"on public.{table} for ") == 4

    assert "(select public.readverse_request_device_uuid())" in sql
    assert "knowledge_edges_no_self_loop" in sql
    assert "references public.documents (device_uuid, id)" in sql
    assert "on delete cascade" in sql


def test_deterministic_sync_relaxes_title_gate_and_builds_typed_edges():
    db = _InMemorySupabase(documents=_sample_docs())
    resp = kg_service.sync_knowledge_graph(db, _DEVICE_A)

    assert resp.persisted is True
    assert resp.synced_docs == 2

    nodes_by_label = {n.label: n for n in resp.overview.nodes}
    # Body-only terms appearing across both docs must be admitted even without title hits.
    assert "混合检索" in nodes_by_label
    assert "端云协同" in nodes_by_label
    assert nodes_by_label["混合检索"].node_type == "method"
    assert nodes_by_label["混合检索"].doc_count == 2
    assert "他设备私密文档" not in nodes_by_label

    # Typed inter-concept edges (e.g. contrasts / depends_on / related) exist.
    rels = {e.relation_type for e in resp.overview.edges}
    assert "describes" in rels
    assert rels & {"contrasts", "depends_on", "related"}

    # Mentions carry real rvp-* paragraph IDs.
    assert db.tables["knowledge_mentions"]
    assert all(m["paragraph_id"].startswith("rvp-") for m in db.tables["knowledge_mentions"])


def test_sync_ingests_learning_memories_and_memory_links():
    db = _InMemorySupabase(
        documents=_sample_docs(),
        learning_memories=[
            {
                "id": _MEM_1,
                "device_uuid": _DEVICE_A,
                "memory_type": "confirmed_term",
                "term_left": "混合检索",
                "term_right": "Hybrid RAG",
                "content": "术语对齐",
                "source_doc_id": _DOC_1,
                "source_anchor_id": "rvp-0001abc",
                "status": "confirmed",
            },
            {
                "id": _MEM_2,
                "device_uuid": _DEVICE_A,
                "memory_type": "note",
                "content": "离线方案在弱网下更可靠",
                "source_doc_id": _DOC_1,
                "source_anchor_id": "rvp-0002def",
                "status": "confirmed",
            },
            {
                "id": _MEM_3,
                "device_uuid": _DEVICE_A,
                "memory_type": "note",
                "content": "纯云端方案实时性更高但离线不可用",
                "source_doc_id": _DOC_2,
                "status": "confirmed",
            },
            {
                "id": _MEM_4,
                "device_uuid": _DEVICE_A,
                "memory_type": "note",
                "content": "已撤销笔记不应进入图谱",
                "status": "revoked",
            },
        ],
        memory_links=[
            {
                "id": _LINK_1,
                "device_uuid": _DEVICE_A,
                "from_memory_id": _MEM_2,
                "to_memory_id": _MEM_3,
                "relation_type": "contradiction",
                "note": "可靠性与实时性的权衡",
                "status": "confirmed",
            },
            {
                "id": _LINK_2,
                "device_uuid": _DEVICE_A,
                "from_memory_id": _MEM_1,
                "to_memory_id": _MEM_2,
                "relation_type": "prerequisite",
                "note": "先理解混合检索",
                "status": "confirmed",
            },
        ],
    )

    resp = kg_service.sync_knowledge_graph(db, _DEVICE_A)
    assert resp.synced_memories == 3
    assert resp.synced_memory_links == 2

    edge_rels = {e.relation_type for e in resp.overview.edges}
    assert "synonym" in edge_rels
    assert "contradiction" in edge_rels
    assert "prerequisite" in edge_rels
    assert resp.overview.stats.conflict_edges >= 1
    assert resp.overview.stats.memory_edges >= 3

    contradiction_edge = next(e for e in resp.overview.edges if e.relation_type == "contradiction")
    assert contradiction_edge.is_conflict is True
    assert contradiction_edge.rationale == "可靠性与实时性的权衡"


def test_revoke_document_preserves_multi_doc_concepts_and_memory_nodes():
    db = _InMemorySupabase(
        documents=_sample_docs(),
        learning_memories=[
            {
                "id": _MEM_1,
                "device_uuid": _DEVICE_A,
                "memory_type": "note",
                "content": "用户保留的独立思考",
                "source_doc_id": _DOC_1,
                "status": "confirmed",
            },
        ],
    )
    kg_service.sync_knowledge_graph(db, _DEVICE_A)
    stats = kg_service.revoke_document_from_knowledge_graph(db, _DEVICE_A, _DOC_1)

    assert stats["deleted_mentions"] > 0
    assert stats["kept_nodes"] > 0

    remaining_nodes = {n["label"]: n for n in db.tables["knowledge_nodes"] if n["device_uuid"] == _DEVICE_A}
    assert "第一篇笔记" not in remaining_nodes
    assert "混合检索" in remaining_nodes
    assert remaining_nodes["混合检索"]["doc_count"] == 1
    assert any(n["canonical_key"] == f"memory:{_MEM_1}" for n in remaining_nodes.values())


def test_revoke_document_batches_round_trips():
    db = _InMemorySupabase(documents=_sample_docs())
    # Seed 16 shared concepts across DOC_1 & DOC_2 plus 6 DOC_1-only concepts.
    shared_ids = []
    orphan_ids = []
    for idx in range(16):
        nid = str(uuid4())
        shared_ids.append(nid)
        db.tables["knowledge_nodes"].append(
            {
                "id": nid,
                "device_uuid": _DEVICE_A,
                "canonical_key": f"concept:shared_{idx}",
                "label": f"Shared {idx}",
                "node_type": "concept",
                "summary": "",
                "source_origin": "deterministic",
                "confidence": 0.9,
                "doc_count": 2,
                "mention_count": 2,
                "metadata": {},
                "created_at": "2026-12-01T00:00:00Z",
            }
        )
        db.tables["knowledge_mentions"].append(
            {"id": str(uuid4()), "device_uuid": _DEVICE_A, "node_id": nid, "doc_id": _DOC_1}
        )
        db.tables["knowledge_mentions"].append(
            {"id": str(uuid4()), "device_uuid": _DEVICE_A, "node_id": nid, "doc_id": _DOC_2}
        )
    for idx in range(6):
        nid = str(uuid4())
        orphan_ids.append(nid)
        db.tables["knowledge_nodes"].append(
            {
                "id": nid,
                "device_uuid": _DEVICE_A,
                "canonical_key": f"concept:orphan_{idx}",
                "label": f"Orphan {idx}",
                "node_type": "concept",
                "summary": "",
                "source_origin": "deterministic",
                "confidence": 0.9,
                "doc_count": 1,
                "mention_count": 1,
                "metadata": {},
                "created_at": "2026-12-01T00:00:00Z",
            }
        )
        db.tables["knowledge_mentions"].append(
            {"id": str(uuid4()), "device_uuid": _DEVICE_A, "node_id": nid, "doc_id": _DOC_1}
        )

    db.execute_calls = 0
    stats = kg_service.revoke_document_from_knowledge_graph(db, _DEVICE_A, _DOC_1)

    assert stats["deleted_mentions"] == 22
    assert stats["pruned_nodes"] == 6
    assert stats["kept_nodes"] == 16
    # O(1) batched queries instead of 4xN per-node round trips (22*4 = 88).
    assert db.execute_calls <= 15

    remaining = {n["id"]: n for n in db.tables["knowledge_nodes"]}
    for oid in orphan_ids:
        assert oid not in remaining
    for sid in shared_ids:
        assert remaining[sid]["doc_count"] == 1
        assert remaining[sid]["mention_count"] == 1


def test_ego_graph_filtering_cap_and_device_isolation():
    from app.core.config import settings

    db = _InMemorySupabase(documents=_sample_docs())
    sync_resp = kg_service.sync_knowledge_graph(db, _DEVICE_A)
    center = next(n for n in sync_resp.overview.nodes if n.label == "端云协同")

    with patch.object(settings, "device_secret_auth_required", False), patch.object(
        kg_api, "get_supabase_client", return_value=db
    ):
        client = _make_client()
        ok = client.get(
            f"/api/v1/knowledge-graph/nodes/{center.id}/ego?max_neighbors=6",
            headers={"X-Device-UUID": _DEVICE_A},
        )
        assert ok.status_code == 200
        ego = ok.json()
        assert ego["center_node"]["id"] == center.id
        assert len(ego["nodes"]) <= 7
        assert ego["evidence_refs"]

        # Another device must get 404 for Device A's node.
        denied = client.get(
            f"/api/v1/knowledge-graph/nodes/{center.id}/ego",
            headers={"X-Device-UUID": _DEVICE_B},
        )
        assert denied.status_code == 404

        # Filter by describes relation only.
        filtered = client.get(
            f"/api/v1/knowledge-graph/nodes/{center.id}/ego?relation_types=describes",
            headers={"X-Device-UUID": _DEVICE_A},
        )
        assert filtered.status_code == 200
        assert all(e["relation_type"] == "describes" for e in filtered.json()["edges"])


def test_byok_enhance_grounds_valid_items_and_drops_ungrounded():
    db = _InMemorySupabase(documents=_sample_docs())
    kg_service.sync_knowledge_graph(db, _DEVICE_A)

    fake_byok = ByokLlmConfig(
        protocol="openai_chat",
        base_url="https://api.example.com/v1",
        api_key="sk-test-fake-key-12345",
        model="gpt-test",
    )

    def _fake_llm(*_args, **_kwargs):
        return json.dumps(
            {
                "nodes": [
                    {
                        "label": "端云协同优于纯云端",
                        "node_type": "claim",
                        "summary": "离线场景下端云协同保持阅读连续性",
                        "evidence_indices": [0],
                    },
                    {
                        "label": "无证据幻觉观点",
                        "node_type": "claim",
                        "summary": "不应落库",
                        "evidence_indices": [],
                    },
                    {
                        "label": "越界索引观点",
                        "node_type": "claim",
                        "summary": "不应落库",
                        "evidence_indices": [99],
                    },
                ],
                "edges": [
                    {
                        "source_label": "端云协同优于纯云端",
                        "target_label": "离线容灾",
                        "relation_type": "supports",
                        "rationale": "段落明确支撑",
                        "evidence_indices": [0],
                    },
                    {
                        "source_label": "无证据幻觉观点",
                        "target_label": "离线容灾",
                        "relation_type": "refutes",
                        "rationale": "应被丢弃",
                        "evidence_indices": [],
                    },
                ],
            },
            ensure_ascii=False,
        )

    res = kg_service.enhance_knowledge_graph_with_byok(
        db,
        _DEVICE_A,
        byok_config=fake_byok,
        llm_complete=_fake_llm,
    )
    assert res.enhanced_by == "llm_byok"
    assert res.added_nodes == 1
    assert res.added_edges == 1
    assert res.dropped_ungrounded == 3
    labels = {n.label for n in res.overview.nodes}
    assert "端云协同优于纯云端" in labels
    assert "无证据幻觉观点" not in labels
    assert "越界索引观点" not in labels

    # Upstream error gracefully falls back.
    def _failing_llm(*_args, **_kwargs):
        raise ByokUpstreamError("byok_rate_limited", "rate limit")

    fallback = kg_service.enhance_knowledge_graph_with_byok(
        db,
        _DEVICE_A,
        byok_config=fake_byok,
        llm_complete=_failing_llm,
    )
    assert fallback.enhanced_by == "deterministic_fallback"
    assert fallback.fallback_reason == "byok_rate_limited"

    # Missing BYOK config gracefully falls back.
    no_key = kg_service.enhance_knowledge_graph_with_byok(db, _DEVICE_A, byok_config=None)
    assert no_key.enhanced_by == "deterministic_fallback"
    assert no_key.fallback_reason == "byok_not_configured"


def test_knowledge_graph_security_headers_no_store():
    import main as app_main
    from app.core.config import settings

    db = _InMemorySupabase(documents=_sample_docs())
    with patch.object(settings, "device_secret_auth_required", False), patch.object(
        kg_api, "get_supabase_client", return_value=db
    ):
        client = TestClient(app_main.app)
        resp = client.get("/api/v1/knowledge-graph/overview", headers={"X-Device-UUID": _DEVICE_A})
        assert resp.status_code == 200
        assert "no-store" in resp.headers.get("cache-control", "").lower()
        assert "private" in resp.headers.get("cache-control", "").lower()


def test_sync_knowledge_graph_batches_round_trips_and_resync_is_read_only():
    docs = []
    for idx in range(6):
        doc_id = f"dddddddd-dddd-4ddd-8ddd-ddddddddddd{idx}"
        docs.append({
            "id": doc_id,
            "device_uuid": _DEVICE_A,
            "title": f"Agent Self-Evolution Paper {idx}",
            "parse_status": "ready",
            "raw_content": (
                f"# Paper {idx}\n\n"
                "Agent skill library and reflective prompt evolution improve memory retrieval.\n\n"
                "Compared with static architectures, Zettelkasten memory evolution supports adaptation.\n\n"
                "Evaluation relies on Pareto frontier search and API synthesis across tasks."
            ),
        })
    memories = [
        {
            "id": _MEM_1,
            "device_uuid": _DEVICE_A,
            "memory_type": "note",
            "source_doc_id": docs[0]["id"],
            "content": "Skill library and prompt evolution reinforce each other.",
            "status": "confirmed",
        },
        {
            "id": _MEM_2,
            "device_uuid": _DEVICE_A,
            "memory_type": "confirmed_term",
            "term_left": "Zettelkasten",
            "term_right": "A-MEM",
            "content": "A-MEM applies Zettelkasten principles.",
            "status": "confirmed",
        },
    ]
    memory_links = [
        {
            "id": _LINK_1,
            "device_uuid": _DEVICE_A,
            "from_memory_id": _MEM_1,
            "to_memory_id": _MEM_2,
            "relation_type": "application",
            "note": "Skill evolves with dynamic memory.",
            "status": "confirmed",
        }
    ]
    db = _InMemorySupabase(documents=docs, learning_memories=memories, memory_links=memory_links)

    ops: list[tuple[str, str]] = []
    orig_table = db.table

    class _CountingTable(_InMemoryTable):
        def execute(self):
            ops.append((self.name, self._op))
            return super().execute()

    def _counting_table(name: str):
        t = _CountingTable(db, name)
        return t

    db.table = _counting_table  # type: ignore[assignment]
    res1 = kg_service.sync_knowledge_graph(db, _DEVICE_A, force=True)
    cold_ops = list(ops)
    assert res1.persisted is True
    assert res1.overview.stats.total_nodes > 6
    assert res1.overview.stats.total_edges > 6
    assert len(cold_ops) <= 30, f"Too many cold sync round-trips: {len(cold_ops)} ({cold_ops})"

    ops.clear()
    res2 = kg_service.sync_knowledge_graph(db, _DEVICE_A, force=True)
    warm_ops = list(ops)
    warm_writes = [item for item in warm_ops if item[1] != "select"]
    assert res2.overview.stats.total_nodes == res1.overview.stats.total_nodes
    assert res2.overview.stats.total_edges == res1.overview.stats.total_edges
    assert len(warm_ops) <= 30
    assert warm_writes == [], f"Idempotent re-sync performed unexpected writes: {warm_writes}"
    db.table = orig_table  # type: ignore[assignment]


def test_hub_node_evidence_is_diverse_and_lists_all_linked_docs():
    docs = []
    for idx in range(10):
        doc_id = f"eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee{idx}"
        docs.append({
            "id": doc_id,
            "device_uuid": _DEVICE_A,
            "title": f"LLM Systems Study {idx}",
            "parse_status": "ready",
            "raw_content": (
                f"# LLM Systems Study {idx}\n\n"
                "LLM reasoning relies on structured memory retrieval.\n\n"
                "LLM evaluation benchmarks compare accuracy and latency.\n\n"
                "LLM prompt optimization improves task generalization.\n\n"
                "LLM agents use skill libraries for reuse."
            ),
        })
    db = _InMemorySupabase(documents=docs)
    res = kg_service.sync_knowledge_graph(db, _DEVICE_A, force=True)
    llm_node = next(n for n in res.overview.nodes if n.label == "LLM")
    ev = kg_service.get_knowledge_node_evidence(db, _DEVICE_A, node_id=llm_node.id)
    assert len(ev.related_doc_ids) == 10
    sampled_docs = {ref.doc_id for ref in ev.evidence_refs}
    assert len(sampled_docs) >= 8, f"Expected cross-doc evidence diversity, got {sampled_docs}"
