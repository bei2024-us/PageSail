from types import SimpleNamespace
import unittest
from unittest.mock import MagicMock, patch

from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient

from app.api.v1 import documents as documents_api
from app.core.deps import get_device_uuid
from app.schemas.document_podcast import DocumentPodcastGenerateRequest
from app.services import document_parse_service as parse_service
from app.services import document_podcast_service as podcast_service


DEVICE = "11111111-1111-1111-1111-111111111111"
DOC = "22222222-2222-2222-2222-222222222222"
KEY = "33333333-3333-3333-3333-333333333333"


class PhaseB2IdempotencyContractsTest(unittest.TestCase):
    def test_different_operation_or_payload_with_same_key_returns_409(self):
        app = FastAPI()
        app.include_router(documents_api.router)
        app.dependency_overrides[get_device_uuid] = lambda: DEVICE
        client = TestClient(app)

        fp_first = parse_service.build_idempotency_fingerprint(
            "create_text",
            {"title": "A", "raw_content": "body A", "document_purpose": None},
        )
        stored_row = {
            "id": DOC,
            "device_uuid": DEVICE,
            "title": "A",
            "parse_status": "ready",
            "idempotency_operation": "create_text",
            "idempotency_fingerprint": fp_first,
        }

        def fake_db():
            db = MagicMock()
            query = db.table.return_value.select.return_value
            query.eq.return_value = query
            query.limit.return_value.execute.return_value = SimpleNamespace(data=[stored_row])
            return db

        with patch.object(documents_api, "get_supabase_client", side_effect=fake_db):
            # Same payload replays cleanly.
            ok = client.post(
                "/api/v1/documents/",
                json={"title": "A", "raw_content": "body A"},
                headers={"X-Idempotency-Key": KEY},
            )
            self.assertEqual(ok.status_code, 201)
            self.assertEqual(ok.json()["doc_id"], DOC)

            # Different payload with the same key conflicts with 409.
            conflict = client.post(
                "/api/v1/documents/",
                json={"title": "B", "raw_content": "body B"},
                headers={"X-Idempotency-Key": KEY},
            )
            self.assertEqual(conflict.status_code, 409)
            self.assertEqual(conflict.json()["detail"]["code"], "idempotency_key_conflict")

    def test_legacy_null_metadata_row_still_replays(self):
        deps = SimpleNamespace()
        legacy_row = {
            "id": DOC,
            "device_uuid": DEVICE,
            "title": "legacy",
            "parse_status": "ready",
            "idempotency_operation": None,
            "idempotency_fingerprint": None,
        }
        client = MagicMock()
        client.table.return_value.select.return_value.eq.return_value.eq.return_value.limit.return_value.execute.return_value = SimpleNamespace(
            data=[legacy_row]
        )
        found = parse_service.find_idempotent_document(
            deps,
            client=client,
            device_uuid=DEVICE,
            key=KEY,
            idempotency_operation="create_text",
            idempotency_fingerprint="abc",
        )
        self.assertIsNotNone(found)
        self.assertEqual(found["id"], DOC)

    def test_missing_023_columns_gracefully_fall_back_on_select_and_insert(self):
        deps = SimpleNamespace(
            utc_now_iso=lambda: "2026-12-28T00:00:00+00:00",
            missing_source_columns=lambda _exc: False,
            has_missing_document_parse_columns=lambda _exc: False,
            logger=MagicMock(),
            find_idempotent_document=lambda **_kwargs: None,
            find_existing_link_document=lambda **_kwargs: None,
        )
        client = MagicMock()
        client.table.return_value.select.return_value.eq.return_value.eq.return_value.limit.return_value.execute.side_effect = [
            RuntimeError("PGRST204 Could not find the 'idempotency_operation' column"),
            SimpleNamespace(data=[{"id": DOC, "device_uuid": DEVICE}]),
        ]
        found = parse_service.find_idempotent_document(
            deps,
            client=client,
            device_uuid=DEVICE,
            key=KEY,
            idempotency_operation="create_text",
            idempotency_fingerprint="fp1",
        )
        self.assertEqual(found["id"], DOC)

        insert_calls: list[dict] = []

        def fake_insert(payload):
            insert_calls.append(dict(payload))
            if "idempotency_operation" in payload:
                raise RuntimeError("PGRST204 Could not find the 'idempotency_fingerprint' column")
            return SimpleNamespace(data=[{"id": DOC, "device_uuid": DEVICE}])

        client.table.return_value.insert.side_effect = lambda payload: SimpleNamespace(
            execute=lambda: fake_insert(payload)
        )
        created = parse_service.insert_document_row(
            deps,
            client=client,
            device_uuid=DEVICE,
            title="t",
            raw_content="c",
            document_type="text",
            parse_status="ready",
            idempotency_key=KEY,
            idempotency_operation="create_text",
            idempotency_fingerprint="fp1",
        )
        self.assertEqual(created["id"], DOC)
        self.assertEqual(len(insert_calls), 2)
        self.assertNotIn("idempotency_operation", insert_calls[1])
        self.assertNotIn("idempotency_fingerprint", insert_calls[1])

    def test_document_podcast_idempotency_conflict_returns_409(self):
        client = MagicMock()
        client.table.return_value.select.return_value.eq.return_value.eq.return_value.limit.return_value.execute.return_value = SimpleNamespace(
            data=[
                {
                    "id": "pod-1",
                    "idempotency_operation": "generate_document_podcast",
                    "idempotency_fingerprint": "other-fp",
                }
            ]
        )
        with self.assertRaises(HTTPException) as ctx:
            podcast_service._find_idempotent_podcast(
                client,
                DEVICE,
                KEY,
                podcast_service._podcast_idempotency_fingerprint(
                    DOC,
                    DocumentPodcastGenerateRequest(force_regenerate=False),
                ),
            )
        self.assertEqual(ctx.exception.status_code, 409)
        self.assertEqual(ctx.exception.detail["code"], "idempotency_key_conflict")
