import unittest
from unittest.mock import patch

from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api.v1 import documents as documents_api
from app.api.v1 import reader_qa as reader_qa_api
from app.core.deps import get_device_uuid
from app.core.errors import internal_error, sse_error_payload


_VALID_UUID = "11111111-1111-1111-1111-111111111111"


class _FakeResult:
    def __init__(self, data):
        self.data = data


class _FakeUpdateQuery:
    def __init__(self):
        self.payload = None
        self.filters = []

    def update(self, payload):
        self.payload = payload
        return self

    def eq(self, column, value):
        self.filters.append((column, value))
        return self

    def execute(self):
        return _FakeResult([self.payload])


class _FakeTable:
    def __init__(self, query):
        self.query = query

    def update(self, payload):
        return self.query.update(payload)


class _FakeClient:
    def __init__(self):
        self.table_name = None
        self.query = _FakeUpdateQuery()

    def table(self, name):
        self.table_name = name
        return _FakeTable(self.query)


class ErrorHelpersTest(unittest.TestCase):
    def test_internal_error_hides_raw_exception(self):
        err = internal_error(RuntimeError("supabase table secret boom"), label="Boom")
        self.assertEqual(err.status_code, 500)
        self.assertNotIn("secret boom", str(err.detail))
        self.assertEqual(err.detail["code"], "internal_error")
        self.assertTrue(err.detail["trace_id"])

    def test_internal_error_respects_status_code(self):
        err = internal_error(RuntimeError("x"), label="L", status_code=502)
        self.assertEqual(err.status_code, 502)

    def test_sse_error_payload_hides_raw_exception(self):
        payload = sse_error_payload(RuntimeError("upstream dashscope response body"), label="L")
        self.assertNotIn("dashscope response body", str(payload))
        self.assertEqual(payload["code"], "internal_error")
        self.assertTrue(payload["trace_id"])


class ReaderQaInternalErrorSanitizedTest(unittest.TestCase):
    def setUp(self) -> None:
        self.key_patch = patch.object(reader_qa_api.settings, "qwen_api_key", "test-only")
        self.quota_patch = patch.object(reader_qa_api.settings, "byok_platform_free_daily_quota", -1)
        self.key_patch.start()
        self.quota_patch.start()
        app = FastAPI()
        app.include_router(reader_qa_api.router)
        app.dependency_overrides[get_device_uuid] = lambda: _VALID_UUID
        self.client = TestClient(app, raise_server_exceptions=False)

    def tearDown(self) -> None:
        self.quota_patch.stop()
        self.key_patch.stop()

    def test_endpoint_500_does_not_leak_raw_exception(self):
        payload = {
            "question": "这段讲了什么？",
            "current_doc_id": _VALID_UUID,
            "current_paragraph_id": "p1",
            "current_paragraph_text": "当前段落正文。",
            "rag_hits": [],
        }
        with patch.object(
            reader_qa_api,
            "get_supabase_client",
            side_effect=RuntimeError("relation documents_secret does not exist"),
        ):
            response = self.client.post("/api/v1/reader/qa/stream", json=payload)

        self.assertEqual(response.status_code, 500)
        self.assertNotIn("documents_secret", response.text)
        detail = response.json()["detail"]
        self.assertEqual(detail["code"], "internal_error")
        self.assertTrue(detail["trace_id"])


class DocumentPodcastErrorSanitizedTest(unittest.TestCase):
    def test_document_podcast_error_message_does_not_store_raw_exception(self):
        fake_client = _FakeClient()

        with (
            patch.object(documents_api, "get_supabase_client", return_value=fake_client),
            patch.object(
                documents_api,
                "synthesize_podcast_to_oss",
                side_effect=RuntimeError("403 token secret=sk-live-example upstream body"),
            ),
            patch.object(documents_api.logger, "exception"),
        ):
            documents_api._generate_audio_and_update_document_podcast(
                podcast_id="podcast-1",
                device_uuid=_VALID_UUID,
                script_text="Host A: recap",
            )

        self.assertEqual(fake_client.table_name, "document_podcasts")
        self.assertEqual(fake_client.query.payload["status"], "failed")
        self.assertEqual(fake_client.query.payload["error_code"], "DOC_PODCAST_TTS_AUTH")
        self.assertEqual(fake_client.query.payload["error_message"], "音频服务暂不可用，请稍后重试")
        self.assertNotIn("sk-live-example", fake_client.query.payload["error_message"])
        self.assertIn(("id", "podcast-1"), fake_client.query.filters)
        self.assertIn(("device_uuid", _VALID_UUID), fake_client.query.filters)


if __name__ == "__main__":
    unittest.main()
