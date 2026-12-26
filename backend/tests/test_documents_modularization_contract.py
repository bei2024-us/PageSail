"""Public route, internal caller and standalone document helper contracts."""

import ast
from pathlib import Path
from types import SimpleNamespace
from uuid import UUID

import pytest
from fastapi import HTTPException

from app.schemas import document as doc, document_podcast as podcast
from app.services import document_media_helpers, document_podcast_script, document_upload_validation


def test_documents_route_snapshot():
    from app.api.v1 import documents as documents_api

    def route(method, suffix, status, model):
        return frozenset({method}), f"/api/v1/documents{suffix}", status, model

    # Preserve registration order too: static paths must precede /{doc_id}.
    assert [
        (frozenset(r.methods), r.path, r.status_code, r.response_model)
        for r in documents_api.router.routes
    ] == [
        route("POST", "/", 201, doc.DocumentCreateResponse),
        route("POST", "/voice-notes/upload", 201, doc.DocumentCreateResponse),
        route("GET", "/", None, list[doc.DocumentItem]),
        route("DELETE", "/{doc_id}", None, doc.DocumentDeleteResponse),
        route("GET", "/audio-proxy", None, None),
        route("POST", "/import-link", 201, doc.DocumentLinkImportResponse),
        route("GET", "/{doc_id}/source-url", None, doc.DocumentSourceUrlResponse),
        route("POST", "/check-duplicate", None, doc.DocumentDuplicateCheckResponse),
        route("POST", "/upload", 202, doc.DocumentUploadResponse),
        route("GET", "/tasks/{task_id}", None, doc.DocumentParseTaskItem),
        route("GET", "/{doc_id}", None, doc.DocumentItem),
        route("POST", "/{doc_id}/revectorize", None, doc.DocumentRevectorizeResponse),
        route("PATCH", "/{doc_id}/purpose", None, doc.DocumentPurposeUpdateResponse),
        route("PATCH", "/{doc_id}/title", None, doc.DocumentTitleUpdateResponse),
        route("GET", "/{doc_id}/podcast/latest", None, podcast.DocumentPodcastItem),
        route("POST", "/{doc_id}/podcast/generate", 201, podcast.DocumentPodcastItem),
        route("PUT", "/{doc_id}/podcast/{podcast_id}/progress", None, podcast.DocumentPodcastProgressUpdateResponse),
    ]


def test_router_size_and_production_imports():
    app = Path(__file__).resolve().parents[1] / "app"
    router = app / "api/v1/documents.py"
    assert len(router.read_text(encoding="utf-8").splitlines()) < 1300
    for path in [router, *(app / "services").glob("document_*.py")]:
        for node in ast.walk(ast.parse(path.read_text(encoding="utf-8"))):
            if isinstance(node, (ast.Import, ast.ImportFrom)):
                prefix = f"{node.module}." if isinstance(node, ast.ImportFrom) else ""
                for alias in node.names:
                    name = prefix + alias.name
                    assert not name.startswith(("inspect.", "unittest.mock.")) and name not in (
                        "inspect", "unittest.mock", "MagicMock",
                    ), (path, name)


def test_external_callers(monkeypatch):
    from app import worker
    from app.api.v1 import documents, study_guides, translations

    assert translations._fetch_document is study_guides._fetch_document is documents._fetch_document
    assert study_guides._select_with_source_columns is documents._select_with_source_columns

    # The worker imports the router wrapper lazily and must reuse its scoped client.
    calls = []
    client = object()
    doc_id = UUID(int=1)

    def vectorize(deps, doc_id, device_uuid, enqueue, client, payload):
        calls.append((doc_id, device_uuid, enqueue, client, payload))
        return SimpleNamespace(rag_status="ready")

    monkeypatch.setattr(documents.parse, "revectorize_document_sync", vectorize)
    worker._vectorize(client, {"resource_id": str(doc_id), "device_uuid": "device"})
    assert calls == [(doc_id, "device", False, client, None)]


def test_upload_validation_checks_file_signature():
    document_upload_validation.validate_document_magic(".pdf", b"%PDF-1.7")
    with pytest.raises(HTTPException) as error:
        document_upload_validation.validate_document_magic(".pdf", b"not a PDF")
    assert error.value.status_code == 415


def test_podcast_script_anchors_skip_title():
    theme, script, transcript = document_podcast_script.build_single_doc_theme_script_and_transcript(
        "doc-1", "标题", "# 标题\n\n正文第一段。",
    )
    assert theme == "单篇伴读：标题"
    assert "正文第一段" in script
    assert {(turn["source_doc_id"], turn["source_paragraph_index"]) for turn in transcript} == {("doc-1", 0)}


def test_media_helpers_preserve_link_lookup_variants():
    url = document_media_helpers.normalize_link_url_for_storage(" HTTPS://Example.COM/ ")
    assert url == "https://example.com"
    assert document_media_helpers.link_url_lookup_candidates(url) == [url, url + "/"]
