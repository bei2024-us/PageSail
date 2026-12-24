"""Offline migration 019 API, Chroma lifecycle and feedback tests."""

from datetime import datetime, timezone
from types import SimpleNamespace
from unittest.mock import Mock
from uuid import uuid4

from fastapi import FastAPI
from fastapi.testclient import TestClient
import pytest

from app.api.v1 import memories as api, rag
from app.core.scoped_db import scoped_client
from app.services import memory_rag_service as vectors, object_deletion_service as deletion
from tests.test_source_original_and_dedup import DB, DEVICE, DOC, Query

BASE = "/api/v1/memories"
LINKS = BASE + "/links"
INLINE = "/api/v1/rag/inline"
DELTA = "/api/v1/rag/vector-sync/pull-delta"
TABLE = "learning_memories"
NOTE = {"memory_type": "note", "content": "  reviewed  "}
INDEXED = {**NOTE, "allow_rag_index": True, "source_origin": "ai_verified_note"}


class MemoryQuery(Query):
    def or_(self, expression):
        self.alternatives = [part.split(".eq.") for part in expression.split(",")]
        return self

    def _matches(self, row):
        return super()._matches(row) and (not hasattr(self, "alternatives") or any(
            row.get(key) == value for key, value in self.alternatives))

    def insert(self, payload):
        now = datetime.now(timezone.utc).isoformat()
        return super().insert({"created_at": now, "updated_at": now, **payload})

    def upsert(self, payload, *, on_conflict):
        assert on_conflict == "device_uuid,from_memory_id,to_memory_id,relation_type"
        for row in self._db.tables[self._table]:
            if all(row[key] == payload[key] for key in on_conflict.split(",")):
                return self.update(payload).eq("id", row["id"])
        return self.insert(payload)


class MemoryDB(DB):
    def table(self, name):
        return MemoryQuery(self, name)


class Collection:
    def __init__(self):
        self.rows = {}

    def upsert(self, *, ids, documents, embeddings, metadatas):
        assert embeddings == [[0.1, 0.2]]
        self.rows[ids[0]] = (documents[0], metadatas[0])

    def delete(self, *, ids=None, where=None):
        for key in ids if ids is not None else self.get(where=where)["ids"]:
            self.rows.pop(key, None)

    def get(self, *, where, **kwargs):
        result = {"ids": [], "documents": [], "metadatas": []}
        for key, (text, meta) in self.rows.items():
            if all(condition.items() <= meta.items() for condition in where["$and"]):
                result["ids"].append(key)
                result["documents"].append(text)
                result["metadatas"].append(meta)
        return result

    def query(self, **kwargs):
        result = self.get(**kwargs)
        result["distances"] = [0.01] * len(result["ids"])
        return {key: [values] for key, values in result.items()}


@pytest.fixture
def env(monkeypatch):
    db = MemoryDB({"documents": [dict(id=DOC, device_uuid=DEVICE, parse_status="ready")],
                   TABLE: [], "memory_links": []})
    collection = Collection()
    app = FastAPI()
    app.include_router(api.router)
    app.include_router(rag.router)
    app.dependency_overrides[api.get_device_uuid] = lambda: DEVICE
    app.dependency_overrides[rag.enforce_paid_rate_limit] = lambda: None
    monkeypatch.setattr(api, "get_supabase_client", lambda: db)
    for module in (rag, vectors):
        monkeypatch.setattr(module, "get_or_create_collection", lambda: collection)
        monkeypatch.setattr(module, "embed_texts", Mock(return_value=[[0.1, 0.2]]))
    monkeypatch.setattr(rag.settings, "rag_rerank_enabled", False)
    monkeypatch.setattr(rag.settings, "rag_query_cache_enabled", True)
    rag.clear_inline_rag_cache(DEVICE)
    with TestClient(app) as http:
        yield SimpleNamespace(http=http, db=db, collection=collection, rows=db.tables[TABLE], app=app)
    rag.clear_inline_rag_cache(DEVICE)


def create(env, **changes):
    res = env.http.post(BASE, json={**NOTE, **changes})
    assert res.status_code == 201, res.text
    return res.json()["id"]


def test_memory_crud_and_filters(env):
    http = env.http
    create(env, status="draft")
    mid = create(env, domain="ML", source_doc_id=DOC, source_anchor_id="p1")
    filters = dict(memory_type="note", domain="ML", source_doc_id=DOC, status="confirmed", allow_rag_index=False)
    rows = http.get(BASE, params=filters).json()
    assert [r["id"] for r in rows] == [mid]
    assert rows[0]["source_provenance"] == {} and rows[0]["content"] == "reviewed"
    assert http.get(BASE, params={"limit": 201}).status_code == 422
    url = BASE + "/" + mid
    assert http.patch(url, json={"content": " "}).status_code == 400
    assert http.patch(url, json={"allow_rag_index": True}).status_code == 200
    key = vectors.memory_vector_id(mid)
    meta = env.collection.rows[key][1]
    assert meta["doc_id"] == DOC and meta["stable_paragraph_id"] == "p1"
    row = http.patch(url, json={"clear_source_doc_id": True}).json()
    assert row["source_doc_id"] is None and env.collection.rows[key][1]["doc_id"] == "memory:" + mid
    assert http.get(BASE, params={"limit": 1}).json() == [row]
    assert http.delete(url).json() == {"memory_id": mid, "deleted": True}
    assert not env.collection.rows and http.delete(url).status_code == 404


def test_link_upsert_filters_and_device_boundaries(env):
    http = env.http
    a, b = create(env), create(env)
    edge = dict(from_memory_id=a, to_memory_id=b, relation_type="synonym")
    assert http.post(LINKS, json={**edge, "to_memory_id": a}).status_code == 400
    res = http.post(LINKS, json=edge)
    assert res.status_code == 201
    lid = res.json()["id"]
    row = http.post(LINKS, json={**edge, "note": "why", "status": "revoked"}).json()
    assert row["id"] == lid and row["note"] == "why"
    for mid in (a, b):
        assert http.get(LINKS, params={"memory_id": mid}).json() == [row]
    assert http.get(LINKS, params={"status": "confirmed"}).json() == []
    other = str(uuid4())
    env.app.dependency_overrides[api.get_device_uuid] = lambda: other
    own = create(env)
    assert http.get(BASE, params={"source_doc_id": DOC}).status_code == 404
    assert http.post(BASE, json={**NOTE, "source_doc_id": DOC}).status_code == 404
    assert http.patch(BASE + "/" + own, json={"source_doc_id": DOC}).status_code == 404
    assert http.patch(BASE + "/" + a, json=NOTE).status_code == 404
    assert http.delete(BASE + "/" + a).status_code == 404
    assert http.get(LINKS).json() == [] and len(http.get(BASE).json()) == 1
    assert http.get(LINKS, params={"memory_id": a}).status_code == 404
    for key in ("from_memory_id", "to_memory_id"):
        assert http.post(LINKS, json={**edge, key: own}).status_code == 404
    assert http.delete(LINKS + "/" + lid).status_code == 404
    env.app.dependency_overrides[api.get_device_uuid] = lambda: DEVICE
    assert http.delete(LINKS + "/" + lid).json() == {"link_id": lid, "deleted": True}
    assert http.get(LINKS).json() == []
    env.db.tables["documents"][0]["parse_status"] = "deleting"
    assert http.post(BASE, json={**NOTE, "source_doc_id": DOC}).status_code == 404


def test_standalone_feedback_origin_and_cache(env):
    http = env.http
    query = {"current_text": "review"}
    assert http.post(INLINE, json=query).json()["hits"] == []
    mid = create(env, **{**INDEXED, "memory_type": "excerpt"}, source_unarchived=True,
                 source_provenance={"fileName": "Slides", "section": "Intro"})
    key = "learning_memory_" + mid
    text, meta = env.collection.rows[key]
    assert text == "reviewed\nSlides\nIntro" and meta["section_title"] == "Slides"
    assert meta["doc_id"] == "memory:" + mid and meta["stable_paragraph_id"] == "mem-" + mid
    hit, = http.post(INLINE, json=query).json()["hits"]
    chunk, = http.post(DELTA, json={}).json()["chunks"]
    for result in (hit, chunk):
        assert result["chunk_id"] == key and result["source_origin"] == "ai_verified_note"
        assert result["chunk_strategy"] == "atomic_memory" and result["content_type"] == "learning_memory"
    assert http.post(INLINE, json=query).json()["trace"]["cache_hit"]
    revoked = http.patch(BASE + "/" + mid, json={"status": "revoked"}).json()
    assert revoked["allow_rag_index"] is False and not env.collection.rows
    assert http.post(INLINE, json=query).json()["hits"] == []
    assert http.post(DELTA, json={}).json()["chunks"] == []


@pytest.mark.parametrize("status", ["draft", "revoked"])
def test_gate_and_local_id_replay(env, status):
    invalid = {**INDEXED, "status": status}
    assert env.http.post(BASE, json=invalid).status_code == 400
    mid = create(env, **INDEXED, client_local_id=" local ")
    assert env.http.patch(BASE + "/" + mid, json=invalid).status_code == 400
    assert env.collection.rows
    assert create(env, client_local_id="local", status=status, content="updated") == mid
    assert len(env.rows) == 1 and env.rows[0]["content"] == "updated" and not env.collection.rows
    assert env.http.patch(BASE + "/" + mid, json={"allow_rag_index": True}).status_code == 400


def test_term_validation_and_index(env):
    term = dict(memory_type="confirmed_term", domain=" ML ", allow_rag_index=True)
    for left, right in [(" ", "AI"), ("AI", ""), (" Straße ", "STRASSE")]:
        assert env.http.post(BASE, json=dict(term, term_left=left, term_right=right)).status_code == 400
    response = env.http.post(BASE, json=dict(term, term_left=" AI ", term_right="人工智能"))
    assert response.status_code == 201
    (text, meta), = env.collection.rows.values()
    assert text == "术语对应：AI = 人工智能\n领域：ML" and meta["section_title"] == "AI = 人工智能"
    assert env.http.post(BASE, json={**NOTE, "source_origin": "ai_draft"}).status_code == 422
    assert env.http.post(BASE, json={**NOTE, "content": "x" * 10001}).status_code == 422


@pytest.mark.parametrize("stage", ["embed", "upsert"])
@pytest.mark.parametrize("change", ["edit", "revoke", "failure", "edit_then_fail"])
def test_revision_during_index(env, monkeypatch, stage, change):
    mid = create(env, **INDEXED)
    target, method = (api, "embed_memory") if stage == "embed" else (env.collection, "upsert")
    original = getattr(target, method)

    def race(*args, **kwargs):
        if change == "revoke":
            env.rows[0].update(status="revoked", allow_rag_index=False)
        if change.startswith("edit"):
            env.rows[0].update(content="newer", updated_at="2030-01-01T00:00:00Z")
        if change.endswith("fail") or change == "failure":
            raise RuntimeError("offline failure")
        return original(*args, **kwargs)

    monkeypatch.setattr(target, method, race)
    res = env.http.patch(BASE + "/" + mid, json={"content": "stale"})
    assert res.status_code == (503 if change == "failure" else 409)
    if change.startswith("edit"):
        assert env.rows[0]["allow_rag_index"] and env.rows[0]["content"] == "newer"
        assert all(text != "stale" for text, _ in env.collection.rows.values())
    else:
        assert not env.rows[0]["allow_rag_index"] and not env.collection.rows


def test_late_cleanup_preserves_newer_vector(env, monkeypatch):
    original = env.collection.upsert

    def newer_write(**kwargs):
        original(**kwargs)
        env.rows[0].update(content="newer", updated_at="2030-01-01T00:00:00Z")
        original(**{**kwargs, "documents": ["newer"],
                    "metadatas": [{**kwargs["metadatas"][0], "memory_write_id": "newer"}]})

    monkeypatch.setattr(env.collection, "upsert", newer_write)
    assert env.http.post(BASE, json=INDEXED).status_code == 409
    assert list(env.collection.rows.values())[0][0] == "newer"


@pytest.mark.parametrize("replay", [True, False])
def test_optimistic_lock(env, monkeypatch, replay):
    mid = create(env, client_local_id="same")
    update = MemoryQuery.update

    def conflict(query, payload):
        env.rows[0].update(content="newer", updated_at="2030-01-01T00:00:00Z")
        return update(query, payload)

    monkeypatch.setattr(MemoryQuery, "update", conflict)
    res = (env.http.post(BASE, json={**INDEXED, "client_local_id": "same"}) if replay else
           env.http.patch(BASE + "/" + mid, json=INDEXED))
    assert res.status_code == 409 and env.rows[0]["content"] == "newer" and not env.collection.rows


@pytest.mark.parametrize("action", ["delete", "revoke", "reauthorize", "bad_key", "index_failure"])
def test_deletion_compensation(env, monkeypatch, action):
    mid = create(env, **INDEXED)
    url = BASE + "/" + mid
    client = scoped_client(env.db, DEVICE)
    with monkeypatch.context() as patch:
        patch.setattr(env.collection, "delete", Mock(side_effect=RuntimeError("offline")))
        if action == "delete":
            assert env.http.delete(url).status_code == 200
        elif action == "index_failure":
            patch.setattr(vectors, "embed_texts", lambda texts: [[]])
            assert env.http.patch(url, json=NOTE).status_code == 503
        else:
            assert env.http.patch(url, json={"status": "revoked"}).status_code == 200
        task, = env.db.tables["pending_object_deletions"]
        assert task["source_type"] == "learning_memory_vector" and task["source_id"] == mid
        assert task["allowed_prefix"] == "learning_memory_" and task["object_key"] == "learning_memory_" + mid
        assert deletion.retry_pending_object_deletions(client=client, device_uuid=DEVICE)["failed"] == 1
        assert task["attempt_count"] == 1 and task["status"] == "pending"
    if action == "reauthorize":
        assert env.http.patch(url, json={**INDEXED, "status": "confirmed"}).status_code == 200
    if action == "bad_key":
        task["object_key"] += "wrong"
    result = deletion.retry_pending_object_deletions(client=client, device_uuid=DEVICE)
    if action in ("reauthorize", "bad_key"):
        assert result["skipped"] == 1 and task["status"] == "skipped" and env.collection.rows
    else:
        assert result["deleted"] == 1 and task["status"] == "done" and not env.collection.rows
