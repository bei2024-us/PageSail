import tempfile
import unittest
import uuid
from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace
from pathlib import Path
from threading import Barrier
from unittest.mock import patch

from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api.v1 import documents as documents_api
from app.core.deps import get_device_uuid
from app.services import vectorizer_service as vectorizer


class StructuredChunkTest(unittest.TestCase):
    def test_english_boundaries(self):
        for punctuation in '.?!;':
            with self.subTest(punctuation=punctuation):
                sentences = [f"Sentence {i} " + "word " * 18 + "end" + punctuation for i in range(9)]
                chunks = vectorizer.build_markdown_chunks(" ".join(sentences))
                self.assertGreater(len(chunks), 2)
                self.assertTrue(all(c.text.endswith(punctuation) for c in chunks))
                self.assertEqual(" ".join(c.text for c in chunks), " ".join(sentences))

    def test_protected_blocks_without_blank_separators(self):
        parts = ["intro", "$$a=b$$", "$$\n" + "a+b+c\n" * 60 + "$$",
                 "```py\n# example\n\n$$\nx\n$$\n```", "> quote", "- list"]
        chunks = vectorizer.build_markdown_chunks("# Paper\n" + "\n".join(parts))
        self.assertEqual([c.content_type for c in chunks],
                         ["paragraph", "formula", "formula", "code", "blockquote", "list"])
        self.assertEqual([c.text for c in chunks], ["Paper\n" + part for part in parts])

    def test_long_structures_repeat_context_and_preserve_rows(self):
        for kind, header, footer in [
            ("table", "| Key | Value |\n| :--- | ---: |\n", ""),
            ("code", "```python\n", "\n```"),
            ("formula", "$$\n", "\n$$"),
        ]:
            with self.subTest(kind=kind):
                rows = [f"| row {i} | value |" if kind == "table" else f"x_{i} = {i} + 1" for i in range(110)]
                markdown = "# Paper\n## Results\n" + header + "\n".join(rows) + footer
                chunks = vectorizer.build_markdown_chunks(markdown)
                self.assertGreater(len(chunks), 2)
                prefix = "Paper > Results\n" + header
                recovered = []
                for chunk in chunks:
                    self.assertEqual(chunk.content_type, kind)
                    self.assertLessEqual(len(chunk.text), vectorizer.MAX_SENTENCE_CHARS)
                    self.assertTrue(chunk.text.startswith(prefix))
                    self.assertTrue(chunk.text.endswith(footer))
                    recovered.extend(chunk.text.removeprefix(prefix).removesuffix(footer).splitlines())
                self.assertEqual(recovered, rows)

    def test_extreme_breadcrumb_preserves_framing_and_full_metadata(self):
        title = "T" * 510
        for opening, closing in [("```py", "```"), ("$$", "$$")]:
            chunks = vectorizer.build_markdown_chunks(f"# {title}\n{opening}\nabc\n{closing}")
            self.assertTrue(chunks)
            for chunk in chunks:
                self.assertEqual(chunk.section_title, title)
                self.assertLessEqual(len(chunk.text), vectorizer.MAX_SENTENCE_CHARS)
                self.assertIn(f"\n{opening}\n", chunk.text)
                self.assertTrue(chunk.text.endswith(f"\n{closing}"))

    def test_parent_context_and_duplicate_anchors(self):
        title = "长标题" * 105
        paragraph = "Evidence about **模型** and [links](url). " * 32
        paragraphs = [paragraph, paragraph.lower(), "***", "- **中文**  😀", "> 中文 😀"]
        anchors = documents_api._build_stable_paragraph_ids(paragraphs)
        self.assertEqual(anchors[1], anchors[0] + "-2")
        markdown = f"# Paper\n## {title}\n" + "\n\n".join(paragraphs)
        chunks = vectorizer.build_markdown_chunks(markdown)
        self.assertEqual(chunks, vectorizer.build_markdown_chunks(markdown))
        self.assertGreater(sum(c.stable_paragraph_id == anchors[0] for c in chunks), 2)
        self.assertEqual(list(dict.fromkeys(c.stable_paragraph_id for c in chunks)), anchors)
        for chunk in chunks:
            self.assertEqual(chunk.chunk_strategy, "academic_parent_child")
            self.assertEqual(chunk.section_title, f"Paper > {title}")
            expected_prefix = f"Paper > {title}"[:vectorizer.MAX_SECTION_CONTEXT_CHARS]
            self.assertTrue(chunk.text.startswith(f"{expected_prefix}\n"))
            self.assertLessEqual(len(chunk.text), vectorizer.MAX_SENTENCE_CHARS)
            self.assertRegex(chunk.stable_paragraph_id, r"^rvp-[a-z0-9]{7}(-2)?$")
            index = anchors.index(chunk.stable_paragraph_id)
            self.assertEqual(chunk.parent_chunk_id, f"parent_{index}_{anchors[index]}")

    def test_atomic_notes_and_equations(self):
        for text in ["PEFT = 参数高效微调", "笔记" * 160, "A ＝ B\n\nC = D"]:
            chunks = vectorizer.build_markdown_chunks(text)
            self.assertEqual([c.text for c in chunks], text.split("\n\n"))
            self.assertTrue(all(c.chunk_strategy == "atomic_note" for c in chunks))
        for text in ["x = y + 1", "x ＝ 123", "2 + 3", r"x = \frac{a}{b}", "A = B\n\nx = y - z"]:
            self.assertTrue(all(c.chunk_strategy == "academic_parent_child"
                                for c in vectorizer.build_markdown_chunks(text)))

    def test_sliding_overlap(self):
        text = "".join(chr(0x4E00 + i) for i in range(750))
        chunks = vectorizer.build_markdown_chunks(text)
        self.assertEqual(chunks[0].text, text[:240])
        self.assertEqual(chunks[1].text, text[192:432])
        self.assertTrue(all(c.chunk_strategy == "sliding_window" for c in chunks))

    def test_golden_documents(self):
        paths = sorted((Path(__file__).parent / "fixtures" / "golden_eval_docs").glob("*.md"))
        self.assertEqual(len(paths), 8)
        for path in paths:
            with self.subTest(path=path.name):
                chunks = vectorizer.build_markdown_chunks(path.read_text(encoding="utf-8"))
                self.assertTrue(chunks)
                strategy = "sliding_window" if path.name.startswith("08_") else "academic_parent_child"
                for chunk in chunks:
                    self.assertEqual(chunk.chunk_strategy, strategy)
                    self.assertLessEqual(len(chunk.text), vectorizer.MAX_SENTENCE_CHARS)
                    self.assertFalse(chunk.text.lstrip().startswith("#"))
                    self.assertIsNone(chunk.page_index)

    def test_ephemeral_chroma_staged_and_ready_anchors(self):
        import chromadb

        client = chromadb.EphemeralClient()
        name = f"anchors_{uuid.uuid4().hex}"
        collection = client.create_collection(name)
        self.addCleanup(client.delete_collection, name)
        text = "PEFT = 参数高效微调"
        chunk, = vectorizer.build_markdown_chunks(text)
        self.assertIsNone(chunk.page_index)

        def check_metadata(status):
            metadata, = collection.get(include=["metadatas"])["metadatas"]
            self.assertEqual(metadata["rag_status"], status)
            self.assertNotIn("page_index", metadata)
            self.assertNotIn(None, metadata.values())
            for key in ("chunk_strategy", "parent_chunk_id", "stable_paragraph_id"):
                self.assertEqual(metadata[key], getattr(chunk, key))

        def embeddings(_texts):
            yield 0, [[0.1, 0.2]]
            check_metadata("processing")

        with (
            patch.object(vectorizer, "get_or_create_collection", return_value=collection),
            patch.object(vectorizer, "embed_text_batches", side_effect=embeddings),
        ):
            vectorizer.chunk_and_store(text, "device", "doc")
        check_metadata("ready")

        with (
            patch.object(vectorizer, "get_or_create_collection", return_value=collection),
            patch.object(vectorizer, "build_markdown_chunks", return_value=[replace(chunk, page_index=0)]),
            patch.object(vectorizer, "embed_text_batches", return_value=[(0, [[0.1, 0.2]])]),
        ):
            vectorizer.chunk_and_store(text, "device", "paged")
        paged, = collection.get(where={"doc_id": "paged"}, include=["metadatas"])["metadatas"]
        self.assertEqual(paged["page_index"], 0)

    def test_concurrent_publication_keeps_current_generation(self):
        import chromadb

        client = chromadb.EphemeralClient()
        name = f"concurrent_{uuid.uuid4().hex}"
        collection = client.create_collection(name)
        self.addCleanup(client.delete_collection, name)
        start = Barrier(2)

        with (
            patch.object(vectorizer, "get_or_create_collection", return_value=collection),
            patch.object(vectorizer, "embed_text_batches", return_value=[(0, [[0.1, 0.2]])]),
        ):
            def publish():
                start.wait()
                return vectorizer.chunk_and_store("同一文档的正文", "device", "doc")

            with ThreadPoolExecutor(max_workers=2) as pool:
                results = list(pool.map(lambda _index: publish(), range(2)))

        self.assertTrue(all(result["chunk_count"] > 0 for result in results))
        self.assertGreater(collection.count(), 0)


class _FakeDocumentTable:
    def __init__(self, rows=None) -> None:
        self.insert_payload = None
        self.update_payloads = []
        self.filters = {}
        self.rows = rows or []
        self.limit_count = None
        self.mode = ""

    def select(self, _fields):
        self.mode = "select"
        self.filters = {}
        self.limit_count = None
        return self

    def insert(self, payload):
        self.mode = "insert"
        self.insert_payload = payload
        return self

    def update(self, payload):
        self.mode = "update"
        self.update_payloads.append(payload)
        return self

    def eq(self, key, value):
        self.filters[key] = value
        return self

    def neq(self, _key, _value):
        return self

    def in_(self, key, values):
        self.filters[key] = set(values)
        return self

    def limit(self, count):
        self.limit_count = count
        return self

    def execute(self):
        if self.mode == "select":
            rows = [
                row
                for row in self.rows
                if all(
                    (row.get(key) in value if isinstance(value, set) else str(row.get(key)) == str(value))
                    for key, value in self.filters.items()
                )
            ]
            if self.limit_count is not None:
                rows = rows[: self.limit_count]
            return type("Result", (), {"data": rows})()

        if self.mode == "insert":
            payload = self.insert_payload or {}
            return type(
                "Result",
                (),
                {
                    "data": [
                        {
                            "id": "33333333-3333-3333-3333-333333333333",
                            "device_uuid": payload.get("device_uuid", "device-vector-1"),
                            "title": payload.get("title", "测试文档"),
                            "raw_content": payload.get("raw_content", ""),
                            "document_type": payload.get("document_type", "text"),
                            "parse_status": payload.get("parse_status", "ready"),
                            "source_url": payload.get("source_url"),
                            "created_at": "2026-05-29T00:00:00+00:00",
                        }
                    ]
                },
            )()

        return type("Result", (), {"data": []})()


class _FakeSupabaseClient:
    def __init__(self, rows=None) -> None:
        self.document_table = _FakeDocumentTable(rows=rows)

    def table(self, name: str):
        if name != "documents":
            raise AssertionError(f"Unexpected table: {name}")
        return self.document_table


class DocumentVectorizationTest(unittest.TestCase):
    def test_rename_during_embedding_refreshes_newly_published_title(self):
        with (
            patch.object(documents_api, "_document_accepts_vectors", return_value=True),
            patch.object(documents_api, "_current_document_title", side_effect=["旧标题", "新标题"]),
            patch.object(documents_api, "chunk_and_store", return_value={"chunk_count": 1, "collection_count": 1}) as store,
            patch.object(documents_api, "_refresh_vector_title_context") as refresh,
        ):
            documents_api._chunk_and_store_with_retry(
                markdown_text="# 旧标题\n\n正文", device_uuid="device-vector-1", doc_id="doc-rename",
            )
        store.assert_called_once()
        refresh.assert_called_once_with(
            device_uuid="device-vector-1", doc_id="doc-rename",
            old_title="旧标题", new_title="新标题",
        )

    def setUp(self) -> None:
        self.active_document_patch = patch.object(documents_api, "_document_accepts_vectors", return_value=True)
        self.active_document_patch.start()
        app = FastAPI()
        app.include_router(documents_api.router)
        app.dependency_overrides[get_device_uuid] = lambda: "device-vector-1"
        self.client = TestClient(app)
        with documents_api._UPLOAD_TASKS_LOCK:
            documents_api._UPLOAD_TASKS.clear()

    def tearDown(self) -> None:
        self.active_document_patch.stop()
        with documents_api._UPLOAD_TASKS_LOCK:
            documents_api._UPLOAD_TASKS.clear()

    @patch.object(documents_api, "chunk_and_store")
    def test_vectorize_document_content_retries_once_after_transient_failure(self, mock_chunk_and_store):
        mock_chunk_and_store.side_effect = [
            RuntimeError("Request timed out"),
            {
                "doc_id": "33333333-3333-3333-3333-333333333333",
                "chunk_count": 3,
                "collection_count": 3,
            },
        ]

        result = documents_api._vectorize_document_content(
            markdown_text="# 可恢复向量化\n\n第一次超时后应自动再试一次。",
            device_uuid="device-vector-1",
            doc_id="33333333-3333-3333-3333-333333333333",
        )

        self.assertIsNotNone(result)
        self.assertEqual(result["chunk_count"], 3)
        self.assertEqual(mock_chunk_and_store.call_count, 2)

    @patch.object(documents_api, "get_supabase_client")
    @patch.object(documents_api, "chunk_and_store")
    def test_create_document_vectorizes_text_content(self, mock_chunk_and_store, mock_get_supabase_client):
        mock_chunk_and_store.return_value = {
            "doc_id": "33333333-3333-3333-3333-333333333333",
            "chunk_count": 2,
            "collection_count": 2,
        }
        mock_get_supabase_client.return_value = _FakeSupabaseClient()

        response = self.client.post(
            "/api/v1/documents/",
            json={"title": "移动端知识问答", "raw_content": "正文需要进入向量库。"},
        )

        self.assertEqual(response.status_code, 201)
        mock_chunk_and_store.assert_called_once()
        kwargs = mock_chunk_and_store.call_args.kwargs
        self.assertEqual(kwargs["device_uuid"], "device-vector-1")
        self.assertEqual(kwargs["doc_id"], "33333333-3333-3333-3333-333333333333")
        self.assertIn("# 移动端知识问答", kwargs["markdown_text"])
        self.assertIn("正文需要进入向量库。", kwargs["markdown_text"])

    @patch.object(documents_api, "get_supabase_client")
    @patch.object(documents_api, "chunk_and_store")
    def test_markdown_upload_task_reads_markdown_and_vectorizes(self, mock_chunk_and_store, mock_get_supabase_client):
        fake_client = _FakeSupabaseClient()
        mock_get_supabase_client.return_value = fake_client
        mock_chunk_and_store.return_value = {
            "doc_id": "44444444-4444-4444-4444-444444444444",
            "chunk_count": 3,
            "collection_count": 3,
        }

        with tempfile.NamedTemporaryFile("w", suffix=".md", encoding="utf-8", delete=False) as tmp:
            tmp.write("# Markdown 上传\n\n这是一篇本地 Markdown 文档。")
            tmp_path = Path(tmp.name)

        task_id = "task-markdown-1"
        documents_api._persist_upload_task(
            {
                "task_id": task_id,
                "doc_id": "44444444-4444-4444-4444-444444444444",
                "device_uuid": "device-vector-1",
                "source_file_name": "sample.md",
                "status": "pending",
                "rag_status": "pending",
                "provider": "markdown",
                "provider_task_id": None,
                "provider_batch_id": None,
                "vector_chunk_count": None,
                "vector_collection_count": None,
                "error_message": None,
                "created_at": "2026-05-29T00:00:00+00:00",
                "updated_at": "2026-05-29T00:00:00+00:00",
            }
        )

        documents_api._run_markdown_upload_task(
            task_id=task_id,
            doc_id="44444444-4444-4444-4444-444444444444",
            device_uuid="device-vector-1",
            local_path=str(tmp_path),
        )

        stored_updates = fake_client.document_table.update_payloads
        self.assertEqual(stored_updates[-1]["document_type"], "markdown")
        self.assertEqual(stored_updates[-1]["parse_status"], "ready")
        self.assertEqual(stored_updates[-1]["title"], "Markdown 上传")
        mock_chunk_and_store.assert_called_once()
        self.assertIn("本地 Markdown 文档", mock_chunk_and_store.call_args.kwargs["markdown_text"])
        task = documents_api._get_upload_task(task_id)
        self.assertEqual(task["status"], "ready")
        self.assertEqual(task["rag_status"], "ready")
        self.assertEqual(task["vector_chunk_count"], 3)

    @patch.object(documents_api.logger, "exception")
    @patch.object(documents_api, "get_supabase_client")
    @patch.object(documents_api, "chunk_and_store")
    def test_markdown_upload_task_keeps_document_ready_when_vectorization_fails(
        self,
        mock_chunk_and_store,
        mock_get_supabase_client,
        mock_logger_exception,
    ):
        fake_client = _FakeSupabaseClient()
        mock_get_supabase_client.return_value = fake_client
        mock_chunk_and_store.side_effect = RuntimeError("QWEN_API_KEY is required for Qwen embedding requests")

        with tempfile.NamedTemporaryFile("w", suffix=".md", encoding="utf-8", delete=False) as tmp:
            tmp.write("# Markdown 上传\n\n正文已经可阅读，但向量化失败。")
            tmp_path = Path(tmp.name)

        task_id = "task-markdown-vector-failed"
        documents_api._persist_upload_task(
            {
                "task_id": task_id,
                "doc_id": "66666666-6666-6666-6666-666666666666",
                "device_uuid": "device-vector-1",
                "source_file_name": "failed-vector.md",
                "status": "pending",
                "rag_status": "pending",
                "provider": "markdown",
                "provider_task_id": None,
                "provider_batch_id": None,
                "vector_chunk_count": None,
                "vector_collection_count": None,
                "error_message": None,
                "created_at": "2026-05-29T00:00:00+00:00",
                "updated_at": "2026-05-29T00:00:00+00:00",
            }
        )

        documents_api._run_markdown_upload_task(
            task_id=task_id,
            doc_id="66666666-6666-6666-6666-666666666666",
            device_uuid="device-vector-1",
            local_path=str(tmp_path),
        )

        stored_updates = fake_client.document_table.update_payloads
        self.assertEqual(stored_updates[-1]["parse_status"], "ready")
        task = documents_api._get_upload_task(task_id)
        self.assertEqual(task["status"], "ready")
        self.assertEqual(task["rag_status"], "failed")
        self.assertEqual(task["error_message"], "Markdown vectorization failed")
        self.assertIsNone(task["vector_chunk_count"])
        mock_logger_exception.assert_called()

    @patch.object(documents_api, "get_supabase_client")
    def test_parse_task_recovers_from_document_row_after_process_restart(self, mock_get_supabase_client):
        doc_id = "44444444-4444-4444-4444-444444444444"
        mock_get_supabase_client.return_value = _FakeSupabaseClient(
            rows=[
                {
                    "id": doc_id,
                    "device_uuid": "device-vector-1",
                    "source_file_name": "sample.md",
                    "document_type": "markdown",
                    "parse_status": "ready",
                    "created_at": "2026-05-29T00:00:00+00:00",
                    "updated_at": "2026-05-29T00:01:00+00:00",
                }
            ]
        )

        response = self.client.get(f"/api/v1/documents/tasks/{doc_id}")

        self.assertEqual(response.status_code, 200)
        payload = response.json()
        self.assertEqual(payload["task_id"], doc_id)
        self.assertEqual(payload["doc_id"], doc_id)
        self.assertEqual(payload["status"], "ready")
        self.assertEqual(payload["rag_status"], "failed")
        self.assertEqual(payload["provider"], "markdown")

    @patch.object(documents_api, "claim_stale_background_jobs_for_replay")
    def test_stale_parse_job_marks_document_error(self, mock_claim_stale):
        doc_id = "55555555-5555-5555-5555-555555555555"
        fake_client = _FakeSupabaseClient(
            rows=[
                {
                    "id": doc_id,
                    "device_uuid": "device-vector-1",
                    "source_file_name": "stale.pdf",
                    "document_type": "pdf",
                    "parse_status": "processing",
                    "created_at": "2026-05-29T00:00:00+00:00",
                    "updated_at": "2026-05-29T00:01:00+00:00",
                }
            ]
        )
        mock_claim_stale.return_value = [
            {
                "id": "job-stale",
                "resource_id": doc_id,
                "metadata": {"source_file_name": "stale.pdf"},
            }
        ]

        failed = documents_api._fail_stale_document_parse_jobs(fake_client, "device-vector-1")

        self.assertEqual(failed, 1)
        self.assertEqual(fake_client.document_table.update_payloads[-1]["parse_status"], "error")

    @patch.object(documents_api, "get_supabase_client")
    @patch.object(documents_api, "summarize_voice_note_transcript")
    @patch.object(documents_api, "transcribe_voice_note")
    @patch.object(documents_api, "upload_file")
    @patch.object(documents_api, "chunk_and_store")
    def test_voice_note_task_vectorizes_ready_content(
        self,
        mock_chunk_and_store,
        mock_upload_file,
        mock_transcribe_voice_note,
        mock_summarize_voice_note_transcript,
        mock_get_supabase_client,
    ):
        fake_client = _FakeSupabaseClient()
        mock_get_supabase_client.return_value = fake_client
        mock_upload_file.return_value = "https://oss.example.com/voice.webm"
        mock_transcribe_voice_note.return_value = "语音转写内容需要进入向量库。"
        mock_summarize_voice_note_transcript.return_value = "语音总结"
        mock_chunk_and_store.return_value = {
            "doc_id": "55555555-5555-5555-5555-555555555555",
            "chunk_count": 1,
            "collection_count": 4,
        }

        with tempfile.NamedTemporaryFile("wb", suffix=".webm", delete=False) as tmp:
            tmp.write(b"voice")
            tmp_path = Path(tmp.name)

        documents_api._run_voice_note_task(
            doc_id="55555555-5555-5555-5555-555555555555",
            device_uuid="device-vector-1",
            title="语音速记",
            original_name="voice.webm",
            safe_duration=12,
            trimmed_note="用户备注",
            local_path=str(tmp_path),
        )

        mock_chunk_and_store.assert_called_once()
        kwargs = mock_chunk_and_store.call_args.kwargs
        self.assertEqual(kwargs["doc_id"], "55555555-5555-5555-5555-555555555555")
        self.assertIn("语音转写内容需要进入向量库。", kwargs["markdown_text"])
        self.assertIn("语音总结", kwargs["markdown_text"])
        self.assertEqual(fake_client.document_table.update_payloads[-1]["parse_status"], "ready")

    @patch.object(documents_api, "get_supabase_client")
    @patch.object(documents_api, "chunk_and_store")
    def test_revectorize_ready_document_writes_vectors(
        self,
        mock_chunk_and_store,
        mock_get_supabase_client,
    ):
        doc_id = "77777777-7777-7777-7777-777777777777"
        mock_get_supabase_client.return_value = _FakeSupabaseClient(
            rows=[
                {
                    "id": doc_id,
                    "device_uuid": "device-vector-1",
                    "title": "重新向量化文档",
                    "raw_content": "正文已经可读，需要重新进入知识库。",
                    "document_type": "text",
                    "parse_status": "ready",
                    "source_url": None,
                    "image_assets": [],
                }
            ]
        )
        mock_chunk_and_store.return_value = {
            "doc_id": doc_id,
            "chunk_count": 2,
            "collection_count": 9,
        }

        response = self.client.post(f"/api/v1/documents/{doc_id}/revectorize")

        self.assertEqual(response.status_code, 200)
        payload = response.json()
        self.assertEqual(payload["doc_id"], doc_id)
        self.assertEqual(payload["rag_status"], "ready")
        self.assertEqual(payload["vector_chunk_count"], 2)
        self.assertEqual(payload["vector_collection_count"], 9)
        mock_chunk_and_store.assert_called_once()
        kwargs = mock_chunk_and_store.call_args.kwargs
        self.assertEqual(kwargs["device_uuid"], "device-vector-1")
        self.assertEqual(kwargs["doc_id"], doc_id)
        self.assertIn("# 重新向量化文档", kwargs["markdown_text"])
        self.assertIn("正文已经可读", kwargs["markdown_text"])

    @patch.object(documents_api, "get_supabase_client")
    @patch.object(documents_api, "chunk_and_store")
    def test_revectorize_degraded_web_document_is_rejected(
        self,
        mock_chunk_and_store,
        mock_get_supabase_client,
    ):
        doc_id = "88888888-8888-8888-8888-888888888888"
        mock_get_supabase_client.return_value = _FakeSupabaseClient(
            rows=[
                {
                    "id": doc_id,
                    "device_uuid": "device-vector-1",
                    "title": "验证码页",
                    "raw_content": "# 请先登录\n\n登录后查看完整内容，验证码登录。",
                    "document_type": "link",
                    "parse_status": "degraded",
                    "source_url": "https://example.com/private",
                    "image_assets": [],
                }
            ]
        )

        response = self.client.post(f"/api/v1/documents/{doc_id}/revectorize")

        self.assertEqual(response.status_code, 409)
        self.assertIn("Degraded web documents", response.json()["detail"])
        mock_chunk_and_store.assert_not_called()

    @patch.object(documents_api, "get_supabase_client")
    @patch.object(documents_api, "chunk_and_store")
    def test_revectorize_empty_ready_document_is_rejected(
        self,
        mock_chunk_and_store,
        mock_get_supabase_client,
    ):
        doc_id = "99999999-9999-9999-9999-999999999999"
        mock_get_supabase_client.return_value = _FakeSupabaseClient(
            rows=[
                {
                    "id": doc_id,
                    "device_uuid": "device-vector-1",
                    "title": "空正文",
                    "raw_content": "   ",
                    "document_type": "text",
                    "parse_status": "ready",
                    "source_url": None,
                    "image_assets": [],
                }
            ]
        )

        response = self.client.post(f"/api/v1/documents/{doc_id}/revectorize")

        self.assertEqual(response.status_code, 400)
        self.assertEqual(response.json()["detail"], "Document content is empty")
        mock_chunk_and_store.assert_not_called()

    @patch.object(documents_api, "get_supabase_client")
    @patch.object(documents_api, "chunk_and_store")
    def test_revectorize_ready_link_that_fails_quality_gate_is_rejected(
        self,
        mock_chunk_and_store,
        mock_get_supabase_client,
    ):
        doc_id = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb"
        mock_get_supabase_client.return_value = _FakeSupabaseClient(
            rows=[
                {
                    "id": doc_id,
                    "device_uuid": "device-vector-1",
                    "title": "旧网页状态",
                    "raw_content": "# Just a moment\n\nChecking your browser before accessing the site. cloudflare cf-ray security check.",
                    "document_type": "link",
                    "parse_status": "ready",
                    "source_url": "https://example.com/protected",
                    "image_assets": [],
                }
            ]
        )

        response = self.client.post(f"/api/v1/documents/{doc_id}/revectorize")

        self.assertEqual(response.status_code, 409)
        self.assertIn("Degraded web documents", response.json()["detail"])
        mock_chunk_and_store.assert_not_called()

    @patch.object(documents_api.logger, "exception")
    @patch.object(documents_api, "get_supabase_client")
    @patch.object(documents_api, "chunk_and_store")
    def test_revectorize_returns_failed_when_vectorization_fails(
        self,
        mock_chunk_and_store,
        mock_get_supabase_client,
        mock_logger_exception,
    ):
        doc_id = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa"
        mock_get_supabase_client.return_value = _FakeSupabaseClient(
            rows=[
                {
                    "id": doc_id,
                    "device_uuid": "device-vector-1",
                    "title": "失败重试文档",
                    "raw_content": "正文可读，但本次向量化服务失败。",
                    "document_type": "text",
                    "parse_status": "ready",
                    "source_url": None,
                    "image_assets": [],
                }
            ]
        )
        mock_chunk_and_store.side_effect = RuntimeError("embedding timeout")

        response = self.client.post(f"/api/v1/documents/{doc_id}/revectorize")

        self.assertEqual(response.status_code, 200)
        payload = response.json()
        self.assertEqual(payload["rag_status"], "failed")
        self.assertEqual(payload["rag_error_code"], "unknown")
        self.assertEqual(payload["rag_error_message"], "文档可读，但重新向量化失败")
        mock_logger_exception.assert_called()


if __name__ == "__main__":
    unittest.main()
