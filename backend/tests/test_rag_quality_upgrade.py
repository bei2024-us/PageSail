import unittest
from pathlib import Path
from unittest.mock import MagicMock, patch

from app.api.v1.rag import RagCandidate, _select_eligible_candidates
from app.services import rerank_service
from app.services import vectorizer_service
from app.services.vectorizer_service import MAX_SENTENCE_CHARS, build_markdown_chunks, chunk_and_store


FIXTURES_DIR = Path(__file__).resolve().parent / "fixtures"


class RagQualityUpgradeTest(unittest.TestCase):
    def test_build_markdown_chunks_keeps_section_metadata(self):
        markdown = """# 移动端阅读

## RAG 增强

移动端长文阅读需要控制检索延迟，并优先召回当前问题相关证据。

- 使用小块召回
- 使用 rerank 排序

## 公式说明

| 指标 | 说明 |
| --- | --- |
| P95 | 首响延迟 |
"""

        chunks = build_markdown_chunks(markdown)

        self.assertGreaterEqual(len(chunks), 3)
        self.assertTrue(
            any(
                chunk.section_title == "移动端阅读 > RAG 增强"
                and chunk.content_type == "paragraph"
                and "控制检索延迟" in chunk.text
                for chunk in chunks
            )
        )
        self.assertTrue(any(chunk.content_type == "list" for chunk in chunks))
        self.assertTrue(any(chunk.content_type == "table" for chunk in chunks))

    def test_complex_markdown_fixture_covers_core_block_types(self):
        markdown = (FIXTURES_DIR / "markdown_chunk_complex.md").read_text(encoding="utf-8")

        chunks = build_markdown_chunks(markdown)
        content_types = {chunk.content_type for chunk in chunks}
        section_titles = {chunk.section_title for chunk in chunks}
        long_section_chunks = [
            chunk for chunk in chunks if chunk.section_title == "复赛 RAG 分块验证 > 长段落压力"
        ]

        self.assertGreaterEqual(len(chunks), 8)
        self.assertSetEqual({"paragraph", "list", "table", "blockquote", "code"}, content_types)
        self.assertIn("复赛 RAG 分块验证 > 标题层级与普通段落", section_titles)
        self.assertIn("复赛 RAG 分块验证 > 标题层级与普通段落 > 列表结构", section_titles)
        self.assertIn("复赛 RAG 分块验证 > 标题层级与普通段落 > 表格结构", section_titles)
        self.assertIn("复赛 RAG 分块验证 > 引用与代码", section_titles)
        self.assertGreaterEqual(len(long_section_chunks), 2)
        self.assertTrue(any("长段压力标记" in chunk.text for chunk in long_section_chunks))
        self.assertTrue(all(len(chunk.text) <= MAX_SENTENCE_CHARS for chunk in chunks))
        self.assertFalse(any(chunk.text.lstrip().startswith("#") for chunk in chunks))

    @patch.object(vectorizer_service, "get_or_create_collection")
    @patch.object(vectorizer_service, "embed_text_batches")
    def test_chunk_and_store_persists_complex_markdown_metadata(
        self,
        mock_embed_text_batches,
        mock_get_collection,
    ):
        markdown = (FIXTURES_DIR / "markdown_chunk_complex.md").read_text(encoding="utf-8")
        chunks = build_markdown_chunks(markdown)
        mock_embed_text_batches.return_value = [
            (0, [[0.01, 0.02, 0.03] for _chunk in chunks])
        ]
        collection = MagicMock()
        collection.get.return_value = {"ids": [], "documents": [], "metadatas": []}
        collection.count.return_value = len(chunks)
        mock_get_collection.return_value = collection

        result = chunk_and_store(
            markdown_text=markdown,
            device_uuid="device-markdown-fixture",
            doc_id="doc-markdown-fixture",
            source_url="https://example.test/markdown-fixture",
        )

        self.assertEqual(result["chunk_count"], len(chunks))
        collection.upsert.assert_called_once()
        kwargs = collection.upsert.call_args.kwargs
        metadatas = kwargs["metadatas"]
        self.assertEqual(len(metadatas), len(chunks))
        self.assertTrue(
            any(
                item["section_title"] == "复赛 RAG 分块验证 > 引用与代码"
                and item["content_type"] == "blockquote"
                for item in metadatas
            )
        )
        self.assertTrue(any(item["content_type"] == "code" for item in metadatas))
        self.assertTrue(any(item["content_type"] == "table" for item in metadatas))
        self.assertTrue(
            all(
                item["parse_status"] == "ready"
                and item["quality_status"] == "ready"
                and item["rag_status"] == "processing"
                for item in metadatas
            )
        )
        collection.update.assert_called_once()
        ready_metadatas = collection.update.call_args.kwargs["metadatas"]
        self.assertTrue(all(item["rag_status"] == "ready" for item in ready_metadatas))
        self.assertTrue(
            all(
                item["device_uuid"] == "device-markdown-fixture"
                and item["doc_id"] == "doc-markdown-fixture"
                and item["source_url"] == "https://example.test/markdown-fixture"
                for item in metadatas
            )
        )

    @patch.object(vectorizer_service, "get_or_create_collection")
    @patch.object(vectorizer_service, "embed_text_batches")
    def test_chunk_and_store_deletes_stale_chunks_after_successful_upsert(
        self,
        mock_embed_text_batches,
        mock_get_collection,
    ):
        markdown = "# 重新向量化\n\n新正文只有一个短片段。"
        chunks = build_markdown_chunks(markdown)
        self.assertEqual(len(chunks), 1)
        mock_embed_text_batches.return_value = [(0, [[0.01, 0.02, 0.03]])]
        collection = MagicMock()
        collection.get.return_value = {
            "ids": ["doc-stale_chunk_0", "doc-stale_chunk_1"],
            "documents": ["旧正文", "更旧正文"],
            "metadatas": [
                {"device_uuid": "device-stale", "doc_id": "doc-stale"},
                {"device_uuid": "device-stale", "doc_id": "doc-stale"},
            ],
        }
        collection.count.return_value = 1
        mock_get_collection.return_value = collection

        result = chunk_and_store(
            markdown_text=markdown,
            device_uuid="device-stale",
            doc_id="doc-stale",
        )

        self.assertEqual(result["chunk_count"], 1)
        collection.upsert.assert_called_once()
        collection.get.assert_any_call(
            where={"$and": [{"device_uuid": "device-stale"}, {"doc_id": "doc-stale"}]},
            include=["documents", "metadatas"],
        )
        collection.get.assert_any_call(
            where={"$and": [{"device_uuid": "device-stale"}, {"doc_id": "doc-stale"}]},
            include=["metadatas"],
        )
        collection.delete.assert_called_once_with(ids=["doc-stale_chunk_0", "doc-stale_chunk_1"])

    @patch.object(vectorizer_service, "get_or_create_collection")
    @patch.object(vectorizer_service, "embed_text_batches")
    def test_chunk_and_store_resumes_existing_matching_chunks(
        self,
        mock_embed_text_batches,
        mock_get_collection,
    ):
        markdown = "# Resume\n\nalpha one.\n\nbeta two.\n\ngamma three."
        chunks = build_markdown_chunks(markdown)
        self.assertEqual(len(chunks), 3)
        expected_ids = [f"doc-resume_chunk_{index}" for index in range(len(chunks))]
        mock_embed_text_batches.return_value = [(0, [[0.2, 0.3, 0.4], [0.5, 0.6, 0.7]])]
        collection = MagicMock()
        collection.get.side_effect = [
            {
                "ids": [expected_ids[0]],
                "documents": [chunks[0].text],
                "metadatas": [{"device_uuid": "device-resume", "doc_id": "doc-resume"}],
            },
            {
                "ids": expected_ids,
                "metadatas": [
                    {"device_uuid": "device-resume", "doc_id": "doc-resume"}
                    for _chunk in chunks
                ],
            },
        ]
        collection.count.return_value = len(chunks)
        mock_get_collection.return_value = collection

        result = chunk_and_store(
            markdown_text=markdown,
            device_uuid="device-resume",
            doc_id="doc-resume",
        )

        self.assertEqual(result["chunk_count"], 3)
        mock_embed_text_batches.assert_called_once_with([chunks[1].text, chunks[2].text])
        collection.upsert.assert_called_once()
        staged_ids = collection.upsert.call_args.kwargs["ids"]
        self.assertEqual(len(staged_ids), 2)
        self.assertTrue(all(chunk_id.startswith("doc-resume_v_") for chunk_id in staged_ids))
        self.assertEqual(collection.update.call_count, 2)
        self.assertEqual(collection.update.call_args.kwargs["ids"], [expected_ids[0]])

    @patch.object(vectorizer_service, "get_or_create_collection")
    @patch.object(vectorizer_service, "embed_text_batches")
    def test_failed_second_embedding_batch_removes_staged_chunks_but_keeps_published_chunks(
        self, mock_embed_text_batches, mock_get_collection
    ):
        markdown = "# Renewal\n\nnew first paragraph.\n\nnew second paragraph."
        old_id = "doc-rollback_chunk_0"
        collection = MagicMock()
        collection.get.return_value = {
            "ids": [old_id],
            "documents": ["previous published content"],
            "metadatas": [{"device_uuid": "device-rollback", "doc_id": "doc-rollback", "rag_status": "ready"}],
        }
        mock_get_collection.return_value = collection

        def fail_after_first_batch(_chunks):
            yield 0, [[0.1, 0.2, 0.3]]
            raise RuntimeError("second embedding batch failed")

        mock_embed_text_batches.side_effect = fail_after_first_batch
        with self.assertRaisesRegex(RuntimeError, "second embedding batch failed"):
            chunk_and_store(markdown, "device-rollback", "doc-rollback")

        collection.update.assert_not_called()
        staged_ids = collection.delete.call_args.kwargs["ids"]
        self.assertTrue(staged_ids)
        self.assertNotIn(old_id, staged_ids)

    def test_real_chroma_hides_and_cleans_incomplete_generation(self):
        import uuid
        import chromadb

        collection = chromadb.EphemeralClient().create_collection(name=f"rvtest_{uuid.uuid4().hex[:12]}")
        collection.add(
            ids=["doc-real_chunk_0"], embeddings=[[0.1, 0.2, 0.3]], documents=["previous version"],
            metadatas=[{"device_uuid": "device-real", "doc_id": "doc-real", "chunk_index": 0, "rag_status": "ready"}],
        )

        def interrupted_embeddings(_chunks):
            yield 0, [[0.1, 0.2, 0.3]]
            raise RuntimeError("embedding interrupted")

        with (
            patch.object(vectorizer_service, "get_or_create_collection", return_value=collection),
            patch.object(vectorizer_service, "embed_text_batches", side_effect=interrupted_embeddings),
        ):
            with self.assertRaisesRegex(RuntimeError, "embedding interrupted"):
                chunk_and_store("# Updated\n\nnew content", "device-real", "doc-real")

        remaining = collection.get(
            where={"$and": [{"device_uuid": "device-real"}, {"rag_status": "ready"}]},
            include=["documents"],
        )
        self.assertEqual(remaining["ids"], ["doc-real_chunk_0"])
        self.assertEqual(remaining["documents"], ["previous version"])

    def test_rerank_texts_calls_qwen_rerank_endpoint(self):
        mock_response = MagicMock()
        mock_response.json.return_value = {
            "results": [
                {"index": 1, "relevance_score": 0.91},
                {"index": 0, "relevance_score": 0.42},
            ]
        }
        mock_client = MagicMock()
        mock_client.__enter__.return_value = mock_client
        mock_client.post.return_value = mock_response

        with (
            patch.object(rerank_service.settings, "qwen_api_key", "test-key"),
            patch.object(rerank_service.settings, "qwen_rerank_model", "qwen3-rerank"),
            patch.object(rerank_service.settings, "qwen_rerank_url", "https://example.test/reranks"),
            patch.object(rerank_service.settings, "rag_rerank_instruct", "retrieve relevant passages"),
            patch.object(rerank_service.settings, "ai_trust_env_proxy", False),
            patch.object(rerank_service.httpx, "Client", return_value=mock_client) as mock_httpx_client,
        ):
            results = rerank_service.rerank_texts(
                query="如何降低移动端 RAG 延迟？",
                documents=["无关片段", "使用 rerank 过滤候选片段"],
                top_n=2,
            )

        self.assertEqual([(item.index, item.score) for item in results], [(1, 0.91), (0, 0.42)])
        mock_httpx_client.assert_called_once_with(timeout=20.0, trust_env=False)
        mock_client.post.assert_called_once_with(
            "https://example.test/reranks",
            headers={
                "Authorization": "Bearer test-key",
                "Content-Type": "application/json",
            },
            json={
                "model": "qwen3-rerank",
                "query": "如何降低移动端 RAG 延迟？",
                "documents": ["无关片段", "使用 rerank 过滤候选片段"],
                "top_n": 2,
                "instruct": "retrieve relevant passages",
            },
        )
        mock_response.raise_for_status.assert_called_once()

    def test_select_eligible_candidates_filters_below_min_score(self):
        high1 = RagCandidate("d1", "c1", "x", 0.8, None, None)
        high2 = RagCandidate("d2", "c2", "y", 0.25, None, None)
        low = RagCandidate("d3", "c3", "z", 0.05, None, None)

        eligible, note = _select_eligible_candidates([high1, high2, low], 0.2)

        self.assertEqual([c.chunk_id for c in eligible], ["c1", "c2"])
        self.assertIsNone(note)

    def test_select_eligible_candidates_off_topic_returns_empty_with_note(self):
        # off-topic：库内全部候选低于阈值 → 返回空 + degraded_note，杜绝强行回 topK 的假关联
        low1 = RagCandidate("d1", "c1", "x", 0.1, None, None)
        low2 = RagCandidate("d2", "c2", "y", 0.05, None, None)

        eligible, note = _select_eligible_candidates([low1, low2], 0.2)

        self.assertEqual(eligible, [])
        self.assertIsNotNone(note)
        self.assertIn("min_score", note or "")


if __name__ == "__main__":
    unittest.main()
