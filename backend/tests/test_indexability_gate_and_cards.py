import zlib
from collections import OrderedDict
from copy import deepcopy
from types import SimpleNamespace
from unittest.mock import Mock
from uuid import UUID, uuid4

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api.v1 import documents as docs, handwritten_cards as cards
from app.core import byok
from app.services import handwritten_card_service as notes, vectorizer_service as vectors
from app.services import parser_provider as providers, object_deletion_service as deletions
from app.services.indexability_gate_service import detect_scanned_pdf, evaluate_indexability, should_skip_vectorization
from tests.test_source_original_and_dedup import DB, Query, BASE, DEVICE, DOC

DOCUMENT = f"{BASE}/{DOC}"
CARDS = DOCUMENT + "/handwritten-cards"
RETRY = DOCUMENT + "/revectorize"
CONFIRM = {"force_index": True, "confirm_low_confidence": True}
TABLE = "handwritten_index_cards"


@pytest.mark.parametrize("kind", ["pdf", "markdown", "text", "doc", "docx", "link", "html", "arxiv_html"])
def test_recommended(kind):
    gate = evaluate_indexability(document_type=kind, parse_status="ready", raw_content="x" * 40, ocr_confidence=.75)
    assert gate.level == "recommended" and gate.should_vectorize_by_default
    assert gate.warning_banner is None and not should_skip_vectorization(gate)


@pytest.mark.parametrize("kind,options,code", [
    ("pdf", {"open_mode": mode}, "temp_open_mode") for mode in ("temp_view", "read_later")
] + [
    ("text", {"source_file_name": "X." + ext}, "image_or_handwritten")
    for ext in ("PNG", "jpg", "jpeg", "jp2", "webp", "gif", "bmp")
] + [
    ("image", {}, "image_or_handwritten"), ("pdf", {"is_handwritten": True}, "image_or_handwritten"),
    ("link", {"parse_status": "degraded"}, "degraded_web"), ("html", {"quality_status": "degraded"}, "degraded_web"),
    ("pdf", {"parse_status": "ready", "raw_content": "x \n" * 39}, "low_ocr_yield"),
    ("ppt", {"ocr_confidence": .449}, "low_ocr_yield"),
])
def test_blocked(kind, options, code):
    gate = evaluate_indexability(document_type=kind, **options)
    assert gate.level == "blocked" and not gate.should_vectorize_by_default
    assert gate.reason_code == code and gate.warning_banner
    assert should_skip_vectorization(gate) and not should_skip_vectorization(gate, indexability_override=True)


@pytest.mark.parametrize("kind,options", [
    ("ppt", {}), ("pptx", {}), ("voice_note", {}), ("pdf", {"parser_provider": "paddleocr"}),
    ("pdf", {"is_scanned_pdf": True}), ("pdf", {"ocr_confidence": .45}), ("pdf", {"ocr_confidence": .749}),
])
def test_caution(kind, options):
    gate = evaluate_indexability(document_type=kind, **options)
    assert gate.level == "caution" and gate.should_vectorize_by_default and gate.warning_banner
    assert gate.reason_code == ("scanned_pdf" if kind == "pdf" else "ocr_or_asr_document")


class GateQuery(Query):
    def neq(self, column, value):
        self.exclusion = (column, value)
        return self

    def _matches(self, row):
        if hasattr(self, "exclusion") and row.get(self.exclusion[0]) == self.exclusion[1]:
            return False
        return super()._matches(row)

    def execute(self):
        fields = self.fields if self._op == "select" else self._payload or {}
        if self._db.missing in fields:
            raise RuntimeError(f"column documents.{self._db.missing} does not exist")
        return super().execute()


class GateDB(DB):
    missing = None

    def table(self, name):
        return GateQuery(self, name)


def pdf_bytes(content, compressed=False):
    header = b"%PDF-1.4\n<</Type/Page>>\n<</Subtype/Image>>\n"
    if compressed:
        header += b"<</Filter /FlateDecode>>\n"
        content = zlib.compress(content)
    return header + b"stream\n" + content + b"\nendstream\n%%EOF"


@pytest.mark.parametrize("compressed", [False, True])
def test_scan_detection(tmp_path, compressed):
    path = tmp_path / "sample.pdf"
    path.write_bytes(pdf_bytes(b"q /Im1 Do Q BT 12 Tf ET", compressed))
    assert detect_scanned_pdf(str(path))
    assert not detect_scanned_pdf(path, max_bytes=10)
    result = evaluate_indexability(document_type="pdf", is_scanned_pdf=True)
    assert (result.level, result.reason_code) == ("caution", "scanned_pdf")
    for operator in (b"Tj", b"TJ", b"'", b'"'):
        path.write_bytes(pdf_bytes(b"BT (text) " + operator + b" ET", compressed))
        assert not detect_scanned_pdf(path)


def test_invalid_scan_inputs(tmp_path):
    path = tmp_path / "bad.pdf"
    assert not detect_scanned_pdf(path)
    for data in (b"not a PDF", b"%PDF-broken", pdf_bytes(b"x", True).replace(zlib.compress(b"x"), b"broken"),
                 pdf_bytes(b"x" * (8 * 1024 * 1024 + 1), True)):
        path.write_bytes(data)
        assert not detect_scanned_pdf(path)


def test_scan_upload(env, monkeypatch):
    docs.parse_local_document.return_value.markdown = "Recognized paragraph. " * 5
    parse = Mock(wraps=docs.parse_with_provider)
    monkeypatch.setattr(docs, "parse_with_provider", parse)
    response = env.http.post(BASE + "/upload", files={"file": ("scan.pdf", pdf_bytes(b"/Im1 Do"), "application/pdf")})
    assert response.status_code == 202, response.text
    assert parse.call_args.kwargs["is_scanned_or_image"] is True
    assert env.db.tables["documents"][-1]["indexability_level"] == "caution"


@pytest.fixture
def env(monkeypatch):
    db = GateDB({"documents": [dict(id=DOC, device_uuid=DEVICE, title="Lecture", raw_content="OCR sample",
                                    document_type="image", parse_status="ready", indexability_level="blocked")], TABLE: []})
    app = FastAPI()
    for module in (docs, cards):
        app.include_router(module.router)
        monkeypatch.setattr(module, "get_supabase_client", lambda: db)
    app.dependency_overrides[docs.get_device_uuid] = lambda: DEVICE
    app.dependency_overrides[docs.enforce_paid_rate_limit] = lambda: None
    collection, clear, embed = Mock(), Mock(), Mock(return_value=[[0.1, 0.2]])
    for module in (notes, docs):
        monkeypatch.setattr(module, "get_or_create_collection", lambda: collection)
        monkeypatch.setattr(module, "clear_inline_rag_cache", clear)
    monkeypatch.setattr(notes, "embed_texts", embed)
    monkeypatch.setattr(docs, "_UPLOAD_TASKS", OrderedDict())
    monkeypatch.setattr(docs, "is_oss_configured", lambda: False)
    monkeypatch.setattr(docs, "parse_local_document", Mock(return_value=SimpleNamespace(
        markdown="# Notes\nSample", task_id="provider", batch_id="batch")))
    monkeypatch.setattr(docs, "upload_image_assets_from_task_result", Mock(return_value=SimpleNamespace(uploaded_assets=[])))
    chunk = Mock(return_value={"chunk_count": 1, "collection_count": 1})
    monkeypatch.setattr(docs, "chunk_and_store", chunk)
    with TestClient(app) as http:
        yield SimpleNamespace(http=http, db=db, doc=db.tables["documents"][0], collection=collection,
                              clear=clear, embed=embed, chunk=chunk)


@pytest.mark.parametrize("force,missing", [(False, None), (True, None), (False, "indexability_override")])
def test_png_upload(env, force, missing):
    env.db.missing = missing
    response = env.http.post(BASE + "/upload", data={"force_index": str(force)},
                             files={"file": ("scan.png", b"\x89PNG\r\n\x1a\n" + b"x" * 100, "image/png")})
    assert response.status_code == 202, response.text
    task = docs._get_upload_task(response.json()["task_id"])
    assert task["status"] == "ready" and task["rag_status"] == ("ready" if force else "skipped")
    assert task["provider_task_id"] == "provider" and task["provider_batch_id"] == "batch"
    assert env.chunk.call_count == int(force)
    if not missing:
        row = env.db.tables["documents"][-1]
        assert row["indexability_level"] == "blocked" and row["indexability_override"] is force
    if not force:
        job = env.db.tables["background_jobs"][0]
        assert job["metadata"]["indexability_reason_code"] == "image_or_handwritten"
        assert job["metadata"]["rag_status"] == "skipped"


@pytest.mark.parametrize("missing", [None, "indexability_level", "indexability_override"])
def test_retry(env, missing):
    env.db.missing = missing
    if not missing:
        env.doc["document_type"] = "text"  # persisted gate takes precedence
    assert env.http.get(DOCUMENT).json()["indexability_level"] == (None if missing else "blocked")
    for payload in (None, {"force_index": True}, {"confirm_low_confidence": True}):
        assert env.http.post(RETRY, json=payload).status_code == 409
    env.chunk.assert_not_called()
    result = env.http.post(RETRY, json=CONFIRM).json()
    assert result["rag_status"] == "ready" and result["indexability_level"] == "blocked" and result["indexability_override"]
    if not missing:
        assert env.doc["indexability_override"] and env.http.post(RETRY).status_code == 200


@pytest.mark.parametrize("status", ["degraded", "ready"])
def test_web_gate_cannot_be_overridden(env, status):
    env.doc.update(document_type="link", parse_status=status, source_url="https://offline.invalid")
    for payload in (None, CONFIRM):
        response = env.http.post(RETRY, json=payload)
        assert response.status_code == 409 and response.json()["detail"] == "Degraded web documents cannot be revectorized"
    env.chunk.assert_not_called()


INDEXED = {"title": " Notes ", "keywords": ["AI", " ai ", "", " ML "], "summary": "Reviewed",
           "confirmed": True, "allow_rag_index": True, "source_origin": "ai_verified_note"}


def card_url(row):
    return "/api/v1/handwritten-cards/" + row["id"]


@pytest.mark.parametrize("revoke", [{"allow_rag_index": False}, {"confirmed": False}])
def test_card_lifecycle(env, revoke):
    http = env.http
    assert http.post(CARDS, json={"title": "  "}).status_code == 400
    assert http.post(CARDS, json={**INDEXED, "confirmed": False}).status_code == 400
    result = http.post(CARDS, json={"title": "Draft"})
    assert result.status_code == 201
    url = card_url(result.json())
    assert http.patch(url, json={"allow_rag_index": True}).status_code == 400
    env.embed.assert_not_called()
    row = http.patch(url, json=INDEXED).json()
    assert row["title"] == "Notes" and row["keywords"] == ["AI", "ML"] and row["updated_at"]
    assert http.get(CARDS).json() == [row]
    args = env.collection.upsert.call_args.kwargs
    ids = ["handwritten_card_" + row["id"]]
    assert args["ids"] == ids and args["embeddings"] == [[0.1, 0.2]]
    env.embed.assert_called_once_with(args["documents"])
    assert args["metadatas"] == [{
        "write_id": str(UUID(args["metadatas"][0]["write_id"])),
        "device_uuid": DEVICE, "doc_id": DOC, "card_id": row["id"], "source_origin": "ai_verified_note",
        "content_type": "handwritten_index_card", "chunk_strategy": "atomic_note", "section_title": "Notes",
        "section_depth": 1, "stable_paragraph_id": "hwc-" + row["id"], "chunk_char_count": len(args["documents"][0]),
        "parse_status": "ready", "quality_status": "ready", "rag_status": "ready",
    }]
    env.clear.assert_called_once_with(device_uuid=DEVICE)
    assert http.patch(url, json={"confirmed": False, "allow_rag_index": True}).status_code == 400
    assert not http.patch(url, json=revoke).json()["allow_rag_index"]
    env.collection.delete.assert_called_once_with(ids=ids)
    assert env.clear.call_count == 2
    assert http.patch(url, json=INDEXED).status_code == 200
    assert http.delete(url).json() == {"card_id": row["id"], "deleted": True}
    assert env.collection.delete.call_count == 2 and env.clear.call_count == 4
    assert not http.get(CARDS).json()


def test_foreign_device(env):
    row = env.http.post(CARDS, json=INDEXED).json()
    env.http.app.dependency_overrides[docs.get_device_uuid] = lambda: str(uuid4())
    assert env.http.get(CARDS).status_code == 404
    assert env.http.post(CARDS, json=INDEXED).status_code == 404
    assert env.http.post(CARDS + "/draft", json={}).status_code == 404
    assert env.http.patch(card_url(row), json={"title": "other"}).status_code == 404
    assert env.http.delete(card_url(row)).status_code == 404
    env.collection.delete.assert_not_called()
    assert env.db.tables[TABLE][0]["title"] == "Notes"


@pytest.mark.parametrize("editing", [False, True])
def test_embedding_failure_disables_indexing(env, editing):
    if editing:
        url = card_url(env.http.post(CARDS, json=INDEXED).json())
        env.collection.upsert.side_effect = RuntimeError("private upstream error")
        response = env.http.patch(url, json={"summary": "new"})
    else:
        env.embed.return_value = [[]]
        response = env.http.post(CARDS, json=INDEXED)
    assert response.status_code == 503 and "private" not in response.text
    assert not env.db.tables[TABLE][0]["allow_rag_index"]
    env.collection.delete.assert_called_once()


def test_document_refresh_preserves_card_but_delete_removes_it(env, monkeypatch):
    row = env.http.post(CARDS, json=INDEXED).json()
    env.db.tables[TABLE].append({**row, "device_uuid": "foreign", "id": str(uuid4())})
    args = env.collection.upsert.call_args.kwargs
    env.collection.get.return_value = args
    env.collection.count.return_value = 2
    monkeypatch.setattr(vectors, "get_or_create_collection", lambda: env.collection)
    monkeypatch.setattr(vectors, "embed_text_batches", lambda chunks: [(0, [[0.2, 0.4]])])
    vectors.chunk_and_store(markdown_text="Updated body", doc_id=DOC, device_uuid=DEVICE)
    env.collection.delete.assert_not_called()
    assert env.http.delete(DOCUMENT).json()["deleted_vector_count"] == 1
    env.collection.delete.assert_called_once_with(ids=args["ids"])
    assert [card["device_uuid"] for card in env.db.tables[TABLE]] == ["foreign"]
    assert env.clear.call_count == 2


def test_drafts_never_write_or_confirm(env, monkeypatch):
    before = deepcopy(env.db.tables)
    url = CARDS + "/draft"
    complete = Mock(return_value='```json\n{"title":"AI", "keywords":["one","One"], "summary":"short", "confirmed":true}\n```')
    monkeypatch.setattr(cards, "complete_text", complete)
    monkeypatch.setattr(byok, "validate_public_http_url", Mock())
    offline = env.http.post(url, json={"hint": "Linear algebra"}).json()
    assert offline == env.http.post(url, json={"hint": "Linear algebra", "use_ai": False}).json()
    assert not offline["used_ai"] and offline["summary"] == "Linear algebra" and offline["keywords"]
    assert offline["source_origin"] == "user_note" and offline["model"] is None
    quota = env.http.app.state.byok_quota_store = byok.FreeQuotaStore()
    monkeypatch.setattr(cards.settings, "qwen_api_key", " ")
    monkeypatch.setattr(cards.settings, "byok_platform_free_daily_quota", 1)
    missing = env.http.post(url, json={"use_ai": True})
    assert missing.status_code == 503 and quota.peek_remaining(DEVICE, 1) == 1
    monkeypatch.setattr(cards.settings, "qwen_api_key", "platform-test")
    monkeypatch.setattr(cards.settings, "byok_platform_free_daily_quota", 0)
    denied = env.http.post(url, json={"use_ai": True})
    assert denied.status_code == 403 and denied.json()["detail"]["code"] == "byok_required"
    complete.assert_not_called()
    headers = {"X-LLM-Api-Key": "offline-test", "X-LLM-Model": "mock"}
    ai = env.http.post(url, json={"use_ai": True}, headers=headers).json()
    assert complete.call_args.kwargs["enable_thinking"] is False
    assert ai["title"] == "AI" and ai["keywords"] == ["one"] and ai["used_ai"] and ai["model"] == "mock"
    complete.side_effect = cards.ByokUpstreamError()
    failed = env.http.post(url, json={"use_ai": True}, headers=headers)
    assert failed.status_code == 502 and "offline-test" not in failed.text
    complete.side_effect = None
    complete.reset_mock()
    monkeypatch.setattr(cards.settings, "byok_platform_free_daily_quota", 1)
    platform = env.http.post(url, json={"use_ai": True}).json()
    assert complete.call_args.kwargs["enable_thinking"] is False
    complete.assert_called_once()
    assert complete.call_args.args[0] == byok.ByokLlmConfig(
        "openai_chat", cards.settings.qwen_compatible_base_url, "platform-test", cards.settings.qwen_text_model,
    )
    assert quota.peek_remaining(DEVICE, 1) == 0 and platform["title"] == "AI"
    assert platform["model"] == cards.settings.qwen_text_model and platform["used_ai"]
    assert ai["source_origin"] == platform["source_origin"] == "ai_verified_note"
    for draft in (ai, offline, platform):
        assert not draft["confirmed"] and not draft["allow_rag_index"]
    assert env.db.tables == before and not env.collection.mock_calls and not env.embed.called


def test_bad_json_and_keyword_bounds():
    words = notes.normalize_keywords([" ", "x" * 80, "X" * 64] + [str(i) for i in range(20)])
    assert words == ["x" * 64] + [str(i) for i in range(11)]
    for text in ("not JSON", "[]", '{"keywords":null}'):
        assert notes.parse_ai_draft_json(text, fallback_title="Test", fallback_summary="Some words") == (
            "Test", ["Some", "words", "Test"], "Some words",
        )


def test_ai_draft_json_redacts_json_escaped_secret_before_truncation():
    secret = "sk-fake-secret-12345"
    text = r'{"title":"\u0073k-fake-secret-12345","keywords":["safe","\u0073k-fake-secret-12345"],"summary":"prefix \u0073k-fake-secret-12345 suffix"}'
    title, words, summary = notes.parse_ai_draft_json(
        text,
        fallback_title="Fallback",
        fallback_summary="Fallback summary",
        api_key=secret,
    )
    assert title == "[REDACTED]"
    assert words == ["safe", "[REDACTED]"]
    assert summary == "prefix [REDACTED] suffix"


@pytest.mark.parametrize("deleted", [False, True])
def test_late_embedding_cannot_restore_withdrawn_card(env, deleted):
    ids = []

    def withdraw_during_embed(_texts):
        ids.append(notes.card_vector_id(env.db.tables[TABLE][0]["id"]))
        if deleted:
            env.db.tables[TABLE].clear()
        else:
            env.db.tables[TABLE][0].update(confirmed=False, allow_rag_index=False)
        return [[0.1, 0.2]]

    env.embed.side_effect = withdraw_during_embed
    response = env.http.post(CARDS, json=INDEXED)
    assert response.status_code == (404 if deleted else 409)
    env.collection.upsert.assert_not_called()
    env.collection.delete.assert_called_once_with(ids=ids)
    env.clear.assert_called_once_with(device_uuid=DEVICE)


@pytest.mark.parametrize('preference', ['auto', 'paddleocr'])
def test_provider_upload_and_revectorize(env, monkeypatch, preference):
    monkeypatch.setattr(docs.settings, 'document_parser_provider', preference)
    monkeypatch.setattr(providers.paddleocr_parser_service, 'is_paddleocr_configured', lambda: True)
    anchor = SimpleNamespace(index=0, block_type='text', page_index=2, bbox=[1, 2, 3, 4], text_excerpt='Sample')
    task = docs.parse_local_document.return_value
    task.full_zip_url = 'mock'
    monkeypatch.setattr(providers.mineru_image_service, 'inspect_image_assets_from_task_result',
                        lambda _: SimpleNamespace(block_anchors=[anchor], image_assets=[]))
    monkeypatch.setattr(providers.paddleocr_parser_service, 'parse_document_with_paddleocr',
                        Mock(return_value=SimpleNamespace(markdown_text='Sample', job_id='ocr', block_anchors=[anchor])))
    response = env.http.post(BASE + '/upload', data={'force_index': 'true'},
                             files={'file': ('scan.png', b'\x89PNG\r\n\x1a\n' + b'x' * 100, 'image/png')})
    state = docs._get_upload_task(response.json()['task_id'])
    assert state['rag_status'] == 'ready'
    job = env.db.tables['background_jobs'][0]['metadata']
    for meta in (state, job):
        assert meta['provider'] == 'mineru'
        assert meta['provider_task_id'] == 'provider'
        assert meta.get('provider_batch_id') == 'batch'
    docs.upload_image_assets_from_task_result.assert_called_once_with(task, device_uuid=DEVICE)
    providers.paddleocr_parser_service.parse_document_with_paddleocr.assert_not_called()
    row = env.db.tables['documents'][-1]
    url = BASE + '/' + row['id']
    detail = env.http.get(url).json()
    anchors = env.chunk.call_args.kwargs['block_anchors']
    assert anchors[0].page_index == 2
    assert detail['parser_provider'] == row['parser_provider'] == 'mineru'
    assert detail['structured_blocks_meta'] == row['structured_blocks_meta'] == [anchors[0].to_dict()]
    row['structured_blocks_meta'].extend([None, {'page_index': True, 'text_excerpt': 'bad'}])
    assert env.http.post(url + '/revectorize').json()['rag_status'] == 'ready'
    assert env.chunk.call_count == 2 and env.chunk.call_args.kwargs['block_anchors'] == anchors


def test_worker_requires_durable_override(env, monkeypatch):
    monkeypatch.setattr(docs.settings, 'background_worker_mode', 'pg_worker')
    env.db.missing = 'indexability_override'
    response = env.http.post(RETRY, json=CONFIRM)
    assert response.status_code == 503
    assert response.json()['detail'] == 'Unable to persist indexability override for queued revectorization'
    assert not env.db.tables.get('background_jobs')
    env.chunk.assert_not_called()


@pytest.mark.parametrize('fail', [False, True])
def test_slow_edit_cannot_replace_newer_embedding(env, fail):
    url = card_url(env.http.post(CARDS, json={'title': 'initial'}).json())

    def interleave(texts):
        if texts[0].startswith('first'):
            assert env.http.patch(url, json={'title': 'second'}).status_code == 200
            if fail:
                raise RuntimeError('late failure')
            return [[1.0]]
        return [[2.0]]

    env.embed.side_effect = interleave
    assert env.http.patch(url, json={**INDEXED, 'title': 'first'}).status_code == 200
    assert env.embed.call_count == 2
    env.collection.upsert.assert_called_once()
    args = env.collection.upsert.call_args.kwargs
    assert args['documents'][0].startswith('second') and args['embeddings'] == [[2.0]]
    env.collection.delete.assert_not_called()
    assert env.http.get(CARDS).json()[0]['allow_rag_index']


@pytest.mark.parametrize('action', ['delete', 'revoke', 'reauthorize'])
def test_failed_vector_delete_is_retryable(env, action):
    row = env.http.post(CARDS, json=INDEXED).json()
    url = card_url(row)
    env.collection.delete.side_effect = RuntimeError('offline')
    if action == 'delete':
        assert env.http.delete(url).status_code == 200
    else:
        assert env.http.patch(url, json={'confirmed': False}).status_code == 200
    task, = env.db.tables['pending_object_deletions']
    assert task['status'] == 'pending' and task['device_uuid'] == DEVICE
    assert task['source_type'] == 'handwritten_card_vector' and task['source_id'] == row['id']
    assert task['object_key'] == notes.card_vector_id(row['id']) and task['allowed_prefix'] == 'handwritten_card_'
    if action == 'reauthorize':
        assert env.http.patch(url, json=INDEXED).status_code == 200
    env.collection.delete.side_effect = None
    deletions.retry_pending_object_deletions(client=cards.scoped_client(env.db, DEVICE), device_uuid=DEVICE)
    assert env.collection.delete.call_count == (1 if action == 'reauthorize' else 2)
    assert task['status'] == ('skipped' if action == 'reauthorize' else 'done')


@pytest.mark.parametrize('deleted', [False, True])
def test_withdrawal_during_upsert_removes_written_vector(env, deleted):
    def withdraw(**kwargs):
        if deleted:
            env.db.tables[TABLE].clear()
        else:
            env.db.tables[TABLE][0].update(confirmed=False, allow_rag_index=False)

    env.collection.upsert.side_effect = withdraw
    response = env.http.post(CARDS, json=INDEXED)
    assert response.status_code == (404 if deleted else 409)
    meta = env.collection.upsert.call_args.kwargs['metadatas'][0]
    env.collection.delete.assert_called_once_with(where={"$and": [
        {"device_uuid": DEVICE}, {"card_id": meta["card_id"]}, {"write_id": meta["write_id"]},
    ]})
    assert env.clear.call_count == 2
