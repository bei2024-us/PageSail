from types import SimpleNamespace
import unittest
from unittest.mock import MagicMock, patch

from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api.v1 import mind_sync as mind_sync_api
from app.core.deps import get_device_uuid


DEVICE = "11111111-1111-1111-1111-111111111111"


class MindSyncLatestEmptyTest(unittest.TestCase):
    def test_latest_returns_200_null_when_device_has_no_archives(self):
        app = FastAPI()
        app.include_router(mind_sync_api.router)
        app.dependency_overrides[get_device_uuid] = lambda: DEVICE
        client = TestClient(app)

        db = MagicMock()
        query = db.table.return_value.select.return_value
        query.eq.return_value = query
        query.order.return_value = query
        query.limit.return_value.execute.return_value = SimpleNamespace(data=[])

        with (
            patch.object(mind_sync_api, "get_supabase_client", return_value=db),
            patch.object(mind_sync_api, "_reap_stale_pending"),
        ):
            response = client.get("/api/v1/mind-sync/latest")

        self.assertEqual(response.status_code, 200)
        self.assertIsNone(response.json())
