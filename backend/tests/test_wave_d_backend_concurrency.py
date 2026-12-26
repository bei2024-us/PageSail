import asyncio
from datetime import datetime, timedelta, timezone
import zipfile
import threading
import time
import unittest
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

import httpx
from fastapi import BackgroundTasks
from fastapi.testclient import TestClient

import main
from app.api.v1 import documents, insight_tree, mind_sync
from app.core import db
from app.core.background_executor import schedule_background_task
from app.core.config import settings
from app.core.http_timeouts import remaining_timeout, upstream_timeout
from app.services import background_job_service as jobs
from app.services import mineru_parser_service, vectorizer_service
from tests.test_background_job_service import _FakeDB
from tests.test_document_podcast_stale_recovery import (
    _FakeSupabaseClient,
    _background_job_row,
    _podcast_row,
)


class WaveDTimeoutTest(unittest.TestCase):
    def test_timeout_factory_clamps_components(self):
        timeout = upstream_timeout(2, connect=20, write=20, pool=20)
        self.assertEqual(timeout.read, 2)
        self.assertEqual(timeout.connect, 2)
        self.assertEqual(timeout.write, 2)
        self.assertEqual(timeout.pool, 2)

        timeout = upstream_timeout(60)
        self.assertEqual(timeout.connect, 3)
        self.assertEqual(timeout.write, 10)
        self.assertEqual(timeout.pool, 5)

    def test_remaining_timeout_expires(self):
        with patch("app.core.http_timeouts.time.monotonic", return_value=100.0):
            self.assertIsNone(remaining_timeout(99.0, 30.0))
            timeout = remaining_timeout(110.0, 30.0)
        self.assertIsInstance(timeout, httpx.Timeout)
        self.assertEqual(timeout.read, 10.0)


class WaveDHealthTest(unittest.TestCase):
    def test_health_liveness_and_deep_readiness(self):
        client = TestClient(main.app)
        with patch.object(settings, "supabase_url", "https://offline.invalid"), patch.object(
            settings, "supabase_service_key", "key"
        ), patch.object(main, "check_db_connection", return_value=True) as check:
            response = client.get("/health")
            self.assertEqual(response.json()["podcast_protocol"], "measured-v1")
            self.assertFalse(response.json()["db_checked"])
            check.assert_not_called()

            response = client.get("/health?deep=true")
            self.assertEqual(response.json()["db_checked"], True)
            check.assert_called_once()

            response = client.get("/ready")
            self.assertEqual(response.status_code, 200)
            self.assertTrue(response.json()["db_connected"])

        with patch.object(main, "check_db_connection", return_value=False):
            response = client.get("/api/ready")
        self.assertEqual(response.status_code, 503)
        self.assertEqual(response.json()["status"], "degraded")

    def test_db_probe_closes_short_lived_client_and_empty_credentials_short_circuits(self):
        with patch.object(settings, "supabase_url", ""), patch.object(settings, "supabase_service_key", ""), patch.object(
            db.httpx, "Client"
        ) as client:
            self.assertFalse(db.check_db_connection())
            client.assert_not_called()

        probe_http = MagicMock()
        probe_client = MagicMock()
        with (
            patch.object(settings, "supabase_url", "https://offline.invalid"),
            patch.object(settings, "supabase_service_key", "key"),
            patch.object(db.httpx, "Client", return_value=probe_http),
            patch.object(db, "create_client", return_value=probe_client),
        ):
            self.assertTrue(db.check_db_connection())
        probe_client.table.return_value.select.return_value.limit.return_value.retry.assert_called_once_with(False)
        probe_http.close.assert_called_once()


class WaveDExecutorTest(unittest.IsolatedAsyncioTestCase):
    async def test_background_task_uses_bounded_executor(self):
        tasks = BackgroundTasks()
        add = MagicMock(wraps=tasks.add_task)
        tasks.add_task = add
        seen = []

        def work():
            seen.append(threading.current_thread().name)

        schedule_background_task(tasks, work)
        add.assert_called_once()
        await tasks()
        self.assertTrue(seen[0].startswith("pagesail-bg"))


class WaveDStaleRecoveryTest(unittest.TestCase):
    def test_active_fresh_job_blocks_resource_reaping(self):
        cutoff = datetime.now(timezone.utc) - timedelta(minutes=10)
        client = MagicMock()
        query = client.table.return_value.select.return_value.eq.return_value.eq.return_value.eq.return_value
        query.in_.return_value.execute.return_value.data = [
            {"heartbeat_at": datetime.now(timezone.utc).isoformat()}
        ]
        self.assertTrue(
            jobs.has_active_fresh_background_job(
                client=client,
                device_uuid="device",
                job_type="document_podcast",
                resource_id="podcast",
                cutoff=cutoff,
            )
        )

    def test_document_podcast_reaper_keeps_resource_with_fresh_heartbeat(self):
        podcast = _podcast_row(status="pending", created_at="2020-01-01T00:00:00+00:00")
        job = _background_job_row(status="pending", updated_at="2020-01-01T00:00:00+00:00")
        job["heartbeat_at"] = datetime.now(timezone.utc).isoformat()
        client = _FakeSupabaseClient([podcast], [job])
        documents._reap_stale_document_podcasts(client, podcast["device_uuid"], podcast["doc_id"])
        self.assertEqual(client.tables["document_podcasts"][0]["status"], "pending")

    def test_mind_sync_reaper_keeps_resource_with_fresh_heartbeat(self):
        archive = {
            "id": "archive-1",
            "device_uuid": "device",
            "status": "pending",
            "created_at": "2020-01-01T00:00:00+00:00",
            "updated_at": "2020-01-01T00:00:00+00:00",
        }
        job = {
            "id": "job-1",
            "device_uuid": "device",
            "job_type": "mind_sync",
            "resource_id": "archive-1",
            "status": "pending",
            "updated_at": "2020-01-01T00:00:00+00:00",
            "heartbeat_at": datetime.now(timezone.utc).isoformat(),
        }
        client = _FakeDB({"mind_sync_archives": [archive], "background_jobs": [job]})
        mind_sync._reap_stale_pending(client, "device")
        self.assertEqual(client.tables["mind_sync_archives"][0]["status"], "pending")

    def test_ready_document_is_reconciled_instead_of_failed(self):
        doc_id = "doc-ready"
        client = _FakeDB(
            {
                "documents": [{"id": doc_id, "device_uuid": "device", "parse_status": "ready"}],
                "background_jobs": [{
                    "id": "job-ready",
                    "device_uuid": "device",
                    "job_type": "document_parse",
                    "resource_id": doc_id,
                    "status": "processing",
                    "updated_at": "2020-01-01T00:00:00+00:00",
                    "created_at": "2020-01-01T00:00:00+00:00",
                }],
            }
        )
        self.assertEqual(documents._fail_stale_document_parse_jobs(client, "device"), 0)
        self.assertEqual(client.tables["documents"][0]["parse_status"], "ready")
        self.assertEqual(client.tables["background_jobs"][0]["status"], "ready")

    def test_mark_parse_error_is_fenced_to_pending_processing(self):
        client = _FakeDB({"documents": [{
            "id": "doc-ready",
            "device_uuid": "device",
            "parse_status": "ready",
        }]})
        documents._mark_document_parse_error(client=client, doc_id="doc-ready", device_uuid="device")
        self.assertEqual(client.tables["documents"][0]["parse_status"], "ready")


class WaveDDeadlineTest(unittest.TestCase):
    def test_embedding_retry_stops_at_global_deadline(self):
        client = MagicMock()
        client.embeddings.create.side_effect = httpx.TimeoutException("timed out")
        with (
            patch.object(vectorizer_service.settings, "qwen_embedding_timeout_sec", 1),
            patch.object(vectorizer_service.settings, "qwen_embedding_max_retries", 5),
            patch.object(vectorizer_service.settings, "qwen_embedding_retry_base_delay_sec", 10),
            patch.object(vectorizer_service.time, "monotonic", side_effect=[0.0, 2.1]),
        ):
            with self.assertRaises(TimeoutError):
                vectorizer_service._embed_qwen_batch_with_retry(
                    client, ["text"], batch_start=0, total_count=1
                )

    def test_mineru_request_passes_deadline_timeout(self):
        response = MagicMock()
        response.raise_for_status.return_value = None
        fake_client = MagicMock()
        fake_client.__enter__.return_value = fake_client
        fake_client.request.return_value = response
        with patch.object(mineru_parser_service, "_http_client", return_value=fake_client):
            result = mineru_parser_service._request_with_retry(
                "GET",
                "https://example.test",
                operation="test",
                deadline=time.monotonic() + 10,
            )
        self.assertIs(result, response)
        self.assertIsInstance(fake_client.request.call_args.kwargs["timeout"], httpx.Timeout)


class WaveDRouteOffloadTest(unittest.IsolatedAsyncioTestCase):
    async def test_representative_routes_do_not_block_event_loop(self):
        async def probe(route):
            async def tick():
                await asyncio.sleep(0.02)
                return time.monotonic()

            async def request():
                await route
                return time.monotonic()

            return await asyncio.gather(request(), tick())

        slow_result = SimpleNamespace(data=[])
        fake_client = MagicMock()
        fake_client.table.return_value.select.return_value.eq.return_value.order.return_value.range.return_value.execute.side_effect = (
            lambda: (time.sleep(0.12) or slow_result)
        )
        with (
            patch.object(mind_sync, "get_supabase_client", return_value=fake_client),
            patch.object(mind_sync, "scoped_client", return_value=fake_client),
            patch.object(mind_sync, "_reap_stale_pending", side_effect=lambda *args, **kwargs: time.sleep(0.12)),
        ):
            finished, tick = await probe(mind_sync.list_mind_sync_archives(BackgroundTasks(), "device", 20, 0))
        self.assertLess(tick, finished)

        docs_client = MagicMock()
        docs_client.table.return_value.select.return_value.eq.return_value.eq.return_value.limit.return_value.execute.return_value = SimpleNamespace(data=[{"id": "doc"}])
        with (
            patch.object(documents, "get_supabase_client", return_value=docs_client),
            patch.object(documents, "scoped_client", return_value=docs_client),
            patch.object(documents, "_reap_stale_document_podcasts", side_effect=lambda *args, **kwargs: time.sleep(0.12)),
            patch.object(
                documents,
                "_fetch_document_podcast_details",
                return_value=[{
                    "id": "22222222-2222-2222-2222-222222222222",
                    "doc_id": "11111111-1111-1111-1111-111111111111",
                    "device_uuid": "device",
                    "theme": "theme",
                    "status": "ready",
                    "audio_url": "",
                    "script_text": "",
                    "created_at": datetime.now(timezone.utc).isoformat(),
                }],
            ),
        ):
            finished, tick = await probe(documents.get_latest_document_podcast("doc", BackgroundTasks(), "device"))
        self.assertLess(tick, finished)

        insight_client = MagicMock()
        insight_client.table.return_value.select.return_value.eq.return_value.order.return_value.limit.return_value.execute.side_effect = (
            lambda: (time.sleep(0.12) or SimpleNamespace(data=[]))
        )
        with patch.object(insight_tree, "get_supabase_client", return_value=insight_client), patch.object(
            insight_tree, "scoped_client", return_value=insight_client
        ):
            finished, tick = await probe(
                insight_tree.generate_insight_tree(SimpleNamespace(), "device")
            )
        self.assertLess(tick, finished)


class WaveDD2LimitsTest(unittest.IsolatedAsyncioTestCase):
    async def test_async_byok_stream_is_cancellable_and_closes_response(self):
        from app.core.byok import ByokLlmConfig
        from app.services import byok_llm_client as gateway

        class Response:
            status_code = 200
            def __init__(self):
                self.closed = False
                self.gate = asyncio.Event()
            async def aiter_bytes(self):
                yield b'data: {"choices":[{"delta":{"content":"ok"}}]}\n'
                await self.gate.wait()
            async def __aenter__(self):
                return self
            async def __aexit__(self, *args):
                self.closed = True

        class Stream:
            def __init__(self, response): self.response = response
            async def __aenter__(self): return self.response
            async def __aexit__(self, *args): await self.response.__aexit__(*args)

        class Client:
            instances = []
            def __init__(self, **kwargs):
                self.response = Response()
                self.__class__.instances.append(self)
            async def __aenter__(self): return self
            async def __aexit__(self, *args): return None
            def stream(self, *args, **kwargs): return Stream(self.response)

        with patch.object(gateway.httpx, "AsyncClient", Client):
            config = gateway.ByokLlmConfig("openai_chat", "https://example.test/v1", "secret-key", "m")
            stream = gateway.astream_text_completion(config, system_prompt="s", user_prompt="u")
            self.assertEqual(await stream.__anext__(), "ok")
            pending = asyncio.create_task(stream.__anext__())
            await asyncio.sleep(0)
            pending.cancel()
            with self.assertRaises(asyncio.CancelledError):
                await pending
            await stream.aclose()
            self.assertTrue(Client.instances[0].response.closed)

    def test_limited_read_checks_header_and_chunks(self):
        from app.core.http_timeouts import read_limited_bytes
        response = httpx.Response(200, headers={"content-length": "5"}, content=b"hello")
        self.assertEqual(read_limited_bytes(response, max_bytes=5), b"hello")
        oversized = httpx.Response(200, headers={"content-length": "6"}, content=b"hello!")
        with self.assertRaisesRegex(ValueError, "exceeds 5"):
            read_limited_bytes(oversized, max_bytes=5)


class WaveDD2ZipTest(unittest.TestCase):
    def _zip(self, entries):
        import io
        output = io.BytesIO()
        with zipfile.ZipFile(output, "w") as archive:
            for name, data in entries:
                archive.writestr(name, data)
        return output.getvalue()

    def test_zip_validation_rejects_traversal_and_member_count(self):
        import io
        from app.services import mineru_parser_service as mineru
        for entries in (([("../evil.md", b"x")]), ([(f"{i}.md", b"x") for i in range(mineru._MAX_ZIP_MEMBER_COUNT + 1)])):
            with zipfile.ZipFile(io.BytesIO(self._zip(entries))) as archive:
                with self.assertRaises(mineru.MinerUParseError):
                    mineru.validate_zip_archive(archive)

    def test_streaming_zip_member_budget_catches_spoofed_header(self):
        import io
        from app.services import mineru_parser_service as mineru
        raw = self._zip([("x.bin", b"x" * 1024)])
        with zipfile.ZipFile(io.BytesIO(raw)) as archive:
            with self.assertRaises(mineru.MinerUParseError):
                mineru.read_zip_member_limited(archive, "x.bin", max_bytes=10)
