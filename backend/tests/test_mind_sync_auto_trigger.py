import unittest
from copy import deepcopy
from datetime import datetime, timedelta, timezone
from unittest.mock import patch

from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api.v1 import mind_sync as mind_sync_api
from app.core.deps import get_device_uuid


_DEVICE = "11111111-1111-1111-1111-111111111111"
_ARCHIVE_ID = "22222222-2222-2222-2222-222222222222"


class _FakeResult:
    def __init__(self, data):
        self.data = data


def _iso(days_delta: int) -> str:
    return (datetime.now(timezone.utc) + timedelta(days=days_delta)).isoformat()


def _archive(status: str = "ready", *, created_at: str | None = None):
    return {
        "id": _ARCHIVE_ID,
        "device_uuid": _DEVICE,
        "theme": "自动汇总认知主题：阅读、复盘、思考",
        "script_text": "主持人A：本期回顾。",
        "status": status,
        "audio_url": "https://oss.example.com/mind-sync.mp3" if status == "ready" else "",
        "error_code": None,
        "error_message": None,
        "source_doc_ids": ["doc-old"],
        "created_at": created_at or _iso(-10),
    }


def _doc(doc_id: str, *, created_at: str, title: str | None = None):
    return {
        "id": doc_id,
        "device_uuid": _DEVICE,
        "title": title or f"文档 {doc_id}",
        "raw_content": f"{doc_id} 的正文包含复盘素材和阅读线索。",
        "created_at": created_at,
    }


class _Query:
    def __init__(self, table: str, store: "_Store"):
        self.table = table
        self.store = store
        self.op = "select"
        self.payload = None
        self.filters: list[tuple[str, object]] = []
        self.gt_filters: list[tuple[str, object]] = []
        self.in_filters: list[tuple[str, set[str]]] = []
        self.order_by: tuple[str, bool] | None = None
        self.limit_count: int | None = None

    def select(self, *_a, **_k):
        self.op = "select"
        return self

    def insert(self, payload):
        self.op = "insert"
        self.payload = payload
        return self

    def update(self, payload):
        self.op = "update"
        self.payload = payload
        return self

    def delete(self):
        self.op = "delete"
        return self

    def eq(self, column, value):
        self.filters.append((column, value))
        return self

    def gt(self, column, value):
        self.gt_filters.append((column, value))
        return self

    def in_(self, column, values):
        self.in_filters.append((column, {str(value) for value in values}))
        return self

    def lt(self, column, value):
        self.filters.append((f"lt:{column}", value))
        return self

    def order(self, column, desc=False, **_k):
        self.order_by = (column, bool(desc))
        return self

    def limit(self, count):
        self.limit_count = int(count)
        return self

    def range(self, *_a, **_k):
        return self

    def execute(self):
        self.store.calls.append(self)
        return _FakeResult(self.store.respond(self))


class _Store:
    def __init__(self, *, archives=None, documents=None):
        self.archives = deepcopy(archives or [])
        self.documents = deepcopy(documents or [])
        self.jobs = []
        self.calls: list[_Query] = []

    def table(self, name: str):
        return _Query(name, self)

    @staticmethod
    def _matches(row: dict, query: _Query) -> bool:
        for column, value in query.filters:
            if str(column).startswith("lt:"):
                continue
            if row.get(column) != value:
                return False
        for column, values in query.in_filters:
            if str(row.get(column)) not in values:
                return False
        for column, value in query.gt_filters:
            left = mind_sync_api._parse_archive_datetime(row.get(column))
            right = mind_sync_api._parse_archive_datetime(value)
            if not left or not right or left <= right:
                return False
        return True

    @staticmethod
    def _ordered(rows: list[dict], query: _Query) -> list[dict]:
        if not query.order_by:
            return rows
        column, desc = query.order_by
        return sorted(rows, key=lambda item: str(item.get(column) or ""), reverse=desc)

    def _select_rows(self, rows: list[dict], query: _Query) -> list[dict]:
        selected = [deepcopy(row) for row in rows if self._matches(row, query)]
        selected = self._ordered(selected, query)
        if query.limit_count is not None:
            selected = selected[: query.limit_count]
        return selected

    def respond(self, query: _Query):
        if query.table == "mind_sync_archives":
            if query.op == "insert":
                row = {
                    "id": f"33333333-3333-3333-3333-{len(self.archives) + 1:012d}",
                    "created_at": datetime.now(timezone.utc).isoformat(),
                    **deepcopy(query.payload),
                }
                self.archives.append(row)
                return [deepcopy(row)]
            return self._select_rows(self.archives, query)
        if query.table == "documents":
            return self._select_rows(self.documents, query)
        if query.table == "background_jobs":
            if query.op == "insert":
                row = {
                    "id": f"job-{len(self.jobs) + 1}",
                    **deepcopy(query.payload),
                }
                self.jobs.append(row)
                return [deepcopy(row)]
            return []
        return []


def _client():
    app = FastAPI()
    app.include_router(mind_sync_api.router)
    app.dependency_overrides[get_device_uuid] = lambda: _DEVICE
    return TestClient(app)


class MindSyncAutoTriggerTest(unittest.TestCase):
    def test_disabled_skips_without_db_write(self):
        with patch.object(mind_sync_api, "get_supabase_client") as mock_get_client:
            response = _client().post(
                "/api/v1/mind-sync/auto-trigger-if-needed",
                json={"enabled": False},
            )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["status"], "skipped")
        self.assertEqual(response.json()["reason"], "disabled")
        mock_get_client.assert_not_called()

    def test_pending_exists_skips_without_duplicate_insert(self):
        store = _Store(archives=[_archive("pending")], documents=[_doc("doc-1", created_at=_iso(-1))])
        with (
            patch.object(mind_sync_api, "get_supabase_client", return_value=store),
            patch.object(mind_sync_api, "_generate_audio_and_update_archive") as mock_gen,
        ):
            response = _client().post("/api/v1/mind-sync/auto-trigger-if-needed", json={})

        self.assertEqual(response.status_code, 200)
        payload = response.json()
        self.assertEqual(payload["status"], "skipped")
        self.assertEqual(payload["reason"], "pending_exists")
        self.assertFalse(any(call.op == "insert" and call.table == "mind_sync_archives" for call in store.calls))
        self.assertEqual(store.jobs, [])
        mock_gen.assert_not_called()

    def test_no_documents_skips_without_db_write(self):
        store = _Store(archives=[])
        with (
            patch.object(mind_sync_api, "get_supabase_client", return_value=store),
            patch.object(mind_sync_api, "_generate_audio_and_update_archive") as mock_gen,
        ):
            response = _client().post("/api/v1/mind-sync/auto-trigger-if-needed", json={})

        self.assertEqual(response.status_code, 200)
        payload = response.json()
        self.assertEqual(payload["status"], "skipped")
        self.assertEqual(payload["reason"], "no_documents")
        self.assertEqual(payload["new_doc_count"], 0)
        self.assertFalse(any(call.op == "insert" and call.table == "mind_sync_archives" for call in store.calls))
        self.assertEqual(store.jobs, [])
        mock_gen.assert_not_called()

    def test_not_due_skips_before_period_days(self):
        store = _Store(
            archives=[_archive("ready", created_at=_iso(-1))],
            documents=[_doc("doc-1", created_at=_iso(0)), _doc("doc-2", created_at=_iso(0))],
        )
        with patch.object(mind_sync_api, "get_supabase_client", return_value=store):
            response = _client().post(
                "/api/v1/mind-sync/auto-trigger-if-needed",
                json={"period_days": 7, "min_new_docs": 2},
            )

        self.assertEqual(response.status_code, 200)
        payload = response.json()
        self.assertEqual(payload["status"], "skipped")
        self.assertEqual(payload["reason"], "not_due")
        self.assertEqual(payload["new_doc_count"], 2)
        self.assertIsNotNone(payload["next_eligible_at"])

    def test_failed_archive_does_not_consume_auto_trigger_cooldown(self):
        store = _Store(
            archives=[_archive("failed", created_at=_iso(-1))],
            documents=[_doc("doc-1", created_at=_iso(0)), _doc("doc-2", created_at=_iso(0))],
        )
        with (
            patch.object(mind_sync_api, "get_supabase_client", return_value=store),
            patch.object(mind_sync_api, "_generate_audio_and_update_archive") as mock_gen,
        ):
            response = _client().post(
                "/api/v1/mind-sync/auto-trigger-if-needed",
                json={"period_days": 7, "min_new_docs": 2},
            )

        self.assertEqual(response.status_code, 200)
        payload = response.json()
        self.assertEqual(payload["status"], "triggered")
        self.assertEqual(payload["reason"], "triggered")
        mock_gen.assert_called_once()

    def test_build_theme_and_script_avoids_unverified_synthesis_without_cooccurrence(self):
        _theme, script = mind_sync_api._build_theme_and_script(
            [
                {"title": "量子纠错导论", "raw_content": "表面码用于容错量子计算。"},
                {"title": "城市植物学笔记", "raw_content": "乔木蒸腾作用调节微气候。"},
            ],
            force_regenerate=False,
        )
        self.assertNotIn("连接成可执行的方法", script)
        self.assertIn("暂未发现明显共现", script)

    def test_not_enough_new_docs_skips(self):
        latest_created = _iso(-10)
        store = _Store(
            archives=[_archive("ready", created_at=latest_created)],
            documents=[_doc("doc-1", created_at=_iso(-1))],
        )
        with patch.object(mind_sync_api, "get_supabase_client", return_value=store):
            response = _client().post(
                "/api/v1/mind-sync/auto-trigger-if-needed",
                json={"period_days": 7, "min_new_docs": 2},
            )

        self.assertEqual(response.status_code, 200)
        payload = response.json()
        self.assertEqual(payload["status"], "skipped")
        self.assertEqual(payload["reason"], "not_enough_new_docs")
        self.assertEqual(payload["new_doc_count"], 1)
        self.assertFalse(any(call.op == "insert" and call.table == "mind_sync_archives" for call in store.calls))

    def test_satisfied_conditions_trigger_pending_archive_and_background_job(self):
        latest_created = _iso(-10)
        store = _Store(
            archives=[_archive("ready", created_at=latest_created)],
            documents=[
                _doc("doc-new-2", created_at=_iso(0), title="第二篇"),
                _doc("doc-new-1", created_at=_iso(-1), title="第一篇"),
                _doc("doc-old", created_at=_iso(-20), title="旧文"),
            ],
        )
        with (
            patch.object(mind_sync_api, "get_supabase_client", return_value=store),
            patch.object(mind_sync_api, "_generate_audio_and_update_archive") as mock_gen,
        ):
            response = _client().post(
                "/api/v1/mind-sync/auto-trigger-if-needed",
                json={"period_days": 7, "min_new_docs": 2, "max_source_docs": 2},
            )

        self.assertEqual(response.status_code, 200)
        payload = response.json()
        self.assertEqual(payload["status"], "triggered")
        self.assertEqual(payload["reason"], "triggered")
        self.assertEqual(payload["new_doc_count"], 2)
        self.assertEqual(payload["archive"]["status"], "pending")
        self.assertEqual(payload["archive"]["source_doc_ids"], ["doc-new-2", "doc-new-1"])
        inserted_archives = [call for call in store.calls if call.op == "insert" and call.table == "mind_sync_archives"]
        self.assertEqual(len(inserted_archives), 1)
        self.assertEqual(len(store.jobs), 1)
        self.assertEqual(store.jobs[0]["job_type"], "mind_sync")
        self.assertEqual(store.jobs[0]["metadata"]["trigger_source"], "auto")
        mock_gen.assert_called_once()

    def test_dry_run_reports_ready_without_writing(self):
        latest_created = _iso(-10)
        store = _Store(
            archives=[_archive("ready", created_at=latest_created)],
            documents=[_doc("doc-1", created_at=_iso(-1)), _doc("doc-2", created_at=_iso(0))],
        )
        with (
            patch.object(mind_sync_api, "get_supabase_client", return_value=store),
            patch.object(mind_sync_api, "_generate_audio_and_update_archive") as mock_gen,
        ):
            response = _client().post(
                "/api/v1/mind-sync/auto-trigger-if-needed",
                json={"period_days": 7, "min_new_docs": 2, "dry_run": True},
            )

        self.assertEqual(response.status_code, 200)
        payload = response.json()
        self.assertEqual(payload["status"], "skipped")
        self.assertEqual(payload["reason"], "dry_run")
        self.assertEqual(payload["new_doc_count"], 2)
        self.assertFalse(any(call.op == "insert" and call.table == "mind_sync_archives" for call in store.calls))
        self.assertEqual(store.jobs, [])
        mock_gen.assert_not_called()


if __name__ == "__main__":
    unittest.main()
