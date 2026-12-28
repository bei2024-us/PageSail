from datetime import datetime, timezone
from pathlib import Path
import sqlite3
import tempfile
import unittest
from unittest.mock import MagicMock, patch

from fastapi import HTTPException

from app.api.v1 import handwritten_cards, memories, rag, reader_qa, study_guides
from app.core.rate_limit import SqliteRateLimiter, enforce_paid_rate_limit
from app.schemas.reader_qa import ReaderQaRequest
from app.services import background_job_service as bg
from app.services import vectorizer_service as vs


class Pr5ConcurrencySecurityTest(unittest.TestCase):
    def test_be06_long_heading_preserves_min_body_chunk_budget(self):
        long_heading = "超长标题" * 160
        block = vs._Block(kind="paragraph", section=long_heading, text="这是一段足够长的正文。" * 40, depth=1, segment_index=0)
        pieces = vs._block_pieces(block, "academic_parent_child")
        self.assertTrue(pieces)
        # With section capped at 120 chars and body budget >= 120 chars, we should NOT emit 1-char micro-chunks.
        self.assertLess(len(pieces), 10)
        self.assertGreaterEqual(min(len(p) for p in pieces), 80)

    def test_be01_superseded_writer_deletes_only_own_staged_chunks(self):
        stored: dict[str, dict] = {}

        class _FakeCollection:
            def get(self, where=None, include=None):
                ids = list(stored.keys())
                return {
                    "ids": ids,
                    "documents": [stored[i]["doc"] for i in ids],
                    "metadatas": [stored[i]["meta"] for i in ids],
                }
            def upsert(self, ids, embeddings, documents, metadatas):
                for i, d, m in zip(ids, documents, metadatas):
                    stored[i] = {"doc": d, "meta": m}
            def update(self, ids, metadatas):
                for i, m in zip(ids, metadatas):
                    if i in stored:
                        stored[i]["meta"] = m
            def delete(self, ids):
                for i in ids:
                    stored.pop(i, None)
            def count(self):
                return len(stored)

        stored["doc-1_v_winner_chunk_0"] = {
            "doc": "winner body",
            "meta": {"device_uuid": "dev-a", "doc_id": "doc-1", "rag_status": "ready", "vector_generation": "winner"},
        }
        fake_col = _FakeCollection()
        with (
            patch.object(vs, "get_or_create_collection", return_value=fake_col),
            patch.object(vs, "embed_text_batches", return_value=[(0, [[0.1, 0.2]])]),
            patch.object(vs, "_claim_active_vector_generation", return_value="superseded"),
        ):
            result = vs.chunk_and_store(
                "new body text for loser writer",
                device_uuid="dev-a",
                doc_id="doc-1",
                client=object(),
            )
        self.assertEqual(result.get("fenced_out"), "superseded")
        # Winner's chunk MUST remain intact!
        self.assertIn("doc-1_v_winner_chunk_0", stored)
        self.assertEqual(len(stored), 1)

    def test_be02_claim_uses_rpc_when_available(self):
        class _RpcClient:
            def __init__(self):
                self.calls = []
            def rpc(self, name, params):
                self.calls.append((name, params))
                return self
            def execute(self):
                return MagicMock(data=[{"id": "job-1", "status": "processing"}])

        client = _RpcClient()
        claimed = bg.claim_next_pending_jobs(
            client=client, worker_id="w-1", max_concurrent_per_device=1, limit=2,
            now=datetime.now(timezone.utc),
        )
        self.assertEqual(len(claimed), 1)
        self.assertEqual(client.calls[0][0], "claim_background_jobs")
        self.assertEqual(client.calls[0][1]["p_max_concurrent_per_device"], 1)

    def test_be04_reader_qa_rejects_deleting_document(self):
        class _Query:
            def select(self, *_a): return self
            def eq(self, *_a): return self
            def limit(self, *_a): return self
            def execute(self): return MagicMock(data=[{"id": "doc-1", "parse_status": "deleting"}])

        class _Client:
            def table(self, _name): return _Query()

        payload = ReaderQaRequest(
            question="test?",
            current_doc_id="11111111-1111-4111-8111-111111111111",
            current_paragraph_id="p1",
            current_paragraph_text="text",
        )
        with self.assertRaises(HTTPException) as ctx:
            reader_qa._assert_current_doc_exists(_Client(), payload, "dev-a")
        self.assertEqual(ctx.exception.status_code, 404)

    def test_be07_paid_rate_limit_attached_to_cards_memories_study_guides(self):
        for router in (handwritten_cards.router, memories.router, study_guides.router):
            post_or_patch = [
                r for r in router.routes
                if any(m in getattr(r, "methods", set()) for m in ("POST", "PATCH"))
                and "/links" not in getattr(r, "path", "")
            ]
            self.assertTrue(post_or_patch)
            for route in post_or_patch:
                dep_calls = [d.call for d in route.dependant.dependencies]
                self.assertIn(enforce_paid_rate_limit, dep_calls, f"Missing rate limit on {route.path}")

    def test_be08_sanitize_upstream_diagnostic_redacts_signed_urls_and_tokens(self):
        raw = "GET https://oss.example.com/a.pdf?OSSAccessKeyId=abc&Signature=xyz failed Bearer secret123 token=tok456"
        cleaned = rag._sanitize_upstream_diagnostic(raw)
        self.assertNotIn("Signature=xyz", cleaned)
        self.assertNotIn("secret123", cleaned)
        self.assertNotIn("tok456", cleaned)
        self.assertIn("[redacted]", cleaned)

    def test_be15_rate_limiter_enables_wal_mode(self):
        with tempfile.TemporaryDirectory() as tmp:
            db_path = Path(tmp) / "rl.sqlite3"
            SqliteRateLimiter(
                db_path=str(db_path),
                per_device_per_min=5, per_device_per_day=50, per_ip_per_min=10, global_per_day=100,
            )
            with sqlite3.connect(db_path) as conn:
                mode = conn.execute("PRAGMA journal_mode").fetchone()[0]
            self.assertEqual(str(mode).lower(), "wal")


if __name__ == "__main__":
    unittest.main()
