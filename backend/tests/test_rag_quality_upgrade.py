import unittest
import uuid
import json
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

from pydantic import ValidationError

from app.api.v1 import documents, rag
from app.api.v1.rag import RagCandidate, _select_eligible_candidates
from app.core.config import Settings, settings
from app.schemas.rag import RagInlineRequest
from app.services import rerank_service
from app.services import vectorizer_service
from app.services.vectorizer_service import MAX_SENTENCE_CHARS, build_markdown_chunks, chunk_and_store
from app.utils import chroma_client


FIXTURES_DIR = Path(__file__).resolve().parent / "fixtures"


class RagQualityUpgradeTest(unittest.TestCase):
    def test_rag_config_defaults(self):
        fields = Settings.model_fields
        self.assertEqual(fields["rag_min_rerank_score"].default, 0.40)
        self.assertEqual(fields["rag_rerank_top_n"].default, 8)
        self.assertEqual(fields["rag_max_per_doc"].default, 2)
        self.assertEqual(fields["rag_min_embedding_score"].default, 0.2)
        self.assertIs(fields["chroma_use_v2_cosine_collection"].default, False)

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
        mock_response.status_code = 200
        mock_response.headers = {}
        mock_response.iter_bytes.return_value = [
            json.dumps({
                "results": [
                    {"index": 1, "relevance_score": 0.91},
                    {"index": 0, "relevance_score": 0.42},
                ]
            }).encode()
        ]
        mock_response.json.return_value = {
            "results": [
                {"index": 1, "relevance_score": 0.91},
                {"index": 0, "relevance_score": 0.42},
            ]
        }
        mock_client = MagicMock()
        mock_client.__enter__.return_value = mock_client
        mock_client.stream.return_value.__enter__.return_value = mock_response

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
        mock_httpx_client.assert_called_once()
        self.assertEqual(mock_httpx_client.call_args.kwargs["trust_env"], False)
        timeout = mock_httpx_client.call_args.kwargs["timeout"]
        self.assertEqual(timeout.connect, 3.0)
        self.assertEqual(timeout.read, 20.0)
        mock_client.stream.assert_called_once_with(
            "POST",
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


class ChromaRoutingTest(unittest.TestCase):
    def test_legacy_and_v2_routing(self):
        cosine = {"hnsw": {"space": "cosine"}}
        with (
            patch.object(chroma_client, "get_chroma_client") as factory,
            patch.multiple(settings, chroma_use_v2_cosine_collection=False,
                           chroma_collection_name="legacy", chroma_v2_collection_name="new_v2",
                           chroma_distance_space="cosine"),
        ):
            create = factory.return_value.get_or_create_collection
            chroma_client.get_or_create_collection()
            create.assert_called_once_with(name="legacy")
            chroma_client.get_or_create_collection(" new_v2 ")
            create.assert_called_with(name="new_v2", configuration=cosine)
            chroma_client.get_or_create_collection("custom", distance_space="ip")
            create.assert_called_with(name="custom", configuration={"hnsw": {"space": "ip"}})
            chroma_client.get_or_create_cosine_collection()
            create.assert_called_with(name="new_v2", configuration=cosine)
            settings.chroma_use_v2_cosine_collection = True
            chroma_client.get_or_create_collection()
            create.assert_called_with(name="new_v2", configuration=cosine)
            self.assertEqual(chroma_client.get_active_collection_name(" custom "), "custom")
            status = rag._build_vector_sync_status_from_snapshot("dev", [], [], [])
            self.assertEqual(status.collection_name, "new_v2")
            self.assertTrue(status.server_version.startswith("new_v2:0:"))

    def test_space_uses_actual_config_then_metadata(self):
        collection = SimpleNamespace(name="example_cosine_v2")
        self.assertIsNone(chroma_client.get_collection_space(collection))
        collection.metadata = {"hnsw:space": " IP "}
        self.assertEqual(chroma_client.get_collection_space(collection), "ip")
        collection.configuration_json = {"hnsw": {"space": " L2 "}}
        self.assertEqual(chroma_client.get_collection_space(collection), "l2")


class InlineRagTest(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        rag.clear_inline_rag_cache()
        self.enterContext(patch.multiple(
            settings, rag_query_cache_enabled=True, rag_query_cache_ttl_sec=300,
            rag_query_cache_max_entries=256, rag_rerank_enabled=True,
            rag_rerank_score_gap_threshold=0.15, rag_min_embedding_score=0.2,
            rag_min_rerank_score=0.40, rag_rerank_top_n=8, rag_max_per_doc=2,
            chroma_use_v2_cosine_collection=False,
            chroma_collection_name="test_legacy", qwen_embedding_model="test_model",
        ))
        self.embed = self.enterContext(patch.object(rag, "embed_texts", return_value=[[1.0, 0.0]]))
        self.rerank = self.enterContext(patch.object(rag, "rerank_texts", return_value=[
            rerank_service.RerankItem(0, 0.9), rerank_service.RerankItem(1, 0.8),
        ]))
        self.enterContext(patch.object(rag, "get_authorized_ready_doc_ids",
                                       side_effect=lambda _device, doc_ids: set(doc_ids)))
        self.get_collection = self.enterContext(patch.object(rag, "get_or_create_collection"))
        self.collection = self.get_collection.return_value
        self.set_rows([0.1, 0.15])

    def tearDown(self):
        rag.clear_inline_rag_cache()

    def set_rows(self, distances, metadata=None):
        if metadata is None:
            metadata = [{"doc_id": str(i)} for i in range(len(distances))]
        metadata = [{"device_uuid": "dev", "rag_status": "ready", **row} for row in metadata]
        ids = [f"chunk-{i}" for i in range(len(metadata))]
        self.collection.query.return_value = {
            "ids": [ids], "documents": [ids], "metadatas": [metadata], "distances": [distances],
        }

    async def retrieve(self, text="query", device="dev", **kwargs):
        return await rag.inline_rag_retrieve(RagInlineRequest(current_text=text, **kwargs), device)

    async def test_ephemeral_cosine_scope_before_retrieval(self):
        import chromadb

        name = f"scope_{uuid.uuid4().hex}"
        client = chromadb.EphemeralClient()
        collection = chroma_client.get_or_create_cosine_collection(name, client=client)
        self.addCleanup(client.delete_collection, name)
        self.assertEqual(chroma_client.get_collection_space(collection), "cosine")
        self.enterContext(patch.object(settings, "chroma_v2_collection_name", name))
        settings.chroma_use_v2_cosine_collection = True
        settings.rag_rerank_enabled = False
        raw_ids = []

        def record_query(**kwargs):
            rows = collection.query(**kwargs)
            raw_ids.append(rows["ids"][0])
            return rows

        self.get_collection.return_value = SimpleNamespace(
            query=record_query, get=collection.get, configuration_json=collection.configuration_json
        )
        ids = ["a", "b", "c", "d", "foreign", "pending"]
        collection.add(
            ids=ids, documents=ids,
            embeddings=[[1.0, y] for y in (0.0, 0.2, 0.4, 0.8, 0.0, 0.0)],
            metadatas=[{
                "doc_id": doc, "device_uuid": "other" if doc == "foreign" else "dev",
                "rag_status": "processing" if doc == "pending" else "ready",
            } for doc in ids],
        )
        full = await self.retrieve(top_k=5)
        self.assertEqual([h.doc_id for h in full.hits], ["a", "b", "c", "d"])
        self.assertEqual(full.trace.collection_version, f"{name}:cosine")
        for scope in (["d"], ["d", "foreign", "pending"]):
            scoped = await self.retrieve(scope_doc_ids=scope, top_k=1)
            self.assertEqual([h.doc_id for h in scoped.hits], ["d"])
            self.assertEqual(scoped.trace.candidate_count, 1)
        self.assertEqual((await self.retrieve(scope_doc_ids=["foreign", "pending"])).hits, [])
        self.assertEqual(raw_ids, [["a", "b", "c", "d"], ["d"], ["d"], []])

    async def test_invalid_and_missing_distances_are_dropped(self):
        bad = [None, float("nan"), float("inf"), float("-inf"), True, False, "bad"]
        self.set_rows([0.3, *bad], [{"doc_id": "doc"}] * (len(bad) + 2))
        result = await self.retrieve()
        self.assertEqual(result.trace.candidate_count, 1)
        self.assertEqual([h.score for h in result.hits], [0.7])
        self.assertEqual(rag._distance_to_similarity(-0.1), 1.0)
        self.assertEqual(rag._distance_to_similarity(1.5), 0.0)

    async def test_empty_scope_never_queries(self):
        for scope in ([], [" "], ["doc-x"], [" doc-x ", "", "doc-x"]):
            result = await self.retrieve(scope_doc_ids=scope, exclude_doc_id="doc-x")
            self.assertEqual(result.hits, [])
            trace = result.trace
            self.assertTrue(trace.scope_applied)
            self.assertFalse(trace.cache_hit)
            self.assertEqual(trace.degraded_note, "empty_scope")
            self.assertEqual((trace.candidate_count, trace.returned_count), (0, 0))
            self.assertEqual(trace.collection_version, "test_legacy")
        self.embed.assert_not_called()
        self.get_collection.assert_not_called()
        self.rerank.assert_not_called()

    async def test_scope_normalization_and_defensive_checks(self):
        full = await self.retrieve(scope_doc_ids=None)
        self.assertFalse(full.trace.scope_applied)
        self.assertEqual(len(full.hits), 2)
        self.set_rows([0.1] * 5, [
            {"doc_id": "b", "device_uuid": "other"}, {"doc_id": "a", "rag_status": "pending"},
            {"doc_id": "outside"}, {"doc_id": "excluded"}, {"doc_id": "a"},
        ])
        result = await self.retrieve(scope_doc_ids=[" b ", "a", "a", "", "excluded"], exclude_doc_id="excluded")
        self.assertTrue(result.trace.scope_applied)
        self.assertEqual([h.chunk_id for h in result.hits], ["chunk-4"])
        self.assertEqual(self.collection.query.call_args.kwargs["where"], {"$and": [
            {"device_uuid": "dev"}, {"rag_status": "ready"}, {"doc_id": {"$in": ["a", "b"]}},
        ]})
        same = await self.retrieve(scope_doc_ids=["a", "b"], exclude_doc_id="excluded")
        self.assertTrue(same.trace.cache_hit)
        with self.assertRaises(ValidationError):
            await self.retrieve(scope_doc_ids=["a"] * 501)

    async def test_rerank_threshold_and_unranked_tail(self):
        self.set_rows([0.01, 0.3, 0.85, 0.95])
        self.rerank.return_value = [rerank_service.RerankItem(2, 0.40), rerank_service.RerankItem(0, 0.1)]
        result = await self.retrieve()
        self.assertTrue(result.trace.rerank_applied)
        self.assertEqual([(h.doc_id, h.score) for h in result.hits], [("2", 0.40)])
        self.rerank.return_value = [rerank_service.RerankItem(2, 0.3848), rerank_service.RerankItem(0, 0.3)]
        rejected = await self.retrieve("other")
        self.assertTrue(rejected.trace.rerank_applied)
        self.assertEqual(rejected.hits, [])
        self.assertEqual(rejected.trace.degraded_note, "no_candidate_above_min_rerank_score(0.40)")

    async def test_max_per_doc_prefers_distinct_docs(self):
        settings.rag_max_per_doc = 1
        settings.rag_rerank_enabled = False
        self.set_rows([0.1, 0.2, 0.3], [{"doc_id": doc} for doc in ("a", "a", "b")])
        result = await self.retrieve(top_k=2)
        self.assertEqual([hit.chunk_id for hit in result.hits], ["chunk-0", "chunk-2"])

    async def test_max_per_doc_caps_single_doc_without_backfill(self):
        settings.rag_max_per_doc = 2
        for count in (3, 4):
            self.set_rows([0.1] * count, [{"doc_id": "a"} for _ in range(count)])
            self.rerank.return_value = [
                rerank_service.RerankItem(i, 0.9) for i in reversed(range(count))
            ]
            for rerank in (False, True):
                with self.subTest(count=count, rerank=rerank):
                    settings.rag_rerank_enabled = rerank
                    result = await self.retrieve(f"query-{count}", top_k=3)
                    self.assertEqual(result.trace.rerank_applied, rerank)
                    expected = [count - 1, count - 2] if rerank else [0, 1]
                    self.assertEqual([h.chunk_id for h in result.hits], [f"chunk-{i}" for i in expected])
                    self.assertEqual(result.trace.returned_count, 2)

    async def test_rerank_gate(self):
        self.set_rows([0.7, 0.1])
        self.assertFalse((await self.retrieve(top_k=2)).trace.rerank_applied)
        self.rerank.assert_not_called()
        self.assertTrue((await self.retrieve(top_k=1)).trace.rerank_applied)
        settings.rag_rerank_score_gap_threshold = 0
        self.assertTrue((await self.retrieve(top_k=2)).trace.rerank_applied)
        settings.rag_rerank_score_gap_threshold = 0.125
        self.set_rows([0.125, 0.25])
        self.assertTrue((await self.retrieve(top_k=2)).trace.rerank_applied)
        settings.rag_rerank_enabled = False
        self.assertFalse((await self.retrieve(top_k=1)).trace.rerank_applied)
        self.assertEqual(self.rerank.call_count, 3)

    async def test_cache_deep_copies_and_skips_providers(self):
        with patch.object(rag, "time", wraps=rag.time) as clock:
            clock.perf_counter.side_effect = [1, 2, 3, 3.002]
            first = await self.retrieve()
            self.assertFalse(first.trace.cache_hit)
            first.hits.clear()
            second = await self.retrieve()
            self.assertTrue(second.trace.cache_hit)
            self.assertEqual(second.trace.latency_ms, 2)
            second.hits[0].content = "mutated"
        third = await self.retrieve()
        self.assertEqual(third.hits[0].content, "chunk-0")
        for provider in (self.embed, self.get_collection, self.collection.query, self.rerank):
            provider.assert_called_once()

    async def test_invalidation_during_rerank_blocks_stale_publication(self):
        for device in ("dev", None, "other"):
            with self.subTest(device=device):
                rag.clear_inline_rag_cache()

                def invalidate(**kwargs):
                    rag.clear_inline_rag_cache(device_uuid=device)
                    return self.rerank.return_value

                self.rerank.side_effect = invalidate
                first = await self.retrieve()
                self.rerank.side_effect = None
                self.assertTrue(first.trace.rerank_applied)
                self.assertEqual((await self.retrieve()).trace.cache_hit, device == "other")
                self.assertTrue((await self.retrieve()).trace.cache_hit)

    async def test_cache_partition_and_device_invalidation(self):
        await self.retrieve()
        self.assertFalse((await self.retrieve(device="other")).trace.cache_hit)
        self.assertFalse((await self.retrieve(scope_doc_ids=["0"])).trace.cache_hit)
        self.assertFalse((await self.retrieve(scope_doc_ids=["1"])).trace.cache_hit)
        self.assertEqual(rag.clear_inline_rag_cache(device_uuid="dev"), 3)
        self.assertTrue((await self.retrieve(device="other")).trace.cache_hit)
        self.assertFalse((await self.retrieve()).trace.cache_hit)
        self.assertFalse((await self.retrieve(top_k=2)).trace.cache_hit)
        self.assertFalse((await self.retrieve(exclude_doc_id="0")).trace.cache_hit)
        for field, value in (
            ("chroma_use_v2_cosine_collection", True), ("qwen_embedding_model", "new_model"),
            ("embedding_provider", "alternate"), ("qwen_rerank_model", "new_rerank"),
            ("rag_rerank_top_n", settings.rag_rerank_top_n + 1), ("rag_min_embedding_score", 0.4),
            ("rag_min_rerank_score", 0.3), ("rag_rerank_score_gap_threshold", 0.2),
            ("rag_max_per_doc", 1), ("rag_rerank_enabled", False),
        ):
            with self.subTest(field=field), patch.object(settings, field, value):
                self.assertFalse((await self.retrieve()).trace.cache_hit)

    async def _prime_device_caches(self):
        await self.retrieve()
        await self.retrieve(device="other")
        self.assertTrue((await self.retrieve()).trace.cache_hit)

    async def _assert_device_caches(self, *, target_hit=False):
        self.assertEqual((await self.retrieve()).trace.cache_hit, target_hit)
        self.assertTrue((await self.retrieve(device="other")).trace.cache_hit)

    async def test_delete_document_vectors_invalidates_device_cache_even_when_empty(self):
        with patch.object(documents, "get_or_create_collection", return_value=self.collection):
            for ids in (["chunk"], []):
                with self.subTest(ids=ids):
                    await self._prime_device_caches()
                    self.collection.get.return_value = {
                        "ids": ids,
                        "metadatas": [{"device_uuid": "dev", "doc_id": "0"} for _ in ids],
                    }
                    count = documents._delete_document_vectors(device_uuid="dev", doc_id="0")
                    self.assertEqual(count, len(ids))
                    await self._assert_device_caches()

    async def test_refresh_vector_title_context_invalidates_device_cache_after_update(self):
        await self._prime_device_caches()
        self.collection.get.return_value = {
            "ids": ["chunk"], "embeddings": [[1.0, 0.0]],
            "documents": ["Old\nBody"], "metadatas": [{"section_title": "Old"}],
        }
        with patch.object(documents, "get_or_create_collection", return_value=self.collection):
            documents._refresh_vector_title_context(
                device_uuid="dev", doc_id="0", old_title="Old", new_title="New",
            )
        self.collection.update.assert_called_once()
        await self._assert_device_caches()

    async def test_update_document_title_invalidates_device_cache_only_when_changed(self):
        doc_id = uuid.uuid4()
        with (
            patch.object(documents, "get_supabase_client"),
            patch.object(documents, "scoped_client") as scoped,
            patch.object(documents, "_refresh_vector_title_context", return_value=None) as refresh,
        ):
            table = scoped.return_value.table.return_value
            query = table.select.return_value.eq.return_value.eq.return_value.limit.return_value
            query.execute.return_value = SimpleNamespace(data=[{"id": str(doc_id), "title": "Old"}])
            for title, followup in (("Old", "skipped_unchanged"), ("New", "title_synced")):
                with self.subTest(title=title):
                    await self._prime_device_caches()
                    response = await documents.update_document_title(
                        doc_id, documents.DocumentTitleUpdateRequest(title=title), device_uuid="dev",
                    )
                    self.assertEqual(response.vector_followup, followup)
                    await self._assert_device_caches(target_hit=title == "Old")
            refresh.assert_called_once_with(
                device_uuid="dev", doc_id=str(doc_id), old_title="Old", new_title="New",
            )

    async def test_chunk_and_store_with_retry_invalidates_device_cache_on_success(self):
        await self._prime_device_caches()
        with (
            patch.object(documents, "_document_accepts_vectors", return_value=True),
            patch.object(documents, "_current_document_title", return_value="Title"),
            patch.object(documents, "chunk_and_store", return_value={"chunks": 1}) as store,
        ):
            result = documents._chunk_and_store_with_retry(
                markdown_text="Body", device_uuid="dev", doc_id="0",
            )
        self.assertEqual(result, store.return_value)
        await self._assert_device_caches()

    async def test_post_write_check_failure_invalidates_device_cache(self):
        await self._prime_device_caches()
        with (
            patch.object(documents, "_DOCUMENT_VECTORIZE_MAX_ATTEMPTS", 1),
            patch.object(documents, "_document_accepts_vectors", side_effect=[True, RuntimeError("post-write")]),
            patch.object(documents, "_current_document_title", return_value="Title"),
            patch.object(documents, "chunk_and_store", return_value={"chunks": 1}) as store,
            self.assertRaisesRegex(RuntimeError, "post-write"),
        ):
            documents._chunk_and_store_with_retry(markdown_text="Body", device_uuid="dev", doc_id="0")
        store.assert_called_once()
        await self._assert_device_caches()

    async def test_cache_fixed_ttl(self):
        settings.rag_query_cache_ttl_sec = 10
        with patch.object(rag, "time", wraps=rag.time) as clock:
            clock.monotonic.return_value = 100
            await self.retrieve()
            clock.monotonic.return_value = 109
            self.assertTrue((await self.retrieve()).trace.cache_hit)
            clock.monotonic.return_value = 110
            self.assertFalse((await self.retrieve()).trace.cache_hit)

    async def test_cache_lru_bound(self):
        settings.rag_query_cache_max_entries = 2
        await self.retrieve("a")
        await self.retrieve("b")
        self.assertTrue((await self.retrieve("a")).trace.cache_hit)
        await self.retrieve("c")
        self.assertTrue((await self.retrieve("a")).trace.cache_hit)
        self.assertFalse((await self.retrieve("b")).trace.cache_hit)
        self.assertEqual(rag.clear_inline_rag_cache(), 2)

    async def test_cache_bypass_and_rerank_error_retry(self):
        self.rerank.side_effect = RuntimeError("offline")
        self.assertEqual((await self.retrieve()).trace.rerank_error, "offline")
        self.rerank.side_effect = None
        retry = await self.retrieve()
        self.assertFalse(retry.trace.cache_hit)
        self.assertTrue(retry.trace.rerank_applied)
        settings.rag_query_cache_enabled = False
        self.assertFalse((await self.retrieve()).trace.cache_hit)
        self.assertEqual(self.embed.call_count, 3)


if __name__ == "__main__":
    unittest.main()
