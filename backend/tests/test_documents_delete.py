import unittest
from unittest.mock import patch

from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api.v1 import documents as documents_api
from app.core.deps import get_device_uuid


_DEVICE = "11111111-1111-1111-1111-111111111111"
_OTHER_DEVICE = "22222222-2222-2222-2222-222222222222"
_DOC_ID = "33333333-3333-3333-3333-333333333333"


class _Result:
    def __init__(self, data):
        self.data = data


class _TableQuery:
    def __init__(self, rows):
        self._rows = rows
        self._op = "select"
        self._filters = {}
        self._in_filters = {}
        self._limit = None

    def select(self, *_args, **_kwargs):
        self._op = "select"
        return self

    def delete(self, *_args, **_kwargs):
        self._op = "delete"
        return self

    def update(self, payload):
        self._op = "update"
        self._payload = payload
        return self

    def eq(self, key, value):
        self._filters[key] = str(value)
        return self

    def in_(self, key, values):
        self._in_filters[key] = {str(value) for value in values}
        return self

    def limit(self, value):
        self._limit = int(value)
        return self

    def execute(self):
        matches = [
            row
            for row in self._rows
            if all(str(row.get(key)) == value for key, value in self._filters.items())
            and all(str(row.get(key)) in values for key, values in self._in_filters.items())
        ]
        if self._limit is not None:
            matches = matches[: self._limit]
        if self._op == "delete":
            for row in matches:
                if row in self._rows:
                    self._rows.remove(row)
        if self._op == "update":
            for row in matches:
                row.update(self._payload)
        return _Result([dict(row) for row in matches])


class _FakeSupabaseClient:
    def __init__(self):
        self.tables = {
            "documents": [
                {"id": _DOC_ID, "device_uuid": _DEVICE, "title": "待删除"},
                {"id": "44444444-4444-4444-4444-444444444444", "device_uuid": _OTHER_DEVICE, "title": "别人文档"},
            ],
            "document_podcasts": [
                {
                    "id": "pod-1",
                    "doc_id": _DOC_ID,
                    "device_uuid": _DEVICE,
                    "audio_url": f"https://readverse.oss-cn.test/podcasts/{_DEVICE}/audio.mp3",
                },
                {
                    "id": "pod-2",
                    "doc_id": _DOC_ID,
                    "device_uuid": _OTHER_DEVICE,
                    "audio_url": f"https://readverse.oss-cn.test/podcasts/{_OTHER_DEVICE}/audio.mp3",
                },
            ],
            "background_jobs": [
                {
                    "id": "job-parse",
                    "device_uuid": _DEVICE,
                    "job_type": "document_parse",
                    "resource_id": _DOC_ID,
                },
                {
                    "id": "job-podcast",
                    "device_uuid": _DEVICE,
                    "job_type": "document_podcast",
                    "resource_id": "pod-1",
                },
                {
                    "id": "job-other-device",
                    "device_uuid": _OTHER_DEVICE,
                    "job_type": "document_podcast",
                    "resource_id": "pod-2",
                },
            ],
        }

    def table(self, name):
        return _TableQuery(self.tables[name])


class _FailingChildTableClient(_FakeSupabaseClient):
    def __init__(self, failing_table):
        super().__init__()
        self.failing_table = failing_table

    def table(self, name):
        if name == self.failing_table:
            raise RuntimeError("database unavailable")
        return super().table(name)


class _FakeCollection:
    def __init__(self):
        self.deleted_ids = []

    def get(self, **_kwargs):
        return {
            "ids": ["keep_chunk", f"{_DOC_ID}_chunk_0", f"{_DOC_ID}_chunk_1"],
            "metadatas": [
                {"device_uuid": _OTHER_DEVICE, "doc_id": _DOC_ID},
                {"device_uuid": _DEVICE, "doc_id": _DOC_ID},
                {"device_uuid": _DEVICE, "doc_id": _DOC_ID},
            ],
        }

    def delete(self, ids):
        self.deleted_ids.extend(ids)


class DocumentDeleteTest(unittest.TestCase):
    @patch.object(documents_api, "delete_file_by_public_url", return_value=True)
    def test_source_cleanup_uses_owned_prefixes_for_images_and_voice(self, mock_delete):
        document = {
            "id": _DOC_ID,
            "document_type": "voice_note",
            "raw_content": f"【语音速记】\n原始语音：https://bucket.test/voice-notes/{_DEVICE}/clip.webm",
            "image_assets": [{"image_url": "https://bucket.test/mineru-images/page.png"}],
        }
        count = documents_api._delete_document_source_objects(
            client=_FakeSupabaseClient(), device_uuid=_DEVICE, document=document,
        )
        self.assertEqual(count, 2)
        self.assertEqual(
            [call.kwargs["allowed_prefix"] for call in mock_delete.call_args_list],
            ["mineru-images/", f"voice-notes/{_DEVICE}/"],
        )

    def setUp(self) -> None:
        app = FastAPI()
        app.include_router(documents_api.router)
        app.dependency_overrides[get_device_uuid] = lambda: _DEVICE
        self.client = TestClient(app)
        with documents_api._UPLOAD_TASKS_LOCK:
            documents_api._UPLOAD_TASKS.clear()

    def tearDown(self) -> None:
        with documents_api._UPLOAD_TASKS_LOCK:
            documents_api._UPLOAD_TASKS.clear()

    @patch.object(documents_api, "delete_file_by_public_url")
    @patch.object(documents_api, "get_or_create_collection")
    @patch.object(documents_api, "get_supabase_client")
    def test_delete_document_removes_owned_row_podcasts_vectors_and_tasks(
        self,
        mock_get_supabase_client,
        mock_get_collection,
        mock_delete_audio,
    ):
        fake_db = _FakeSupabaseClient()
        fake_collection = _FakeCollection()
        mock_get_supabase_client.return_value = fake_db
        mock_get_collection.return_value = fake_collection
        mock_delete_audio.return_value = True
        with documents_api._UPLOAD_TASKS_LOCK:
            documents_api._UPLOAD_TASKS["task-1"] = {"task_id": "task-1", "doc_id": _DOC_ID}

        response = self.client.delete(f"/api/v1/documents/{_DOC_ID}")

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["deleted_vector_count"], 2)
        self.assertEqual(fake_collection.deleted_ids, [f"{_DOC_ID}_chunk_0", f"{_DOC_ID}_chunk_1"])
        mock_delete_audio.assert_called_once_with(
            f"https://readverse.oss-cn.test/podcasts/{_DEVICE}/audio.mp3",
            allowed_prefix=f"podcasts/{_DEVICE}/",
        )
        self.assertFalse(any(row["id"] == _DOC_ID for row in fake_db.tables["documents"]))
        self.assertFalse(any(row["id"] == "pod-1" for row in fake_db.tables["document_podcasts"]))
        self.assertTrue(any(row["id"] == "pod-2" for row in fake_db.tables["document_podcasts"]))
        self.assertFalse(any(row["id"] == "job-parse" for row in fake_db.tables["background_jobs"]))
        self.assertFalse(any(row["id"] == "job-podcast" for row in fake_db.tables["background_jobs"]))
        self.assertTrue(any(row["id"] == "job-other-device" for row in fake_db.tables["background_jobs"]))
        with documents_api._UPLOAD_TASKS_LOCK:
            self.assertNotIn("task-1", documents_api._UPLOAD_TASKS)

    @patch.object(documents_api, "enqueue_pending_object_deletion_from_public_url", return_value=True)
    @patch.object(documents_api, "delete_file_by_public_url", side_effect=RuntimeError("oss down"))
    @patch.object(documents_api, "get_or_create_collection")
    @patch.object(documents_api, "get_supabase_client")
    def test_delete_document_continues_when_audio_object_delete_fails(
        self,
        mock_get_supabase_client,
        mock_get_collection,
        _mock_delete_audio,
        mock_enqueue_deletion,
    ):
        fake_db = _FakeSupabaseClient()
        mock_get_supabase_client.return_value = fake_db
        mock_get_collection.return_value = _FakeCollection()

        with self.assertLogs(documents_api.logger.name, level="WARNING") as logs:
            response = self.client.delete(f"/api/v1/documents/{_DOC_ID}")

        self.assertEqual(response.status_code, 200)
        self.assertIn("Podcast audio OSS deletion failed", "\n".join(logs.output))
        mock_enqueue_deletion.assert_called_once()
        self.assertEqual(
            mock_enqueue_deletion.call_args.kwargs["object_url"],
            f"https://readverse.oss-cn.test/podcasts/{_DEVICE}/audio.mp3",
        )
        self.assertEqual(mock_enqueue_deletion.call_args.kwargs["allowed_prefix"], f"podcasts/{_DEVICE}/")
        self.assertFalse(any(row["id"] == _DOC_ID for row in fake_db.tables["documents"]))
        self.assertFalse(any(row["id"] == "pod-1" for row in fake_db.tables["document_podcasts"]))

    @patch.object(documents_api, "get_or_create_collection")
    @patch.object(documents_api, "get_supabase_client")
    def test_child_table_failure_keeps_tombstone_and_document_row(
        self, mock_get_supabase_client, mock_get_collection,
    ):
        fake_db = _FailingChildTableClient("document_study_guides")
        mock_get_supabase_client.return_value = fake_db
        mock_get_collection.return_value = _FakeCollection()

        response = self.client.delete(f"/api/v1/documents/{_DOC_ID}")

        self.assertEqual(response.status_code, 503)
        row = next(row for row in fake_db.tables["documents"] if row["id"] == _DOC_ID)
        self.assertEqual(row["parse_status"], "deleting")

    @patch.object(documents_api, "enqueue_pending_object_deletion_from_key", return_value=False)
    @patch.object(documents_api, "delete_file_by_object_key", side_effect=RuntimeError("oss down"))
    @patch.object(documents_api, "get_or_create_collection")
    @patch.object(documents_api, "get_supabase_client")
    def test_uncompensated_original_delete_keeps_document_row(
        self, mock_get_supabase_client, mock_get_collection, _mock_delete, _mock_enqueue,
    ):
        fake_db = _FakeSupabaseClient()
        fake_db.tables["documents"][0]["source_object_key"] = f"sources/{_DEVICE}/{_DOC_ID}.pdf"
        mock_get_supabase_client.return_value = fake_db
        mock_get_collection.return_value = _FakeCollection()

        response = self.client.delete(f"/api/v1/documents/{_DOC_ID}")

        self.assertEqual(response.status_code, 503)
        self.assertTrue(any(row["id"] == _DOC_ID for row in fake_db.tables["documents"]))
        row = next(row for row in fake_db.tables["documents"] if row["id"] == _DOC_ID)
        self.assertEqual(row["parse_status"], "deleting")

    @patch.object(documents_api, "get_or_create_collection")
    @patch.object(documents_api, "get_supabase_client")
    def test_delete_missing_document_returns_404_without_vector_delete(
        self,
        mock_get_supabase_client,
        mock_get_collection,
    ):
        fake_db = _FakeSupabaseClient()
        fake_db.tables["documents"] = []
        mock_get_supabase_client.return_value = fake_db

        response = self.client.delete(f"/api/v1/documents/{_DOC_ID}")

        self.assertEqual(response.status_code, 404)
        mock_get_collection.assert_not_called()


if __name__ == "__main__":
    unittest.main()
