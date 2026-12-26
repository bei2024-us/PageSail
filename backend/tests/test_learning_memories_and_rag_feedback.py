"""Offline migration 019 API, Chroma lifecycle and feedback tests."""

from concurrent.futures import ThreadPoolExecutor
from threading import Event
from datetime import datetime, timezone
from types import SimpleNamespace
from unittest.mock import Mock
from uuid import uuid4

from fastapi import FastAPI
from fastapi.testclient import TestClient
import pytest

from app.api.v1 import memories as api, rag
from app.services import reader_qa_service as qa, vectorizer_service as vectorizer
from app.schemas.reader_qa import ReaderQaRequest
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

    def get(self, *, where=None, ids=None, **kwargs):
        result = {"ids": [], "documents": [], "metadatas": []}
        for key, (text, meta) in self.rows.items():
            if ids is not None and key not in ids:
                continue
            if not where or all(condition.items() <= meta.items() for condition in where.get("$and", [where])):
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
    monkeypatch.setattr(vectors, "get_supabase_client", lambda: db)
    monkeypatch.setattr(qa, "get_or_create_collection", lambda: collection)
    for module in (rag, vectors):
        monkeypatch.setattr(module, "get_or_create_collection", lambda: collection)
        monkeypatch.setattr(module, "embed_texts", Mock(return_value=[[0.1, 0.2]]))
    monkeypatch.setattr(rag, "get_authorized_ready_doc_ids",
                        lambda _device, doc_ids: set(doc_ids))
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
    assert env.http.post(BASE, json={**NOTE, "source_origin": "original_doc"}).status_code == 422
    assert env.http.post(BASE, json={**NOTE, "content": "x" * 10001}).status_code == 422


def test_revoked_handwritten_card_is_filtered_from_inline_cache_delta_and_reader_qa(env, monkeypatch):
    card_id = str(uuid4())
    env.db.tables["handwritten_index_cards"] = [{
        "id": card_id,
        "device_uuid": DEVICE,
        "confirmed": True,
        "allow_rag_index": True,
    }]
    env.collection.rows["handwritten"] = (
        "reviewed handwritten card",
        {
            "device_uuid": DEVICE,
            "doc_id": DOC,
            "card_id": card_id,
            "content_type": "handwritten_index_card",
            "source_origin": "ai_verified_note",
            "rag_status": "ready",
            "section_title": "Card",
        },
    )
    monkeypatch.setattr(rag, "get_supabase_client", lambda: env.db)
    monkeypatch.setattr(qa, "get_supabase_client", lambda: env.db)
    query = {"current_text": "reviewed", "top_k": 3}
    first = env.http.post(INLINE, json=query).json()
    assert [hit["chunk_id"] for hit in first["hits"]] == ["handwritten"]
    assert env.http.post(INLINE, json=query).json()["trace"]["cache_hit"]

    env.db.tables["handwritten_index_cards"][0].update(confirmed=False, allow_rag_index=False)
    assert env.http.post(INLINE, json=query).json()["hits"] == []
    assert env.http.post(DELTA, json={}).json()["chunks"] == []

    payload = ReaderQaRequest(
        question="这张卡写了什么？",
        current_doc_id=DOC,
        current_paragraph_id="p1",
        current_paragraph_text="当前段落",
        rag_hits=[{
            "doc_id": DOC,
            "content": "客户端伪造内容",
            "chunk_id": "handwritten",
            "rag_hit_source": "cloud",
        }],
    )
    context = qa.build_reader_qa_context(client=env.db, device_uuid=DEVICE, payload=payload)
    assert not context.used_rag
    assert "reviewed handwritten card" not in context.user_prompt
    assert qa._retrieve_scoped_qa_candidates(
        device_uuid=DEVICE,
        question="reviewed",
        paragraph_text="reviewed",
        allowed_doc_ids=None,
        existing_chunk_ids=set(),
        limit=10,
    ) == []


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


def qa_ids():
    return {hit.chunk_id for hit in qa._retrieve_scoped_qa_candidates(
        device_uuid=DEVICE, question="reviewed", paragraph_text="reviewed", allowed_doc_ids=None,
        existing_chunk_ids=set(), limit=10,
    )}


@pytest.mark.parametrize("change", ["delete", "revoke", "db_error", "stale", "foreign", "disabled"])
def test_authorization_at_read_time(env, monkeypatch, change):
    mid = create(env, **INDEXED, source_doc_id=DOC)
    key = vectors.memory_vector_id(mid)
    env.collection.rows["doc"] = ("reviewed paper", dict(device_uuid=DEVICE, doc_id=DOC, rag_status="ready"))
    query = {"current_text": "reviewed"}
    before = env.http.post(DELTA, json={}).json()
    assert before["total_vectors"] == 2
    assert qa_ids() == {key, "doc"}
    assert {h["chunk_id"] for h in env.http.post(INLINE, json=query).json()["hits"]} == {key, "doc"}
    monkeypatch.setattr(env.collection, "delete", Mock(side_effect=RuntimeError("offline")))
    if change == "delete":
        assert env.http.delete(f"{BASE}/{mid}").status_code == 200
    elif change == "revoke":
        assert env.http.patch(f"{BASE}/{mid}", json={"status": "revoked"}).status_code == 200
    elif change == "db_error":
        monkeypatch.setattr(vectors, "get_supabase_client", Mock(side_effect=RuntimeError("offline")))
    elif change == "foreign":
        env.rows[0]["device_uuid"] = str(uuid4())
    elif change == "disabled":
        env.rows[0]["allow_rag_index"] = False
    else:
        env.rows[0]["updated_at"] = "2030-01-01T00:00:00Z"
    assert key in env.collection.rows
    assert [h["chunk_id"] for h in env.http.post(INLINE, json=query).json()["hits"]] == ["doc"]
    delta = env.http.post(DELTA, json={"last_version": before["server_version"]}).json()
    assert delta["total_vectors"] == 1 and [c["chunk_id"] for c in delta["chunks"]] == ["doc"]
    assert qa_ids() == {"doc"}


def test_inline_memory_has_separate_document_limit(env, monkeypatch):
    monkeypatch.setattr(rag.settings, "rag_max_per_doc", 2)
    for index in range(3):
        env.collection.rows[f"doc{index}"] = ("reviewed paper", dict(
            device_uuid=DEVICE, doc_id=DOC, rag_status="ready", content_type="original_doc"))
    mid = create(env, **INDEXED, source_doc_id=DOC)
    key = vectors.memory_vector_id(mid)

    # Return unfiltered candidates to exercise the API's own scope checks.
    query_all = env.collection.query
    monkeypatch.setattr(env.collection, "query", lambda **kwargs: query_all())

    def hits(limit, scope=DOC):
        query = {"current_text": "reviewed", "top_k": limit, "scope_doc_ids": [scope]}
        return [hit["chunk_id"] for hit in env.http.post(INLINE, json=query).json()["hits"]]

    assert hits(3) == ["doc0", "doc1", key]
    assert hits(2) == ["doc0", "doc1"]
    assert hits(3, str(uuid4())) == []
    other = create(env, **INDEXED, source_doc_id=DOC)
    assert hits(4) == ["doc0", "doc1", key]
    assert env.http.patch(f"{BASE}/{other}", json={"status": "revoked"}).status_code == 200
    monkeypatch.setattr(env.collection, "delete", Mock(side_effect=RuntimeError("offline")))
    assert env.http.patch(f"{BASE}/{mid}", json={"status": "revoked"}).status_code == 200
    assert key in env.collection.rows and hits(3) == ["doc0", "doc1"]


def test_legacy_and_normalized_revisions_and_synthetic_titles(env, monkeypatch):
    lookup = Mock(return_value=env.db)
    monkeypatch.setattr(vectors, "get_supabase_client", lookup)
    assert vectors.authorized_memory_ids_for_metadatas(DEVICE, [{"content_type": "text"}]) == set()
    lookup.assert_not_called()
    mid = create(env, **INDEXED)
    meta = env.collection.rows[vectors.memory_vector_id(mid)][1]
    assert meta.pop("memory_updated_at") == env.rows[0]["updated_at"]
    assert vectors.authorized_memory_ids_for_metadatas(DEVICE, [meta]) == {mid}
    env.rows[0]["updated_at"] = "2026-01-01T00:00:00.000001Z"
    meta["memory_updated_at"] = "2026-01-01T08:00:00.000001+08:00"
    assert vectors.authorized_memory_ids_for_metadatas(DEVICE, [meta]) == {mid}
    assert qa_ids() == set()
    db = Mock()
    assert qa._fetch_doc_title_map(db, DEVICE, [meta["doc_id"]]) == {}
    db.table.assert_not_called()


@pytest.mark.parametrize("write_id", [None, "revision"])
def test_scoped_chroma_delete(env, monkeypatch, write_id):
    delete = Mock()
    monkeypatch.setattr(env.collection, "delete", delete)
    for device, mid in [(" ", DOC), (DEVICE, "")]:
        assert not vectors.delete_learning_memory_vector(device_uuid=device, memory_id=mid)
    delete.assert_not_called()
    assert vectors.delete_learning_memory_vector(device_uuid=DEVICE, memory_id=DOC, write_id=write_id)
    conditions = [{"device_uuid": DEVICE}, {"memory_id": DOC}]
    if write_id:
        conditions.append({"memory_write_id": write_id})
    delete.assert_called_once_with(where={"$and": conditions})


def test_revectorization_only_removes_old_document_chunks(monkeypatch):
    collection = Mock()
    kinds = ["handwritten_index_card", "learning_memory", "text"]
    collection.get.return_value = dict(ids=kinds, documents=["old"] * 3, metadatas=[
        dict(device_uuid=DEVICE, doc_id=DOC, content_type=kind) for kind in kinds])
    monkeypatch.setattr(vectorizer, "get_or_create_collection", lambda: collection)
    monkeypatch.setattr(vectorizer, "embed_text_batches", lambda chunks: [(0, [[0.1]] * len(chunks))])
    vectorizer.chunk_and_store("Replacement paragraph.", DEVICE, DOC)
    collection.delete.assert_called_once_with(ids=["text"])


@pytest.mark.parametrize("replay", [True, False])
def test_expected_revision_is_request_only(env, replay):
    mid = create(env, client_local_id="local", expected_updated_at="2025-01-01T00:00:00Z")
    env.rows[0]["updated_at"] = "2026-01-01T00:00:00.000001Z"

    def save(stamp):
        payload = dict(NOTE, client_local_id="local", content="edited", expected_updated_at=stamp)
        return env.http.post(BASE, json=payload) if replay else env.http.patch(f"{BASE}/{mid}", json=payload)

    stale = save("2026-01-01T00:00:00Z")
    assert stale.status_code == 409 and stale.json()["detail"] == "Memory revision mismatch; reload before editing"
    assert env.rows[0]["content"] == "reviewed"
    success = save("2026-01-01T08:00:00.000001+08:00")
    assert success.status_code == (201 if replay else 200)
    assert "expected_updated_at" not in success.json() and "expected_updated_at" not in env.rows[0]


def test_revoke_with_missing_source(env):
    mid = create(env, **INDEXED, source_doc_id=DOC)
    env.db.tables["documents"].clear()
    assert env.http.patch(f"{BASE}/{mid}", json={"status": "revoked"}).status_code == 200
    assert not env.collection.rows


@pytest.mark.parametrize("first_lock", ["A", "B"])
def test_concurrent_index_keeps_latest_revision(env, monkeypatch, first_lock):
    mid = create(env, **INDEXED)
    client = scoped_client(env.db, DEVICE)
    paused, resume, second_at_lock = Event(), Event(), Event()
    get_lock, upsert = api._get_memory_lock, env.collection.upsert

    def observed_lock(device, memory_id):
        lock = get_lock(device, memory_id)
        if env.rows[0]["content"] == "B":
            second_at_lock.set()
        elif first_lock == "B":
            paused.set()
            assert resume.wait(5)
        return lock

    def delayed_upsert(**kwargs):
        if kwargs["documents"] == ["A"]:
            paused.set()
            assert resume.wait(5)
        upsert(**kwargs)

    monkeypatch.setattr(api, "_get_memory_lock", observed_lock)
    monkeypatch.setattr(env.collection, "upsert", delayed_upsert)

    def write(content):
        return api._save(client, {"content": content}, dict(env.rows[0]))

    with ThreadPoolExecutor(max_workers=2) as pool:
        a = pool.submit(write, "A")
        try:
            assert paused.wait(5)
            b = pool.submit(write, "B")
            assert second_at_lock.wait(5)
            if first_lock == "B":
                b.result(timeout=5)
            else:
                assert get_lock(DEVICE, mid).locked() and not b.done()
        finally:
            resume.set()
        with pytest.raises(api.HTTPException) as exc:
            a.result(timeout=5)
        assert exc.value.status_code == 409
        latest = b.result(timeout=5)
    text, meta = env.collection.rows[vectors.memory_vector_id(mid)]
    assert text == "B" and meta["memory_updated_at"] == latest["updated_at"]


def test_reader_rechecks_client_supplied_memory_hit(env):
    mid = create(env, **INDEXED, source_doc_id=DOC)
    key = vectors.memory_vector_id(mid)
    payload = qa.ReaderQaRequest(
        question="reviewed?", current_doc_id=DOC, current_paragraph_id="p1", current_paragraph_text="notes",
        rag_hits=[dict(doc_id=DOC, chunk_id=key, content="client", score=0.9, rag_hit_source="cloud")],
    )

    def verified():
        return qa._resolve_verified_rag_hits(payload, device_uuid=DEVICE, allowed_doc_ids=None, max_hits=3)

    assert verified()[0].content == "reviewed"
    env.rows[0]["allow_rag_index"] = False
    assert verified() == []
