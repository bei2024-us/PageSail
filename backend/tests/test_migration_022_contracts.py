from pathlib import Path
from unittest.mock import MagicMock, patch
import asyncio
import unittest
from uuid import uuid4

from fastapi import BackgroundTasks, UploadFile
from io import BytesIO

from app.api.v1 import documents as documents_api
from app.services import document_parse_service as parse_service


class Migration022AndContractsTest(unittest.TestCase):
    def test_migration_022_contains_guards_rpc_and_rollback(self):
        sql = Path(__file__).resolve().parents[1].joinpath(
            "migrations/022_integrity_and_worker_guards.sql"
        ).read_text(encoding="utf-8")
        self.assertIn("documents_device_web_source_url_active", sql)
        self.assertIn("idx_background_jobs_one_active_resource", sql)
        self.assertIn("active_vector_generation", sql)
        self.assertIn("claim_background_jobs", sql)
        self.assertIn("for update skip locked", sql.lower())
        self.assertIn("pg_advisory_xact_lock", sql)
        self.assertIn("drop function if exists public.claim_background_jobs", sql.lower())

    def test_upload_voice_note_forwards_document_purpose(self):
        captured: dict = {}
        fake_upload = MagicMock(path=Path("/tmp/nonexistent-voice-test.wav"))

        async def _fake_store(*_args, **_kwargs):
            return fake_upload

        def _fake_insert(**kwargs):
            captured.update(kwargs)
            return {"id": str(uuid4())}

        deps = documents_api._parse_deps()
        deps = deps.__class__(
            **{
                **deps.__dict__,
                "get_supabase_client": lambda: MagicMock(),
                "scoped_client": lambda client, _dev: client,
                "store_validated_voice_upload": _fake_store,
                "insert_document_row": _fake_insert,
                "create_background_job": lambda **_kw: "job-1",
                "schedule_background_task": lambda *_a, **_kw: None,
            }
        )
        file = UploadFile(filename="note.wav", file=BytesIO(b"RIFFdata"))
        resp = asyncio.run(
            parse_service.upload_voice_note(
                deps,
                BackgroundTasks(),
                file,
                5,
                "测试笔记",
                "11111111-1111-4111-8111-111111111111",
                None,
                document_purpose="study",
            )
        )
        self.assertTrue(resp.doc_id)
        self.assertEqual(captured.get("document_purpose"), "study")

    def test_revectorize_enqueue_recovers_from_unique_violation_23505(self):
        doc_id = uuid4()
        calls = {"select": 0}

        class _Query:
            def select(self, *_a): return self
            def eq(self, *_a): return self
            def in_(self, *_a): return self
            def limit(self, *_a): return self
            def execute(self):
                calls["select"] += 1
                data = [] if calls["select"] == 1 else [{"id": "job-winner"}]
                return MagicMock(data=data)

        class _Client:
            def table(self, _name): return _Query()

        deps = documents_api._parse_deps()
        deps = deps.__class__(
            **{
                **deps.__dict__,
                "get_supabase_client": lambda: _Client(),
                "scoped_client": lambda client, _dev: client,
                "fetch_document": lambda *_a, **_kw: MagicMock(
                    data=[{
                        "id": str(doc_id),
                        "title": "Demo",
                        "raw_content": "这是足够长的可读正文，用于验证并发入队冲突恢复。",
                        "parse_status": "ready",
                        "indexability_level": "good",
                    }]
                ),
                "create_background_job": MagicMock(side_effect=RuntimeError("23505 idx_background_jobs_one_active_resource")),
            }
        )
        with patch.object(documents_api, "_parse_deps", return_value=deps):
            resp = parse_service.revectorize_document_sync(
                deps,
                doc_id,
                "11111111-1111-4111-8111-111111111111",
                enqueue=True,
            )
        self.assertEqual(resp.rag_status, "pending")
        self.assertEqual(resp.job_id, "job-winner")


if __name__ == "__main__":
    unittest.main()
