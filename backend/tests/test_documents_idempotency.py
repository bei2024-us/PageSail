import unittest
from unittest.mock import MagicMock, patch

from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api.v1 import documents as documents_api
from app.core.deps import get_device_uuid


DEVICE = "11111111-1111-1111-1111-111111111111"
DOC = "22222222-2222-2222-2222-222222222222"
KEY = "33333333-3333-3333-3333-333333333333"


class DocumentIdempotencyTest(unittest.TestCase):
    def test_lost_response_retry_reuses_text_document_without_second_vector_job(self):
        app = FastAPI()
        app.include_router(documents_api.router)
        app.dependency_overrides[get_device_uuid] = lambda: DEVICE
        client = TestClient(app)
        row = {"id": DOC, "device_uuid": DEVICE, "title": "同一草稿", "parse_status": "ready"}
        with (
            patch.object(documents_api, "get_supabase_client"),
            patch.object(documents_api, "_find_idempotent_document", side_effect=[None, row]),
            patch.object(documents_api, "_insert_document_row", return_value=row) as insert,
            patch.object(documents_api, "_vectorize_document_content") as vectorize,
        ):
            headers = {"X-Idempotency-Key": KEY}
            first = client.post("/api/v1/documents/", json={"title": "同一草稿", "raw_content": "正文"}, headers=headers)
            retry = client.post("/api/v1/documents/", json={"title": "同一草稿", "raw_content": "正文"}, headers=headers)
        self.assertEqual(first.status_code, 201)
        self.assertEqual(retry.status_code, 201)
        self.assertEqual(first.json()["doc_id"], retry.json()["doc_id"])
        insert.assert_called_once()
        vectorize.assert_called_once()

    def test_unique_conflict_returns_existing_document(self):
        db = MagicMock()
        db.table.return_value.insert.return_value.execute.side_effect = RuntimeError(
            "23505 documents_device_idempotency_key"
        )
        row = {"id": DOC, "device_uuid": DEVICE}
        with patch.object(documents_api, "_find_idempotent_document", return_value=row):
            result = documents_api._insert_document_row(
                client=db, device_uuid=DEVICE, title="draft", raw_content="body",
                document_type="text", parse_status="ready", idempotency_key=KEY,
            )
        self.assertEqual(result["id"], DOC)
        self.assertTrue(result["_idempotent_replay"])
