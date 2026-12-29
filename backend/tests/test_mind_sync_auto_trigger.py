import unittest
from unittest.mock import patch

from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api.v1 import mind_sync as mind_sync_api
from app.core.deps import get_device_uuid


_DEVICE = "11111111-1111-1111-1111-111111111111"


def _client():
    app = FastAPI()
    app.include_router(mind_sync_api.router)
    app.dependency_overrides[get_device_uuid] = lambda: _DEVICE
    return TestClient(app)


class MindSyncAutoTriggerTest(unittest.TestCase):
    def test_auto_trigger_retired_even_for_disabled_or_dry_run(self):
        with patch.object(mind_sync_api, "get_supabase_client") as db:
            for params in ({}, {"enabled": False}, {"dry_run": True}):
                with self.subTest(params=params):
                    response = _client().post("/api/v1/mind-sync/auto-trigger-if-needed", json=params)
                    self.assertEqual(response.status_code, 410)
                    self.assertEqual(response.json()["detail"]["code"], "legacy_podcast_retired")
                    self.assertIn("/api/v1/podcasts/episodes/generate", response.json()["detail"]["message"])
        db.assert_not_called()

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
