import unittest
from unittest.mock import patch

from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api.v1.documents import router as documents_router
from app.core.deps import get_device_uuid


class _FakeTable:
    def __init__(self, existing_rows=None, fail_preview_select: bool = False) -> None:
        self.payload = None
        self.last_insert_payload = None
        self.existing_rows = existing_rows or []
        self.fail_preview_select = fail_preview_select
        self.filters = {}
        self.limit_count = None
        self.range_start = None
        self.range_end = None
        self.selected_fields = ""
        self.select_calls: list[str] = []

    def select(self, fields):
        self.payload = None
        self.filters = {}
        self.limit_count = None
        self.range_start = None
        self.range_end = None
        self.selected_fields = str(fields)
        self.select_calls.append(self.selected_fields)
        return self

    def eq(self, key, value):
        self.filters[key] = value
        return self

    def limit(self, count):
        self.limit_count = count
        return self

    def range(self, start, end):
        self.range_start = start
        self.range_end = end
        return self

    def order(self, *_args, **_kwargs):
        return self

    def insert(self, payload):
        self.payload = payload
        self.last_insert_payload = payload
        return self

    def execute(self):
        if self.payload is None:
            if self.fail_preview_select and "content_preview" in self.selected_fields:
                raise RuntimeError("column documents.content_preview does not exist")
            rows = [
                row
                for row in self.existing_rows
                if all(row.get(key) == value for key, value in self.filters.items())
            ]
            if self.limit_count is not None:
                rows = rows[: self.limit_count]
            if self.range_start is not None and self.range_end is not None:
                rows = rows[self.range_start : self.range_end + 1]
            return type("Result", (), {"data": rows})()

        payload = self.payload or {}
        return type(
            "Result",
            (),
            {
                "data": [
                    {
                        "id": "11111111-1111-1111-1111-111111111111",
                        "device_uuid": "device-link-1",
                        "title": payload.get("title", "链接导入标题"),
                        "raw_content": payload.get("raw_content", "# 链接导入标题\n\n正文段落"),
                        "document_type": payload.get("document_type", "link"),
                        "parse_status": payload.get("parse_status", "ready"),
                        "source_url": payload.get("source_url", "https://example.com/article"),
                        "created_at": "2026-04-10T00:00:00+00:00",
                    }
                ]
            },
        )()


class _FakeSupabaseClient:
    def __init__(self, existing_rows=None, fail_preview_select: bool = False) -> None:
        self.table_client = _FakeTable(existing_rows=existing_rows, fail_preview_select=fail_preview_select)

    def table(self, _name: str):
        return self.table_client


class ImportLinkDocumentApiTest(unittest.TestCase):
    def setUp(self) -> None:
        self.active_document_patch = patch("app.api.v1.documents._document_accepts_vectors", return_value=True)
        self.active_document_patch.start()
        app = FastAPI()
        app.include_router(documents_router)
        app.dependency_overrides[get_device_uuid] = lambda: "device-link-1"
        self.client = TestClient(app)

    def tearDown(self) -> None:
        self.active_document_patch.stop()

    @patch("app.api.v1.documents.fetch_clean_markdown")
    @patch("app.api.v1.documents.get_supabase_client")
    @patch("app.api.v1.documents.chunk_and_store")
    def test_import_link_document_returns_ready_doc(
        self,
        mock_chunk_and_store,
        mock_get_supabase_client,
        mock_fetch_clean_markdown,
    ):
        mock_fetch_clean_markdown.return_value = (
            "# 链接导入标题\n\n"
            "移动端阅读体验需要在检索延迟、提示频率和上下文连续性之间取得平衡。"
            "当用户滚动到新的段落时，系统可以延迟触发检索，并使用本地缓存减少重复请求。"
            "如果返回结果过多，还需要通过重排模型筛掉泛相关片段，只保留真正支持当前问题的证据。"
            "这类设计能够让阅读助手保持低打扰，同时保留足够强的解释能力。"
            "同时，系统需要记录候选数量、重排是否成功、最终返回数量和接口延迟，方便后续质量治理。"
            "当网络较慢或重排失败时，服务可以回退到 embedding 原始排序，保证用户仍然能够获得基础联想。"
        )
        mock_chunk_and_store.return_value = {
            "doc_id": "11111111-1111-1111-1111-111111111111",
            "chunk_count": 4,
            "collection_count": 12,
        }
        fake_client = _FakeSupabaseClient()
        mock_get_supabase_client.return_value = fake_client

        response = self.client.post(
            "/api/v1/documents/import-link",
            json={"url": "https://example.com/article"},
        )

        self.assertEqual(response.status_code, 201)
        payload = response.json()
        self.assertEqual(payload["doc_id"], "11111111-1111-1111-1111-111111111111")
        self.assertEqual(payload["status"], "ready")
        self.assertEqual(payload["document_type"], "link")
        self.assertEqual(payload["quality_status"], "ready")
        self.assertEqual(payload["rag_status"], "ready")
        self.assertEqual(payload["vector_chunk_count"], 4)
        self.assertEqual(payload["vector_collection_count"], 12)
        self.assertEqual(fake_client.table_client.last_insert_payload["parse_status"], "ready")
        # WF-Q2: ready 文档也落库 quality_status，但无降级原因码。
        self.assertEqual(fake_client.table_client.last_insert_payload["quality_status"], "ready")
        self.assertIsNone(fake_client.table_client.last_insert_payload["quality_reason_code"])
        mock_chunk_and_store.assert_called_once()
        kwargs = mock_chunk_and_store.call_args.kwargs
        self.assertEqual(kwargs["device_uuid"], "device-link-1")
        self.assertEqual(kwargs["doc_id"], "11111111-1111-1111-1111-111111111111")
        self.assertEqual(kwargs["source_url"], "https://example.com/article")
        self.assertIn("链接导入标题", kwargs["markdown_text"])

    @patch("app.api.v1.documents.fetch_clean_markdown")
    @patch("app.api.v1.documents.get_supabase_client")
    @patch("app.api.v1.documents.chunk_and_store")
    def test_import_link_document_degrades_protected_page(
        self,
        mock_chunk_and_store,
        mock_get_supabase_client,
        mock_fetch_clean_markdown,
    ):
        mock_fetch_clean_markdown.return_value = "# 请先登录\n\n登录后查看完整内容\n验证码登录\n注册账号"
        fake_client = _FakeSupabaseClient()
        mock_get_supabase_client.return_value = fake_client

        response = self.client.post(
            "/api/v1/documents/import-link",
            json={"url": "https://example.com/private"},
        )

        self.assertEqual(response.status_code, 201)
        payload = response.json()
        self.assertEqual(payload["status"], "degraded")
        self.assertEqual(payload["quality_status"], "degraded")
        self.assertEqual(payload["quality_reason_code"], "login_required")
        self.assertEqual(payload["rag_status"], "skipped")
        self.assertEqual(payload["rag_error_code"], "quality_degraded_skipped")
        self.assertIsNone(payload["vector_chunk_count"])
        self.assertEqual(fake_client.table_client.last_insert_payload["parse_status"], "degraded")
        self.assertIn("未能抓取完整网页正文，仅保留了抓取记录。", fake_client.table_client.last_insert_payload["raw_content"])
        self.assertIn("- 原因：", fake_client.table_client.last_insert_payload["raw_content"])
        self.assertIn("- 原因码：login_required", fake_client.table_client.last_insert_payload["raw_content"])
        # WF-Q2: 降级原因/原因码结构化落库，不再只藏在占位正文里。
        self.assertEqual(fake_client.table_client.last_insert_payload["quality_status"], "degraded")
        self.assertEqual(fake_client.table_client.last_insert_payload["quality_reason_code"], "login_required")
        self.assertTrue(fake_client.table_client.last_insert_payload["quality_reason"])
        mock_chunk_and_store.assert_not_called()

    @patch("app.api.v1.documents.fetch_clean_markdown")
    @patch("app.api.v1.documents.get_supabase_client")
    @patch("app.api.v1.documents.chunk_and_store")
    def test_import_link_document_cleans_comment_and_qr_noise(
        self,
        mock_chunk_and_store,
        mock_get_supabase_client,
        mock_fetch_clean_markdown,
    ):
        mock_fetch_clean_markdown.return_value = (
            "# 移动应用阅读体验研究\n\n"
            "移动端阅读体验需要在有限屏幕里组织正文、批注和 AI 解释。"
            "系统应优先让用户看到文章本身，并在必要时提供低打扰的知识问答入口。"
            "当用户提出问题时，检索链路应该只引用正文证据，不应把评论区、扫码关注或营销提示作为答案来源。"
            "这有助于降低幻觉，并让摘要、TTS 和 RAG 都围绕真实阅读材料展开。"
            "同时，导入链路需要记录清洗策略和质量状态，方便后续复盘网页抓取效果。"
            "如果正文中包含图表、公式或关键配图，系统应该继续保留这些材料；只有二维码、关注引导、评论回复和表情灌水才应被过滤。"
            "这样用户打开文章时看到的是干净的阅读材料，而不是网页平台附带的交互噪声。\n\n"
            "![扫码关注公众号](https://cdn.example.com/qrcode.png)\n\n"
            "长按识别二维码，关注公众号获取更多资料。\n\n"
            "## 热门评论\n\n"
            "网友A：哈哈哈哈。\n\n"
            "网友B：😂😂😂"
        )
        mock_chunk_and_store.return_value = {
            "doc_id": "11111111-1111-1111-1111-111111111111",
            "chunk_count": 3,
            "collection_count": 9,
        }
        fake_client = _FakeSupabaseClient()
        mock_get_supabase_client.return_value = fake_client

        response = self.client.post(
            "/api/v1/documents/import-link",
            json={"url": "https://example.com/mobile-reading"},
        )

        self.assertEqual(response.status_code, 201)
        payload = response.json()
        stored_content = fake_client.table_client.last_insert_payload["raw_content"]
        self.assertEqual(payload["status"], "ready")
        self.assertEqual(payload["rag_status"], "ready")
        self.assertIn("移动端阅读体验", stored_content)
        self.assertNotIn("长按识别二维码", stored_content)
        self.assertNotIn("qrcode.png", stored_content)
        self.assertNotIn("热门评论", stored_content)
        self.assertNotIn("网友A", stored_content)
        mock_chunk_and_store.assert_called_once()
        self.assertNotIn("热门评论", mock_chunk_and_store.call_args.kwargs["markdown_text"])

    @patch("app.api.v1.documents.get_supabase_client")
    @patch("app.api.v1.documents.fetch_clean_markdown")
    def test_import_link_document_reuses_existing_source_url(self, mock_fetch_clean_markdown, mock_get_supabase_client):
        fake_client = _FakeSupabaseClient(
            existing_rows=[
                {
                    "id": "22222222-2222-2222-2222-222222222222",
                    "device_uuid": "device-link-1",
                    "title": "已有链接",
                    "raw_content": "# 已有链接\n\n正文",
                    "document_type": "link",
                    "parse_status": "ready",
                    "source_url": "https://baidu.com",
                    "created_at": "2026-04-10T00:00:00+00:00",
                }
            ]
        )
        mock_get_supabase_client.return_value = fake_client

        response = self.client.post(
            "/api/v1/documents/import-link",
            json={"url": "https://baidu.com"},
        )

        self.assertEqual(response.status_code, 201)
        payload = response.json()
        self.assertEqual(payload["doc_id"], "22222222-2222-2222-2222-222222222222")
        self.assertEqual(payload["source_url"], "https://baidu.com")
        self.assertIsNone(fake_client.table_client.payload)
        mock_fetch_clean_markdown.assert_not_called()

    @patch("app.api.v1.documents.get_supabase_client")
    def test_list_documents_returns_structured_quality_reason_code(self, mock_get_supabase_client):
        # WF-Q2: 列表接口直接返回结构化 quality_reason_code，前端无需正则解析占位正文。
        # 占位正文里的原因码（too_short）与结构化列（login_required）故意不同，
        # 以证明返回值取自数据库列、而非解析散文。
        fake_client = _FakeSupabaseClient(
            existing_rows=[
                {
                    "id": "33333333-3333-3333-3333-333333333333",
                    "device_uuid": "device-link-1",
                    "title": "降级网页",
                    "raw_content": "# 网页导入需手动处理\n\n- 原因码：too_short",
                    "document_type": "link",
                    "parse_status": "degraded",
                    "quality_status": "degraded",
                    "quality_reason": "目标页面需要登录后才能查看正文",
                    "quality_reason_code": "login_required",
                    "source_url": "https://example.com/private",
                    "created_at": "2026-04-10T00:00:00+00:00",
                }
            ]
        )
        mock_get_supabase_client.return_value = fake_client

        response = self.client.get("/api/v1/documents/")

        self.assertEqual(response.status_code, 200)
        items = response.json()
        self.assertEqual(len(items), 1)
        self.assertEqual(items[0]["quality_status"], "degraded")
        self.assertEqual(items[0]["quality_reason_code"], "login_required")
        self.assertEqual(items[0]["quality_reason"], "目标页面需要登录后才能查看正文")

    @patch("app.api.v1.documents.get_supabase_client")
    def test_list_documents_paginates_and_returns_preview_content(self, mock_get_supabase_client):
        long_content = "段落" * 900
        fake_client = _FakeSupabaseClient(
            existing_rows=[
                {
                    "id": "44444444-4444-4444-4444-444444444444",
                    "device_uuid": "device-link-1",
                    "title": "长文一",
                    "raw_content": long_content,
                    "document_type": "text",
                    "parse_status": "ready",
                    "created_at": "2026-04-11T00:00:00+00:00",
                },
                {
                    "id": "55555555-5555-5555-5555-555555555555",
                    "device_uuid": "device-link-1",
                    "title": "长文二",
                    "raw_content": "完整短文",
                    "document_type": "text",
                    "parse_status": "ready",
                    "created_at": "2026-04-10T00:00:00+00:00",
                },
            ]
        )
        mock_get_supabase_client.return_value = fake_client

        response = self.client.get("/api/v1/documents/?limit=1&offset=0")

        self.assertEqual(response.status_code, 200)
        items = response.json()
        self.assertEqual(len(items), 1)
        self.assertEqual(items[0]["id"], "44444444-4444-4444-4444-444444444444")
        self.assertLess(len(items[0]["raw_content"]), len(long_content))
        self.assertEqual(items[0]["content_is_preview"], True)
        self.assertEqual(items[0]["raw_content_length"], len(long_content))

    @patch("app.api.v1.documents.get_supabase_client")
    def test_list_documents_uses_generated_preview_columns_without_selecting_raw_content(self, mock_get_supabase_client):
        preview = "预览正文" * 80
        fake_client = _FakeSupabaseClient(
            existing_rows=[
                {
                    "id": "44444444-4444-4444-4444-444444444444",
                    "device_uuid": "device-link-1",
                    "title": "长文一",
                    "content_preview": preview,
                    "raw_content_length": 3200,
                    "document_type": "text",
                    "parse_status": "ready",
                    "created_at": "2026-04-11T00:00:00+00:00",
                },
            ]
        )
        mock_get_supabase_client.return_value = fake_client

        response = self.client.get("/api/v1/documents/?limit=1&offset=0")

        self.assertEqual(response.status_code, 200)
        items = response.json()
        self.assertEqual(items[0]["raw_content"], preview)
        self.assertEqual(items[0]["content_preview"], preview)
        self.assertEqual(items[0]["content_is_preview"], True)
        self.assertEqual(items[0]["raw_content_length"], 3200)
        list_select = next(call for call in fake_client.table_client.select_calls if "content_preview" in call)
        selected_columns = {part.strip() for part in list_select.split(",")}
        self.assertIn("content_preview", selected_columns)
        self.assertIn("raw_content_length", selected_columns)
        self.assertNotIn("raw_content", selected_columns)

    @patch("app.api.v1.documents.get_supabase_client")
    def test_list_documents_falls_back_when_preview_columns_are_missing(self, mock_get_supabase_client):
        long_content = "旧库正文" * 500
        fake_client = _FakeSupabaseClient(
            existing_rows=[
                {
                    "id": "44444444-4444-4444-4444-444444444444",
                    "device_uuid": "device-link-1",
                    "title": "旧库长文",
                    "raw_content": long_content,
                    "document_type": "text",
                    "parse_status": "ready",
                    "created_at": "2026-04-11T00:00:00+00:00",
                },
            ],
            fail_preview_select=True,
        )
        mock_get_supabase_client.return_value = fake_client

        response = self.client.get("/api/v1/documents/?limit=1&offset=0")

        self.assertEqual(response.status_code, 200)
        items = response.json()
        self.assertLess(len(items[0]["raw_content"]), len(long_content))
        self.assertEqual(items[0]["content_is_preview"], True)
        self.assertEqual(items[0]["raw_content_length"], len(long_content))
        self.assertTrue(any("content_preview" in call for call in fake_client.table_client.select_calls))
        fallback_columns = {part.strip() for part in fake_client.table_client.select_calls[-1].split(",")}
        self.assertIn("raw_content", fallback_columns)
        self.assertIn("document_type", fallback_columns)
        self.assertIn("quality_reason_code", fallback_columns)
        self.assertNotIn("content_preview", fallback_columns)

    @patch("app.api.v1.documents.get_supabase_client")
    def test_get_document_returns_full_content_for_current_device_only(self, mock_get_supabase_client):
        full_content = "完整正文" * 700
        fake_client = _FakeSupabaseClient(
            existing_rows=[
                {
                    "id": "66666666-6666-6666-6666-666666666666",
                    "device_uuid": "device-link-1",
                    "title": "我的长文",
                    "raw_content": full_content,
                    "document_type": "text",
                    "parse_status": "ready",
                    "created_at": "2026-04-10T00:00:00+00:00",
                },
                {
                    "id": "77777777-7777-7777-7777-777777777777",
                    "device_uuid": "other-device",
                    "title": "别人长文",
                    "raw_content": "不应返回",
                    "document_type": "text",
                    "parse_status": "ready",
                    "created_at": "2026-04-10T00:00:00+00:00",
                },
            ]
        )
        mock_get_supabase_client.return_value = fake_client

        response = self.client.get("/api/v1/documents/66666666-6666-6666-6666-666666666666")

        self.assertEqual(response.status_code, 200)
        payload = response.json()
        self.assertEqual(payload["raw_content"], full_content)
        self.assertEqual(payload["content_is_preview"], False)
        self.assertEqual(payload["raw_content_length"], len(full_content))

        missing_response = self.client.get("/api/v1/documents/77777777-7777-7777-7777-777777777777")
        self.assertEqual(missing_response.status_code, 404)


if __name__ == "__main__":
    unittest.main()
