import unittest
from unittest.mock import patch

from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api.v1 import rag as rag_api
from app.core.deps import get_device_uuid


_FAKE_VECTOR_IDS = ["doc-1_chunk_0", "doc-2_chunk_0", "doc-2_chunk_1"]
_FAKE_VECTOR_DOCUMENTS = ["第一篇内容", "第二篇第一块", "第二篇第二块"]
_FAKE_VECTOR_METADATAS = [
    {"device_uuid": "device-delta-1", "doc_id": "doc-1", "chunk_index": 0},
    {
        "device_uuid": "device-delta-1",
        "doc_id": "doc-2",
        "chunk_index": 0,
        "section_title": "第二篇",
        "content_type": "paragraph",
        "parse_status": "ready",
        "quality_status": "ready",
        "rag_status": "ready",
    },
    {"device_uuid": "device-delta-1", "doc_id": "doc-2", "chunk_index": 1},
]


def _fake_server_version() -> str:
    return rag_api._build_vector_sync_version(
        collection_name=rag_api.settings.chroma_collection_name,
        ids=_FAKE_VECTOR_IDS,
        documents=_FAKE_VECTOR_DOCUMENTS,
        metadatas=_FAKE_VECTOR_METADATAS,
    )


class _FakeVectorCollection:
    def __init__(self) -> None:
        self.get_calls = []

    def get(self, **kwargs):
        self.get_calls.append(kwargs)
        return {
            "ids": _FAKE_VECTOR_IDS,
            "documents": _FAKE_VECTOR_DOCUMENTS,
            "metadatas": _FAKE_VECTOR_METADATAS,
        }


class VectorSyncDeltaTest(unittest.TestCase):
    def setUp(self) -> None:
        app = FastAPI()
        app.include_router(rag_api.router)
        app.dependency_overrides[get_device_uuid] = lambda: "device-delta-1"
        self.client = TestClient(app)

    @patch.object(rag_api, "get_or_create_collection")
    def test_targeted_delta_ignores_matching_last_version(
        self,
        mock_get_or_create_collection,
    ):
        collection = _FakeVectorCollection()
        mock_get_or_create_collection.return_value = collection

        response = self.client.post(
            "/api/v1/rag/vector-sync/pull-delta",
            json={
                "last_version": _fake_server_version(),
                "doc_ids": ["doc-2"],
                "limit": 10,
            },
        )

        self.assertEqual(response.status_code, 200)
        payload = response.json()
        self.assertEqual(payload["is_full_sync"], False)
        self.assertEqual([chunk["doc_id"] for chunk in payload["chunks"]], ["doc-2", "doc-2"])
        self.assertEqual(payload["chunks"][0]["section_title"], "第二篇")
        self.assertEqual(payload["chunks"][0]["parse_status"], "ready")
        self.assertEqual(payload["chunks"][0]["quality_status"], "ready")
        self.assertEqual(payload["chunks"][0]["rag_status"], "ready")
        self.assertIsNone(payload["chunks"][1]["parse_status"])
        self.assertEqual(collection.get_calls[-1]["where"], {"$and": [{"device_uuid": "device-delta-1"}, {"rag_status": "ready"}]})

    @patch.object(rag_api, "get_or_create_collection")
    def test_empty_delta_when_version_matches_without_targets(
        self,
        mock_get_or_create_collection,
    ):
        collection = _FakeVectorCollection()
        mock_get_or_create_collection.return_value = collection

        response = self.client.post(
            "/api/v1/rag/vector-sync/pull-delta",
            json={
                "last_version": _fake_server_version(),
                "limit": 10,
            },
        )

        self.assertEqual(response.status_code, 200)
        payload = response.json()
        self.assertEqual(payload["is_full_sync"], False)
        self.assertEqual(payload["chunks"], [])
        self.assertEqual(collection.get_calls[-1]["where"], {"$and": [{"device_uuid": "device-delta-1"}, {"rag_status": "ready"}]})

    @patch.object(rag_api, "get_or_create_collection")
    def test_full_delta_supports_cursor_pagination(self, mock_get_or_create_collection):
        mock_get_or_create_collection.return_value = _FakeVectorCollection()

        first = self.client.post(
            "/api/v1/rag/vector-sync/pull-delta",
            json={"limit": 2},
        )
        self.assertEqual(first.status_code, 200)
        first_payload = first.json()
        self.assertEqual(first_payload["returned_count"], 2)
        self.assertEqual(first_payload["has_more"], True)
        self.assertEqual(first_payload["next_cursor"], "2")

        second = self.client.post(
            "/api/v1/rag/vector-sync/pull-delta",
            json={"limit": 2, "cursor": first_payload["next_cursor"]},
        )
        self.assertEqual(second.status_code, 200)
        second_payload = second.json()
        self.assertEqual(second_payload["returned_count"], 1)
        self.assertEqual(second_payload["has_more"], False)
        self.assertIsNone(second_payload["next_cursor"])

    def test_vector_sync_version_changes_when_content_changes_with_same_count(self):
        version_a = rag_api._build_vector_sync_version(
            collection_name="readverse_chunks_test",
            ids=["doc-1_chunk_0", "doc-1_chunk_1"],
            documents=["第一段旧内容", "第二段内容"],
            metadatas=[
                {"device_uuid": "device-delta-1", "doc_id": "doc-1", "chunk_index": 0},
                {"device_uuid": "device-delta-1", "doc_id": "doc-1", "chunk_index": 1},
            ],
        )
        version_b = rag_api._build_vector_sync_version(
            collection_name="readverse_chunks_test",
            ids=["doc-1_chunk_0", "doc-1_chunk_1"],
            documents=["第一段新内容", "第二段内容"],
            metadatas=[
                {"device_uuid": "device-delta-1", "doc_id": "doc-1", "chunk_index": 0},
                {"device_uuid": "device-delta-1", "doc_id": "doc-1", "chunk_index": 1},
            ],
        )

        self.assertNotEqual(version_a, version_b)

    def test_vector_sync_version_is_stable_when_chroma_order_changes(self):
        version_a = rag_api._build_vector_sync_version(
            collection_name="readverse_chunks_test",
            ids=["doc-1_chunk_0", "doc-1_chunk_1"],
            documents=["第一段内容", "第二段内容"],
            metadatas=[
                {"device_uuid": "device-delta-1", "doc_id": "doc-1", "chunk_index": 0},
                {"device_uuid": "device-delta-1", "doc_id": "doc-1", "chunk_index": 1},
            ],
        )
        version_b = rag_api._build_vector_sync_version(
            collection_name="readverse_chunks_test",
            ids=["doc-1_chunk_1", "doc-1_chunk_0"],
            documents=["第二段内容", "第一段内容"],
            metadatas=[
                {"chunk_index": 1, "doc_id": "doc-1", "device_uuid": "device-delta-1"},
                {"chunk_index": 0, "doc_id": "doc-1", "device_uuid": "device-delta-1"},
            ],
        )

        self.assertEqual(version_a, version_b)


if __name__ == "__main__":
    unittest.main()
