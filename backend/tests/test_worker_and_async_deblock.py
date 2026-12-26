import asyncio
from datetime import datetime, timedelta, timezone
from threading import Event
import time
from types import SimpleNamespace
import unittest
from unittest.mock import patch
from uuid import uuid4

from fastapi import BackgroundTasks, HTTPException

from app.api.v1 import documents, rag
from app.core.config import settings
from app.core.scoped_db import TenantScopedClient
from app.services import background_job_service as jobs
from app.worker import JobWorker
from tests.test_background_job_service import _FakeDB, _Query


async def probe(route):
    async def timer():
        await asyncio.sleep(0.02)
        return time.monotonic()

    async def request():
        await route
        return time.monotonic()

    return await asyncio.gather(request(), timer())


class Routes(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        rag.clear_inline_rag_cache()
        self.addCleanup(rag.clear_inline_rag_cache)
        self.enterContext(patch.multiple(settings, rag_query_cache_enabled=True,
                          rag_query_cache_ttl_sec=60, rag_query_cache_max_entries=10,
                          rag_rerank_enabled=True, rag_rerank_score_gap_threshold=0,
                          rag_min_embedding_score=0.2))
        self.embed = self.enterContext(patch.object(rag, "embed_texts", return_value=[[1.0]]))
        self.rerank = self.enterContext(patch.object(rag, "rerank_texts", return_value=[]))
        self.enterContext(patch.object(rag, "get_authorized_ready_doc_ids",
                                       side_effect=lambda _device, doc_ids: set(doc_ids)))
        self.meta = [{"doc_id": i, "device_uuid": "A", "rag_status": "ready"} for i in "abc"]
        collection = self.enterContext(patch.object(rag, "get_or_create_collection")).return_value
        collection.query.return_value = {"ids": [list("abc")], "documents": [list("abc")],
                                         "distances": [[0.1, 0.2, 0.3]], "metadatas": [self.meta]}
        self.request = rag.RagInlineRequest(current_text="test query", top_k=3)

    async def test_embedding_does_not_block(self):
        def slow(_):
            time.sleep(0.15)
            return [[1.0]]

        self.embed.side_effect = slow
        finished, tick = await probe(rag.inline_rag_retrieve(self.request, "A"))
        self.assertLess(tick, finished)

    async def test_list_does_not_block(self):
        def slow():
            time.sleep(0.15)
            return SimpleNamespace(data=[])

        with (patch.object(documents, "get_supabase_client") as db,
              patch.object(documents, "_retry_pending_object_deletions_best_effort")):
            query = db.return_value.table.return_value.select.return_value.eq.return_value.eq.return_value
            query.order.return_value.range.return_value.execute.side_effect = slow
            finished, tick = await probe(documents.list_documents(10, 0, "A"))
            self.assertLess(tick, finished)

    async def test_bad_rerank_does_not_cache(self):
        self.rerank.side_effect = [[], [SimpleNamespace(index=3, score=1)]]
        with patch.object(rag, "_cache_response") as cache:
            for _ in range(2):
                response = await rag.inline_rag_retrieve(self.request, "A")
                self.assertFalse(response.trace.rerank_applied)
                self.assertEqual(response.trace.rerank_error, "empty_rerank_results")
                self.assertEqual([hit.doc_id for hit in response.hits], list("abc"))
            cache.assert_not_called()
        self.assertEqual(self.rerank.call_count, 2)

    async def test_missing_metadata(self):
        del self.meta[0]["device_uuid"]
        del self.meta[1]["rag_status"]
        response = await rag.inline_rag_retrieve(self.request, "A")
        self.assertEqual([hit.doc_id for hit in response.hits], ["c"])
        self.rerank.assert_not_called()

    async def test_revectorize_modes(self):
        doc_id = uuid4()
        db = _FakeDB({"documents": [{"id": str(doc_id), "device_uuid": "A", "title": "Doc",
                                    "parse_status": "ready", "raw_content": "Body"}]})
        with (patch.object(documents, "get_supabase_client", return_value=db),
              patch.object(BackgroundTasks, "add_task") as add,
              patch.object(documents, "_vectorize_document_content",
                           return_value={"chunk_count": 2, "collection_count": 4}) as vectorize,
              patch.object(settings, "background_worker_mode", "pg_worker")):
            response = await documents.revectorize_document(doc_id, "A")
            self.assertEqual(response.rag_status, "pending")
            vectorize.assert_not_called()
            add.assert_not_called()
            job, = db.tables["background_jobs"]
            self.assertEqual(response.job_id, job["id"])
            for status in ("pending", "processing"):
                job["status"] = status
                repeat = await documents.revectorize_document(doc_id, "A")
                self.assertEqual((repeat.rag_status, repeat.job_id), ("pending", job["id"]))
                self.assertEqual(len(db.tables["background_jobs"]), 1)
            job["status"] = "pending"
            self.assertEqual((job["job_type"], job["status"], job["resource_id"]),
                             ("document_vectorize", "pending", str(doc_id)))
            self.assertEqual(job["metadata"], {"doc_id": str(doc_id), "source": "revectorize"})
            JobWorker(db).run_once()
            self.assertEqual(job["status"], "ready")
            vectorize.assert_called_once()
            with patch.object(documents, "create_background_job", return_value=None):
                with self.assertRaises(HTTPException) as error:
                    await documents.revectorize_document(doc_id, "A")
                self.assertEqual(error.exception.status_code, 503)
            settings.background_worker_mode = "inline"
            response = await documents.revectorize_document(doc_id, "A")
            self.assertEqual((response.rag_status, response.vector_chunk_count), ("ready", 2))
            self.assertIsNone(response.job_id)
            self.assertEqual(vectorize.call_count, 2)
            self.assertEqual(len(db.tables["background_jobs"]), 1)
            with patch.object(db, "next_id", return_value=str(uuid4())):
                await documents.create_document(
                    documents.DocumentCreate(title="Doc", raw_content="Body"), BackgroundTasks(), "A", None,
                )
            add.assert_called_once()


NOW = datetime(2026, 12, 24, tzinfo=timezone.utc)


def row(key, device="A", **fields):
    return {"id": key, "device_uuid": device, "job_type": "document_vectorize", "status": "pending",
            "attempt_count": 0, "max_attempts": 3, "created_at": NOW.isoformat(), **fields}


class Queue(unittest.TestCase):
    def test_resource_exclusion_across_and_within_claims(self):
        db = _FakeDB({"background_jobs": [
            row("active", resource_id="x", status="processing"), row("blocked", resource_id="x"),
            row("first", resource_id="y"), row("duplicate", resource_id="y"),
            row("other-device", "B", resource_id="x"),
            row("other-type", resource_id="x", job_type="document_parse"),
            row("empty1", resource_id=""), row("empty2", resource_id=""),
        ]})
        claims = jobs.claim_next_pending_jobs(client=db, worker_id="w", max_concurrent_per_device=10, limit=10)
        self.assertEqual([item["id"] for item in claims], ["first", "other-device", "other-type", "empty1"])

    def test_inline_jobs_do_not_consume_vector_worker_capacity(self):
        db = _FakeDB({"background_jobs": [
            row("parse", job_type="document_parse", status="processing"),
            row("podcast", job_type="document_podcast", status="processing"),
            row("vector"), row("over-cap"),
        ]})
        claims = jobs.claim_next_pending_jobs(client=db, worker_id="w", job_types=["document_vectorize"],
                                              max_concurrent_per_device=1)
        self.assertEqual([item["id"] for item in claims], ["vector"])

    def test_cap_and_existing_processing(self):
        db = _FakeDB({"background_jobs": [row("1"), row("2"), row("3", "B")]})
        for worker, expected in (("first", ["1", "3"]), ("second", [])):
            claims = jobs.claim_next_pending_jobs(client=db, worker_id=worker, max_concurrent_per_device=1)
            self.assertEqual([item["id"] for item in claims], expected)

    def test_competing_claim_and_heartbeat(self):
        db = _FakeDB({"background_jobs": [row("1")]})
        original = _Query.update

        def race(query, payload):
            with patch.object(_Query, "update", original):
                self.assertEqual(len(jobs.claim_next_pending_jobs(client=db, worker_id="winner")), 1)
            return original(query, payload)

        with patch.object(_Query, "update", race):
            self.assertEqual(jobs.claim_next_pending_jobs(client=db, worker_id="late"), [])
        for worker, device, ok in (("late", "A", False), ("winner", "B", False), ("winner", "A", True)):
            self.assertEqual(jobs.heartbeat_background_job(client=db, worker_id=worker, device_uuid=device,
                                                           job_id="1", now=NOW), ok)

    def test_heartbeat_fences_attempt_count(self):
        db = _FakeDB({"background_jobs": [row("1", status="processing", worker_id="w", attempt_count=2)]})
        self.assertFalse(jobs.heartbeat_background_job(
            client=db, worker_id="w", device_uuid="A", job_id="1", now=NOW, attempt_count=1,
        ))
        self.assertTrue(jobs.heartbeat_background_job(
            client=db, worker_id="w", device_uuid="A", job_id="1", now=NOW, attempt_count=2,
        ))

    def test_backoff_until_exhaustion(self):
        db = _FakeDB({"background_jobs": [row("1")]})
        now = NOW
        for attempt, delay in enumerate((15, 30, None), 1):
            claim, = jobs.claim_next_pending_jobs(client=db, worker_id="w", now=now)
            self.assertEqual(claim["attempt_count"], attempt)
            result = jobs.schedule_background_job_retry_or_fail(
                client=db, device_uuid="A", job_id="1", attempt_count=attempt, max_attempts=3,
                error_code="failed", error_message="x" * 600, now=now,
            )
            current = db.tables["background_jobs"][0]
            self.assertIsNone(current["worker_id"])
            self.assertEqual(len(current["error_message"]), 500)
            if delay:
                self.assertEqual(result, "retry_scheduled")
                now += timedelta(seconds=delay)
                self.assertEqual(current["next_run_at"], now.isoformat())
                self.assertFalse(jobs.claim_next_pending_jobs(client=db, worker_id="w", now=now - timedelta(seconds=1)))
            else:
                self.assertEqual((result, current["status"], current["completed_at"]), ("failed", "failed", now.isoformat()))
                self.assertIsNone(current["next_run_at"])

    def test_reap(self):
        old = (NOW - timedelta(minutes=11)).isoformat()
        active = dict(status="processing", updated_at=old, worker_id="w")
        db = _FakeDB({"background_jobs": [row("1", **active, heartbeat_at=old, attempt_count=1),
                                          row("2", **active, attempt_count=3),
                                          row("3", **active, heartbeat_at=NOW.isoformat())]})
        results = jobs.reap_stale_processing_jobs(client=db, stale_minutes=10, now=NOW)
        self.assertEqual([r["outcome"] for r in results], ["retry_scheduled", "failed"])
        self.assertEqual([r["status"] for r in db.tables["background_jobs"]], ["pending", "failed", "processing"])

    def test_heartbeat_during_reap_preserves_lease(self):
        old = (NOW - timedelta(minutes=11)).isoformat()
        db = _FakeDB({"background_jobs": [row("1", status="processing", worker_id="w", attempt_count=1,
                                             heartbeat_at=old, updated_at=old)]})
        schedule = jobs.schedule_background_job_retry_or_fail

        def race(**kwargs):
            jobs.heartbeat_background_job(client=db, job_id="1", worker_id="w", device_uuid="A", now=NOW)
            return schedule(**kwargs)

        with patch.object(jobs, "schedule_background_job_retry_or_fail", side_effect=race):
            self.assertEqual(jobs.reap_stale_processing_jobs(client=db, stale_minutes=10, now=NOW), [])
        self.assertEqual(db.tables["background_jobs"][0]["status"], "processing")

    def test_renewal_and_late_completion(self):
        db = _FakeDB({"background_jobs": [row("1")]})
        worker = JobWorker(db, "w")
        renewed = Event()
        heartbeat = worker._heartbeat

        def beat(job, now):
            result = heartbeat(job, now)
            if beats.call_count > 1:
                renewed.set()
            return result

        def handle(client, job):
            if renewed.wait(2):
                client.table("background_jobs").update({"worker_id": "replacement"}).eq("id", job["id"]).execute()

        worker.register_handler("document_vectorize", handle)
        with (patch.object(settings, "worker_heartbeat_interval_sec", 0.01),
              patch.object(worker, "_heartbeat", side_effect=beat) as beats):
            worker.run_once()
        current = db.tables["background_jobs"][0]
        self.assertEqual((current["worker_id"], current["status"]), ("replacement", "processing"))

    def test_lost_heartbeat_ownership_skips_completion(self):
        db = _FakeDB({"background_jobs": [row("1")]})
        worker = JobWorker(db, "w")
        ownership_lost = Event()

        def beat(_job, _now):
            if beat.calls:
                ownership_lost.set()
                return False
            beat.calls = True
            return True

        beat.calls = False

        def handle(client, job):
            self.assertTrue(ownership_lost.wait(2))

        worker.register_handler("document_vectorize", handle)
        with patch.object(settings, "worker_heartbeat_interval_sec", 0.01):
            with patch.object(worker, "_heartbeat", side_effect=beat):
                worker.run_once(now=NOW)

        current = db.tables["background_jobs"][0]
        self.assertEqual((current["worker_id"], current["status"]), ("w", "processing"))

    def test_dispatch(self):
        db = _FakeDB({"background_jobs": [row("1"), row("2", "B"), row("3", job_type="study_guide")]})
        worker = JobWorker(db, "worker")

        def handle(client, job):
            self.assertIsInstance(client, TenantScopedClient)
            rows = client.table("background_jobs").select("*").execute().data
            self.assertEqual({r["device_uuid"] for r in rows}, {job["device_uuid"]})
            if job["id"] == "2":
                raise RuntimeError("secret-value")

        worker.register_handler("document_vectorize", handle)
        with self.assertLogs("app.worker") as logs:
            self.assertEqual(worker.run_once(now=NOW), 3)
        success, retry, unsupported = db.tables["background_jobs"]
        self.assertEqual(success["status"], "ready")
        self.assertEqual(retry["status"], "pending")
        self.assertTrue(retry["next_run_at"])
        self.assertNotIn("secret-value", str(logs.output) + str(retry))
        self.assertEqual((unsupported["status"], unsupported["error_code"]), ("failed", "unsupported_job_type"))
