import unittest
from unittest.mock import patch

from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient

from app.api.v1 import reader_qa as reader_qa_api
from app.core.deps import ensure_uuid, get_device_uuid


_VALID_UUID = "11111111-1111-1111-1111-111111111111"


def _qa_payload(**overrides):
    payload = {
        "question": "这段讲了什么？",
        "current_doc_id": _VALID_UUID,
        "current_paragraph_id": "p1",
        "current_paragraph_text": "当前段落正文。",
        "rag_hits": [],
    }
    payload.update(overrides)
    return payload


class EnsureUuidTest(unittest.TestCase):
    def test_accepts_valid_uuid_and_returns_original(self):
        self.assertEqual(ensure_uuid(_VALID_UUID, field="x"), _VALID_UUID)

    def test_rejects_non_uuid_with_400(self):
        with self.assertRaises(HTTPException) as ctx:
            ensure_uuid("doc-current", field="doc_id")
        self.assertEqual(ctx.exception.status_code, 400)


class GetDeviceUuidTest(unittest.TestCase):
    def test_accepts_valid_uuid(self):
        from app.core.config import settings
        with patch.object(settings, "device_secret_auth_required", False):
            self.assertEqual(get_device_uuid(_VALID_UUID), _VALID_UUID)

    def test_missing_header_returns_400(self):
        with self.assertRaises(HTTPException) as ctx:
            get_device_uuid(None)
        self.assertEqual(ctx.exception.status_code, 400)

    def test_non_uuid_header_returns_400(self):
        with self.assertRaises(HTTPException) as ctx:
            get_device_uuid("not-a-uuid")
        self.assertEqual(ctx.exception.status_code, 400)


class ReaderQaEndpointValidationTest(unittest.TestCase):
    def setUp(self) -> None:
        app = FastAPI()
        app.include_router(reader_qa_api.router)
        app.dependency_overrides[get_device_uuid] = lambda: _VALID_UUID
        self.client = TestClient(app)

    def test_invalid_current_doc_id_rejected_before_db(self):
        # 非 UUID 的 current_doc_id 在到 Supabase 前就被 400 拦掉（不触发 PostgREST 报错泄露）。
        response = self.client.post(
            "/api/v1/reader/qa/stream",
            json=_qa_payload(current_doc_id="doc-current"),
        )
        self.assertEqual(response.status_code, 400)

    def test_invalid_rag_hit_doc_id_rejected_before_db(self):
        response = self.client.post(
            "/api/v1/reader/qa/stream",
            json=_qa_payload(
                rag_hits=[{"doc_id": "not-a-uuid", "content": "片段", "score": 0.5}]
            ),
        )
        self.assertEqual(response.status_code, 400)

    def test_missing_api_key_returns_503_before_streaming(self):
        # WC-Q5：缺 QWEN_API_KEY 时在流式开始前返回 503，而非流到一半报错。
        with patch.multiple(reader_qa_api.settings, qwen_api_key="", byok_platform_free_daily_quota=-1):
            response = self.client.post("/api/v1/reader/qa/stream", json=_qa_payload())
        self.assertEqual(response.status_code, 503)

    def test_missing_byok_returns_403_when_fallback_disabled(self):
        with patch.object(reader_qa_api.settings, "byok_platform_free_daily_quota", 0):
            response = self.client.post("/api/v1/reader/qa/stream", json=_qa_payload())
        self.assertEqual(response.status_code, 403)
        self.assertEqual(response.json()["detail"]["code"], "byok_required")


if __name__ == "__main__":
    unittest.main()
