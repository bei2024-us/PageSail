import unittest
from datetime import datetime, timezone
from unittest.mock import patch

from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api.v1 import documents as documents_api
from app.core.deps import get_device_uuid


_DEVICE = "11111111-1111-1111-1111-111111111111"
_DOC_ID = "22222222-2222-2222-2222-222222222222"
_OLD_PODCAST_ID = "33333333-3333-3333-3333-333333333333"
_NEW_PODCAST_ID = "44444444-4444-4444-4444-444444444444"


class _Result:
    def __init__(self, data):
        self.data = data


class _Query:
    def __init__(self, rows):
        self._rows = rows
        self._op = "select"
        self._payload = None
        self._filters = []
        self._in_filters = []
        self._lt_filters = []
        self._order_key = None
        self._order_desc = False
        self._limit = None

    def select(self, *_args, **_kwargs):
        self._op = "select"
        return self

    def update(self, payload):
        self._op = "update"
        self._payload = payload
        return self

    def insert(self, payload):
        self._op = "insert"
        self._payload = payload
        return self

    def eq(self, column, value):
        self._filters.append((column, str(value)))
        return self

    def in_(self, column, values):
        self._in_filters.append((column, {str(value) for value in values}))
        return self

    def lt(self, column, value):
        self._lt_filters.append((column, str(value)))
        return self

    def order(self, column, desc=False):
        self._order_key = column
        self._order_desc = bool(desc)
        return self

    def limit(self, value):
        self._limit = int(value)
        return self

    def _matches(self, row):
        for column, value in self._filters:
            if str(row.get(column)) != value:
                return False
        for column, values in self._in_filters:
            if str(row.get(column)) not in values:
                return False
        for column, value in self._lt_filters:
            if str(row.get(column) or "") >= value:
                return False
        return True

    def execute(self):
        if self._op == "insert":
            payload = dict(self._payload or {})
            row = {
                "id": _NEW_PODCAST_ID,
                "created_at": datetime.now(timezone.utc).isoformat(),
                "status": "pending",
                "audio_url": "",
                "error_code": None,
                "error_message": None,
                "progress_sec": 0,
                "duration_sec": 0,
                **payload,
            }
            self._rows.append(row)
            return _Result([dict(row)])

        matches = [row for row in self._rows if self._matches(row)]
        if self._op == "update":
            for row in matches:
                row.update(self._payload or {})
            return _Result([dict(row) for row in matches])

        if self._order_key:
            matches = sorted(matches, key=lambda item: str(item.get(self._order_key) or ""), reverse=self._order_desc)
        if self._limit is not None:
            matches = matches[: self._limit]
        return _Result([dict(row) for row in matches])


class _FakeSupabaseClient:
    def __init__(self, podcast_rows, background_job_rows=None):
        self.tables = {
            "documents": [
                {
                    "id": _DOC_ID,
                    "device_uuid": _DEVICE,
                    "title": "端侧 QA 测试文档",
                    "raw_content": "第一段。\n\n第二段。",
                }
            ],
            "document_podcasts": podcast_rows,
            "background_jobs": background_job_rows or [],
        }

    def table(self, name):
        return _Query(self.tables[name])


def _podcast_row(*, status="pending", created_at="2026-01-01T00:00:00+00:00"):
    return {
        "id": _OLD_PODCAST_ID,
        "doc_id": _DOC_ID,
        "device_uuid": _DEVICE,
        "theme": "端侧 QA 测试文档",
        "status": status,
        "audio_url": "",
        "script_text": "Host A: 摘要",
        "error_code": None,
        "error_message": None,
        "progress_sec": 0,
        "duration_sec": 0,
        "transcript": [],
        "created_at": created_at,
    }


def _background_job_row(*, status="pending", updated_at="2026-01-01T00:00:00+00:00"):
    return {
        "id": "55555555-5555-5555-5555-555555555555",
        "device_uuid": _DEVICE,
        "job_type": "document_podcast",
        "resource_id": _OLD_PODCAST_ID,
        "status": status,
        "metadata": {"tts_voice": "Elias", "speech_rate": "normal"},
        "created_at": "2026-01-01T00:00:00+00:00",
        "updated_at": updated_at,
    }


class DocumentPodcastStaleRecoveryTest(unittest.TestCase):
    def setUp(self):
        app = FastAPI()
        app.include_router(documents_api.router)
        app.dependency_overrides[get_device_uuid] = lambda: _DEVICE
        self.client = TestClient(app)

    def test_latest_marks_stale_pending_podcast_failed(self):
        fake_client = _FakeSupabaseClient([_podcast_row(status="pending")])
        with patch.object(documents_api, "get_supabase_client", return_value=fake_client):
            response = self.client.get(f"/api/v1/documents/{_DOC_ID}/podcast/latest")

        self.assertEqual(response.status_code, 200)
        payload = response.json()
        self.assertEqual(payload["podcast_id"], _OLD_PODCAST_ID)
        self.assertEqual(payload["status"], "failed")
        self.assertEqual(payload["error_code"], "DOC_PODCAST_STALE")
        self.assertEqual(fake_client.tables["document_podcasts"][0]["status"], "failed")

    def test_generate_after_stale_podcast_creates_new_task_instead_of_409(self):
        fake_client = _FakeSupabaseClient([_podcast_row(status="pending")])
        transcript = [
            {
                "id": "seg-1",
                "speaker": "A",
                "text": "摘要",
                "source_doc_id": _DOC_ID,
                "source_paragraph_id": None,
                "source_paragraph_index": 0,
            }
        ]
        with (
            patch.object(documents_api, "get_supabase_client", return_value=fake_client),
            patch.object(
                documents_api,
                "_build_single_doc_theme_script_and_transcript",
                return_value=("端侧 QA 测试文档", "Host A: 摘要", transcript),
            ),
            patch.object(documents_api, "_generate_audio_and_update_document_podcast") as mock_generate,
        ):
            response = self.client.post(f"/api/v1/documents/{_DOC_ID}/podcast/generate", json={})

        self.assertEqual(response.status_code, 201)
        payload = response.json()
        self.assertEqual(payload["podcast_id"], _NEW_PODCAST_ID)
        self.assertEqual(payload["status"], "pending")
        self.assertEqual(fake_client.tables["document_podcasts"][0]["status"], "failed")
        self.assertEqual(len(fake_client.tables["document_podcasts"]), 2)
        mock_generate.assert_called_once()

    def test_generate_after_stale_podcast_replays_existing_background_job(self):
        fake_client = _FakeSupabaseClient(
            [_podcast_row(status="pending")],
            [_background_job_row(status="pending")],
        )
        with (
            patch.object(documents_api, "get_supabase_client", return_value=fake_client),
            patch.object(documents_api, "_generate_audio_and_update_document_podcast") as mock_generate,
        ):
            response = self.client.post(f"/api/v1/documents/{_DOC_ID}/podcast/generate", json={})

        self.assertEqual(response.status_code, 201)
        payload = response.json()
        self.assertEqual(payload["podcast_id"], _OLD_PODCAST_ID)
        self.assertEqual(payload["status"], "pending")
        self.assertEqual(len(fake_client.tables["document_podcasts"]), 1)
        self.assertEqual(fake_client.tables["document_podcasts"][0]["status"], "pending")
        self.assertEqual(fake_client.tables["background_jobs"][0]["status"], "processing")
        self.assertEqual(fake_client.tables["background_jobs"][0]["metadata"]["replay_count"], 1)
        mock_generate.assert_called_once()

    def test_fresh_pending_podcast_retry_returns_same_task_without_duplicate_generation(self):
        fresh = _podcast_row(status="pending", created_at=datetime.now(timezone.utc).isoformat())
        fake_client = _FakeSupabaseClient([fresh])
        with (
            patch.object(documents_api, "get_supabase_client", return_value=fake_client),
            patch.object(documents_api, "_generate_audio_and_update_document_podcast") as mock_generate,
        ):
            response = self.client.post(f"/api/v1/documents/{_DOC_ID}/podcast/generate", json={})

        self.assertEqual(response.status_code, 201)
        self.assertEqual(response.json()["podcast_id"], fresh["id"])
        self.assertEqual(fake_client.tables["document_podcasts"][0]["status"], "pending")
        self.assertEqual(len(fake_client.tables["document_podcasts"]), 1)
        mock_generate.assert_not_called()

    def test_force_regenerate_lost_response_returns_same_ready_podcast(self):
        key = "55555555-5555-5555-5555-555555555555"
        ready = _podcast_row(status="ready", created_at=datetime.now(timezone.utc).isoformat())
        ready["idempotency_key"] = key
        ready["audio_url"] = "https://example.test/podcast.mp3"
        fake_client = _FakeSupabaseClient([ready])
        with (
            patch.object(documents_api, "get_supabase_client", return_value=fake_client),
            patch.object(documents_api, "_generate_audio_and_update_document_podcast") as mock_generate,
        ):
            response = self.client.post(
                f"/api/v1/documents/{_DOC_ID}/podcast/generate",
                json={"force_regenerate": True},
                headers={"X-Idempotency-Key": key},
            )
        self.assertEqual(response.status_code, 201)
        self.assertEqual(response.json()["podcast_id"], ready["id"])
        self.assertEqual(len(fake_client.tables["document_podcasts"]), 1)
        mock_generate.assert_not_called()


if __name__ == "__main__":
    unittest.main()
