import unittest
from unittest.mock import patch
from uuid import uuid4

from fastapi import FastAPI
from fastapi.testclient import TestClient
from pydantic import ValidationError

from app.api.v1 import insight_tree as insight_tree_api
from app.schemas.insight_tree import InsightTreeEvidenceRequest


_DEVICE = "11111111-1111-4111-8111-111111111111"
_OTHER_DEVICE = "22222222-2222-4222-8222-222222222222"
_DOC_RAG_TITLE = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1"
_DOC_RAG_BODY = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2"
_DOC_OTHER = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3"


class _Result:
    def __init__(self, data):
        self.data = data


class _Query:
    def __init__(self, rows):
        self.rows = list(rows)
        self.filters: list[tuple[str, str, object]] = []
        self.selected_fields = ""
        self.limit_count: int | None = None

    def select(self, fields):
        self.selected_fields = fields
        return self

    def eq(self, column, value):
        self.filters.append(("eq", column, value))
        return self

    def in_(self, column, values):
        self.filters.append(("in", column, set(values)))
        return self

    def limit(self, value):
        self.limit_count = value
        return self

    def order(self, *_args, **_kwargs):
        return self

    def execute(self):
        rows = list(self.rows)
        for op, column, value in self.filters:
            if op == "eq":
                rows = [row for row in rows if row.get(column) == value]
            elif op == "in":
                rows = [row for row in rows if row.get(column) in value]
        if self.limit_count is not None:
            rows = rows[: self.limit_count]
        return _Result(rows)


class _FakeClient:
    def __init__(self, rows):
        self.rows = rows
        self.queries: list[_Query] = []

    def table(self, name):
        if name != "documents":
            raise AssertionError(f"unexpected table {name}")
        query = _Query(self.rows)
        self.queries.append(query)
        return query


class InsightTreeEvidenceApiTest(unittest.TestCase):
    def setUp(self):
        from app.core.config import settings
        self.auth_patch = patch.object(settings, "device_secret_auth_required", False)
        self.auth_patch.start()
        app = FastAPI()
        app.include_router(insight_tree_api.router)
        self.client = TestClient(app)

    def tearDown(self):
        self.auth_patch.stop()

    def test_evidence_doc_id_limits(self):
        ids = [str(uuid4()) for _ in range(31)]
        for count in (20, 21, 30):
            with self.subTest(count=count):
                request = InsightTreeEvidenceRequest(label="RAG", doc_ids=ids[:count])
                self.assertEqual(request.doc_ids, ids[:count])
        with self.assertRaises(ValidationError):
            InsightTreeEvidenceRequest(label="RAG", doc_ids=ids)

    def test_generated_keyword_can_request_evidence_for_all_30_documents(self):
        ids = [str(uuid4()) for _ in range(30)]
        fake_client = _FakeClient([
            dict(id=doc_id, device_uuid=_DEVICE, title="RAG", raw_content="RAG retrieval")
            for doc_id in ids
        ])
        with patch.object(insight_tree_api, "get_supabase_client", return_value=fake_client):
            response = self.client.post(
                "/api/v1/insight-tree/generate", headers={"X-Device-UUID": _DEVICE}, json={"max_nodes": 20},
            )
        self.assertEqual(response.status_code, 200)
        keywords = [node for node in response.json()["nodes"] if node["id"].startswith("k")]
        self.assertTrue(keywords)
        for node in keywords:
            request = InsightTreeEvidenceRequest(label=node["label"], doc_ids=node["doc_ids"])
            self.assertCountEqual(request.doc_ids, ids)

    def test_evidence_uses_full_documents_for_current_device_only(self):
        fake_client = _FakeClient(
            [
                {
                    "id": _DOC_RAG_TITLE,
                    "device_uuid": _DEVICE,
                    "title": "RAG 检索评测",
                    "raw_content": "标题已经命中，但正文也描述了向量召回与引用核验。",
                },
                {
                    "id": _DOC_RAG_BODY,
                    "device_uuid": _DEVICE,
                    "title": "移动阅读体验",
                    "raw_content": "第一段。\n\nRAG 应该把证据限制在当前用户文档内，并返回可核验片段。",
                },
                {
                    "id": _DOC_OTHER,
                    "device_uuid": _OTHER_DEVICE,
                    "title": "RAG 不应泄露",
                    "raw_content": "其他设备的资料不能进入当前 evidence。",
                },
            ]
        )
        with patch.object(insight_tree_api, "get_supabase_client", return_value=fake_client):
            response = self.client.post(
                "/api/v1/insight-tree/evidence",
                headers={"X-Device-UUID": _DEVICE},
                json={"label": "RAG", "doc_ids": [_DOC_RAG_BODY, _DOC_OTHER, _DOC_RAG_TITLE]},
            )

        self.assertEqual(response.status_code, 200)
        payload = response.json()
        self.assertEqual(payload["label"], "RAG")
        self.assertEqual([item["doc_id"] for item in payload["evidence"]], [_DOC_RAG_TITLE, _DOC_RAG_BODY])
        self.assertEqual(payload["evidence"][0]["relevance"], "标题命中")
        self.assertEqual(payload["evidence"][0]["paragraph_index"], 0)
        self.assertRegex(payload["evidence"][0]["paragraph_id"], r"^rvp-[0-9a-z]{7}")
        self.assertIn("RAG", payload["evidence"][1]["snippet"])
        self.assertEqual(payload["evidence"][1]["paragraph_index"], 1)
        self.assertRegex(payload["evidence"][1]["paragraph_id"], r"^rvp-[0-9a-z]{7}")
        self.assertNotIn("其他设备", "\n".join(item["snippet"] for item in payload["evidence"]))

    def test_invalid_doc_ids_are_ignored_without_database_error(self):
        fake_client = _FakeClient([])
        with patch.object(insight_tree_api, "get_supabase_client", return_value=fake_client):
            response = self.client.post(
                "/api/v1/insight-tree/evidence",
                headers={"X-Device-UUID": _DEVICE},
                json={"label": "RAG", "doc_ids": ["not-a-uuid", ""]},
            )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["evidence"], [])
        self.assertEqual(fake_client.queries, [])

    def test_generate_uses_unique_document_node_ids_for_same_uuid_prefix(self):
        fake_client = _FakeClient(
            [
                {
                    "id": _DOC_RAG_TITLE,
                    "device_uuid": _DEVICE,
                    "title": "RAG 证据回跳 A",
                    "raw_content": "RAG evidence should remain connected to the first document.",
                },
                {
                    "id": _DOC_RAG_BODY,
                    "device_uuid": _DEVICE,
                    "title": "RAG 证据回跳 B",
                    "raw_content": "RAG evidence should remain connected to the second document.",
                },
            ]
        )
        with patch.object(insight_tree_api, "get_supabase_client", return_value=fake_client):
            response = self.client.post(
                "/api/v1/insight-tree/generate",
                headers={"X-Device-UUID": _DEVICE},
                json={"max_nodes": 20},
            )

        self.assertEqual(response.status_code, 200)
        payload = response.json()
        doc_node_ids = [node["id"] for node in payload["nodes"] if node["id"].startswith("d-")]
        self.assertEqual(len(doc_node_ids), len(set(doc_node_ids)))
        self.assertIn(f"d-{_DOC_RAG_TITLE}", doc_node_ids)
        self.assertIn(f"d-{_DOC_RAG_BODY}", doc_node_ids)
        node_ids = {node["id"] for node in payload["nodes"]}
        for edge in payload["edges"]:
            self.assertIn(edge["target"], node_ids)

    def test_evidence_filters_zero_hits_word_boundaries_double_count_and_centers_snippet(self):
        long_body = ("无关背景说明。" * 25) + "核心术语 RAG 出现在长段落后半部分。" + ("补充实验说明。" * 10)
        fake_client = _FakeClient(
            [
                {
                    "id": _DOC_RAG_TITLE,
                    "device_uuid": _DEVICE,
                    "title": "纯英文测试",
                    "raw_content": "This paragraph explains typography only.",
                },
                {
                    "id": _DOC_RAG_BODY,
                    "device_uuid": _DEVICE,
                    "title": "长段落摘录测试",
                    "raw_content": long_body,
                },
                {
                    "id": _DOC_OTHER,
                    "device_uuid": _DEVICE,
                    "title": "零命中文档",
                    "raw_content": "第一段。\n\n尾。",
                },
            ]
        )
        with patch.object(insight_tree_api, "get_supabase_client", return_value=fake_client):
            response = self.client.post(
                "/api/v1/insight-tree/evidence",
                headers={"X-Device-UUID": _DEVICE},
                json={"label": "RAG", "doc_ids": [_DOC_RAG_TITLE, _DOC_RAG_BODY, _DOC_OTHER]},
            )

        self.assertEqual(response.status_code, 200)
        evidence = response.json()["evidence"]
        self.assertEqual([item["doc_id"] for item in evidence], [_DOC_RAG_BODY])
        self.assertEqual(evidence[0]["score"], 1.5)
        self.assertEqual(evidence[0]["relevance"], "正文命中")
        self.assertIn("RAG", evidence[0]["snippet"])


if __name__ == "__main__":
    unittest.main()
