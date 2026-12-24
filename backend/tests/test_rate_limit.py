"""WA-Q1 回归测试：付费接口限流 + 每日配额硬上限。

红线复现的问题：付费 LLM / embedding / TTS 接口此前无任何进程级限流，
单设备可短时间刷爆、全局无每日总量保命，答辩现场易被刷爆账单。

本测试覆盖验收三条：
  1) 同一 device_uuid 短时间超阈值返回 429；
  2) 全局每日总量达硬上限后新请求被拒（已在途/已放行请求不受影响）；
  3) 合法单用户正常阅读 / 提问不被误限。
另加：被拒请求不消耗配额、设备间隔离、真实付费端点在触达付费下游前短路、
未挂限流器时完全 no-op（保证现有端点不被误伤）。
"""

import unittest
import tempfile
from pathlib import Path
from concurrent.futures import ThreadPoolExecutor
from unittest.mock import patch

from fastapi import Depends, FastAPI, HTTPException
from fastapi.testclient import TestClient

from app.api.v1 import reader_qa as reader_qa_api
from app.api.v1 import documents as documents_api
from app.api.v1 import rag as rag_api
from app.core.config import settings
from app.core.deps import get_device_uuid
from app.core.rate_limit import RateLimiter, SqliteRateLimiter, enforce_paid_rate_limit


_UUID_A = "11111111-1111-1111-1111-111111111111"
_UUID_B = "22222222-2222-2222-2222-222222222222"
_UUID_C = "33333333-3333-3333-3333-333333333333"
_UUID_D = "44444444-4444-4444-4444-444444444444"
_UUID_E = "55555555-5555-5555-5555-555555555555"
_UUID_F = "66666666-6666-6666-6666-666666666666"


def _prod_like() -> RateLimiter:
    return RateLimiter(
        per_device_per_min=20,
        per_device_per_day=300,
        per_ip_per_min=60,
        global_per_day=5000,
    )


class DurableRateLimiterTest(unittest.TestCase):
    def test_global_quota_survives_recreation_and_concurrent_workers(self):
        with tempfile.TemporaryDirectory() as tmp:
            db_path = str(Path(tmp) / "quota.sqlite3")
            kwargs = dict(
                db_path=db_path, per_device_per_min=100, per_device_per_day=100,
                per_ip_per_min=100, global_per_day=5, clock=lambda: 1000.0,
            )
            workers = [SqliteRateLimiter(**kwargs) for _ in range(3)]

            def call(index):
                try:
                    workers[index % 3].check(device_uuid=f"device-{index}", ip=f"ip-{index}")
                    return True
                except HTTPException as exc:
                    self.assertEqual(exc.status_code, 429)
                    return False

            with ThreadPoolExecutor(max_workers=12) as pool:
                results = list(pool.map(call, range(30)))
            self.assertEqual(sum(results), 5)
            restarted = SqliteRateLimiter(**kwargs)
            with self.assertRaises(HTTPException):
                restarted.check(device_uuid="new-device", ip="new-ip")


class RateLimiterUnitTest(unittest.TestCase):
    def test_per_device_per_minute_threshold_returns_429(self):
        clock = [1000.0]
        limiter = RateLimiter(
            per_device_per_min=3, per_device_per_day=1000,
            per_ip_per_min=1000, global_per_day=1000, clock=lambda: clock[0],
        )
        for _ in range(3):
            limiter.check(device_uuid=_UUID_A, ip="1.1.1.1")
        with self.assertRaises(HTTPException) as ctx:
            limiter.check(device_uuid=_UUID_A, ip="1.1.1.1")
        self.assertEqual(ctx.exception.status_code, 429)
        self.assertEqual(ctx.exception.detail["code"], "rate_limited")
        self.assertIn("Retry-After", ctx.exception.headers)

    def test_minute_window_resets_after_60s(self):
        clock = [1000.0]
        limiter = RateLimiter(
            per_device_per_min=1, per_device_per_day=1000,
            per_ip_per_min=1000, global_per_day=1000, clock=lambda: clock[0],
        )
        limiter.check(device_uuid=_UUID_A, ip="1.1.1.1")
        with self.assertRaises(HTTPException):
            limiter.check(device_uuid=_UUID_A, ip="1.1.1.1")
        clock[0] += 61
        limiter.check(device_uuid=_UUID_A, ip="1.1.1.1")  # 新分钟窗口，应放行

    def test_per_device_per_day_cap(self):
        clock = [1000.0]
        limiter = RateLimiter(
            per_device_per_min=1000, per_device_per_day=2,
            per_ip_per_min=1000, global_per_day=1000, clock=lambda: clock[0],
        )
        limiter.check(device_uuid=_UUID_A, ip="1.1.1.1")
        clock[0] += 120  # 跨分钟窗口，但仍在同一天
        limiter.check(device_uuid=_UUID_A, ip="1.1.1.1")
        clock[0] += 120
        with self.assertRaises(HTTPException) as ctx:
            limiter.check(device_uuid=_UUID_A, ip="1.1.1.1")
        self.assertEqual(ctx.exception.status_code, 429)

    def test_global_daily_hard_cap(self):
        limiter = RateLimiter(
            per_device_per_min=1000, per_device_per_day=1000,
            per_ip_per_min=1000, global_per_day=2,
        )
        limiter.check(device_uuid=_UUID_A, ip="1.1.1.1")
        limiter.check(device_uuid=_UUID_B, ip="2.2.2.2")  # 不同设备也计入全局
        with self.assertRaises(HTTPException) as ctx:
            limiter.check(device_uuid=_UUID_B, ip="2.2.2.2")
        self.assertEqual(ctx.exception.status_code, 429)
        self.assertEqual(ctx.exception.detail["code"], "quota_exceeded")

    def test_rejected_request_does_not_consume_global_quota(self):
        # device A 限 1/min、全局 5/day。A 第二次被设备级拒绝，不应消耗全局配额。
        # 随后用 4 个不同设备各放行一次（全局 1->5）；若被拒的 A 曾消耗全局，
        # 这 4 次里就会提前触发全局上限。最终第 6 次（再换设备）才该命中全局硬上限。
        limiter = RateLimiter(
            per_device_per_min=1, per_device_per_day=1000,
            per_ip_per_min=1000, global_per_day=5,
        )
        limiter.check(device_uuid=_UUID_A, ip="1.1.1.1")  # 全局=1
        with self.assertRaises(HTTPException):
            limiter.check(device_uuid=_UUID_A, ip="1.1.1.1")  # 设备级拒绝，不计全局
        for dev in (_UUID_B, _UUID_C, _UUID_D, _UUID_E):
            limiter.check(device_uuid=dev, ip="9.9.9.9")  # 全局 1->5，全部应放行
        with self.assertRaises(HTTPException) as ctx:
            limiter.check(device_uuid=_UUID_F, ip="9.9.9.9")  # 全局已满
        self.assertEqual(ctx.exception.detail["code"], "quota_exceeded")

    def test_devices_are_isolated(self):
        limiter = RateLimiter(
            per_device_per_min=1, per_device_per_day=1000,
            per_ip_per_min=1000, global_per_day=1000,
        )
        limiter.check(device_uuid=_UUID_A, ip="1.1.1.1")
        with self.assertRaises(HTTPException):
            limiter.check(device_uuid=_UUID_A, ip="1.1.1.1")
        limiter.check(device_uuid=_UUID_B, ip="1.1.1.1")  # B 不受 A 的设备配额影响（IP 窗口够宽）

    def test_legit_user_not_throttled_under_defaults(self):
        limiter = _prod_like()
        for _ in range(15):  # 单用户连提 15 次，远低于 20/min，不应被误限
            limiter.check(device_uuid=_UUID_A, ip="1.1.1.1")

    def test_disabled_rule_is_skipped(self):
        # limit<=0 表示该维度禁用，不应拦截。
        limiter = RateLimiter(
            per_device_per_min=0, per_device_per_day=0,
            per_ip_per_min=0, global_per_day=0,
        )
        for _ in range(50):
            limiter.check(device_uuid=_UUID_A, ip="1.1.1.1")


class RateLimitDependencyTest(unittest.TestCase):
    """通过 HTTP 验证依赖项行为，并证明未挂限流器时完全 no-op。"""

    def setUp(self):
        self.auth_patch = patch.object(settings, "device_secret_auth_required", False)
        self.auth_patch.start()

    def tearDown(self):
        self.auth_patch.stop()

    def _client(self, limiter):
        app = FastAPI()

        @app.post("/paid")
        def _paid(_: None = Depends(enforce_paid_rate_limit)):
            return {"ok": True}

        if limiter is not None:
            app.state.rate_limiter = limiter
        return TestClient(app, raise_server_exceptions=False)

    def _headers(self, device):
        return {"X-Device-UUID": device}

    def test_over_threshold_returns_429_generic_body(self):
        client = self._client(RateLimiter(
            per_device_per_min=2, per_device_per_day=1000,
            per_ip_per_min=1000, global_per_day=1000,
        ))
        self.assertEqual(client.post("/paid", headers=self._headers(_UUID_A)).status_code, 200)
        self.assertEqual(client.post("/paid", headers=self._headers(_UUID_A)).status_code, 200)
        resp = client.post("/paid", headers=self._headers(_UUID_A))
        self.assertEqual(resp.status_code, 429)
        body = resp.json()["detail"]
        self.assertEqual(body["code"], "rate_limited")
        self.assertIn("请求过于频繁", body["message"])

    def test_other_device_not_throttled(self):
        client = self._client(RateLimiter(
            per_device_per_min=1, per_device_per_day=1000,
            per_ip_per_min=1000, global_per_day=1000,
        ))
        self.assertEqual(client.post("/paid", headers=self._headers(_UUID_A)).status_code, 200)
        self.assertEqual(client.post("/paid", headers=self._headers(_UUID_A)).status_code, 429)
        self.assertEqual(client.post("/paid", headers=self._headers(_UUID_B)).status_code, 200)

    def test_missing_device_header_is_400_not_429(self):
        # 缺头是校验问题（400），不应被计入限流，也不应误判为 429。
        client = self._client(_prod_like())
        self.assertEqual(client.post("/paid").status_code, 400)

    def test_no_limiter_means_no_throttling(self):
        # 未在 app.state 挂限流器（现有端点单测即此情形）：永不限流。
        client = self._client(None)
        for _ in range(50):
            self.assertEqual(client.post("/paid", headers=self._headers(_UUID_A)).status_code, 200)

    def test_x_forwarded_for_is_ignored_by_default(self):
        client = self._client(RateLimiter(
            per_device_per_min=1000,
            per_device_per_day=1000,
            per_ip_per_min=1,
            global_per_day=1000,
        ))
        with patch.object(settings, "rate_limit_trust_forwarded_for", False):
            first = client.post("/paid", headers={**self._headers(_UUID_A), "X-Forwarded-For": "1.1.1.1"})
            second = client.post("/paid", headers={**self._headers(_UUID_A), "X-Forwarded-For": "2.2.2.2"})

        self.assertEqual(first.status_code, 200)
        self.assertEqual(second.status_code, 429)

    def test_x_forwarded_for_is_used_only_when_trusted(self):
        client = self._client(RateLimiter(
            per_device_per_min=1000,
            per_device_per_day=1000,
            per_ip_per_min=1,
            global_per_day=1000,
        ))
        with patch.object(settings, "rate_limit_trust_forwarded_for", True):
            first = client.post("/paid", headers={**self._headers(_UUID_A), "X-Forwarded-For": "1.1.1.1"})
            second = client.post("/paid", headers={**self._headers(_UUID_A), "X-Forwarded-For": "2.2.2.2"})

        self.assertEqual(first.status_code, 200)
        self.assertEqual(second.status_code, 200)


class PaidEndpointShortCircuitTest(unittest.TestCase):
    """真实付费端点：超限请求必须在触达付费下游（Supabase/LLM）之前就被 429 短路。"""

    def setUp(self):
        self.auth_patch = patch.object(settings, "device_secret_auth_required", False)
        self.auth_patch.start()
        self.ai_key_patch = patch.object(settings, "qwen_api_key", "test-only")
        self.ai_key_patch.start()
        app = FastAPI()
        app.include_router(reader_qa_api.router)
        app.dependency_overrides[get_device_uuid] = lambda: _UUID_A
        app.state.rate_limiter = RateLimiter(
            per_device_per_min=2, per_device_per_day=1000,
            per_ip_per_min=1000, global_per_day=1000,
        )
        self.client = TestClient(app, raise_server_exceptions=False)

    def tearDown(self):
        self.ai_key_patch.stop()
        self.auth_patch.stop()

    def _payload(self):
        return {
            "question": "这段讲了什么？",
            "current_doc_id": _UUID_A,
            "current_paragraph_id": "p1",
            "current_paragraph_text": "当前段落正文。",
            "rag_hits": [],
        }

    def test_over_limit_short_circuits_before_downstream(self):
        with (
            patch.object(reader_qa_api.settings, "byok_platform_free_daily_quota", -1),
            patch.object(
                reader_qa_api, "get_supabase_client", side_effect=RuntimeError("downstream boom"),
            ) as mocked,
        ):
            r1 = self.client.post("/api/v1/reader/qa/stream", json=self._payload())
            r2 = self.client.post("/api/v1/reader/qa/stream", json=self._payload())
            r3 = self.client.post("/api/v1/reader/qa/stream", json=self._payload())

        # 前两次放行 -> 命中下游（被 mock 成异常）-> 脱敏 500
        self.assertEqual(r1.status_code, 500)
        self.assertEqual(r2.status_code, 500)
        # 第三次超限 -> 429，且未触达下游
        self.assertEqual(r3.status_code, 429)
        self.assertEqual(r3.json()["detail"]["code"], "rate_limited")
        self.assertNotIn("boom", r3.text)
        self.assertEqual(mocked.call_count, 2)


class NewlyGuardedPaidEndpointTest(unittest.TestCase):
    def _client(self, router, limit: int = 1):
        app = FastAPI()
        app.include_router(router)
        app.dependency_overrides[get_device_uuid] = lambda: _UUID_A
        app.state.rate_limiter = RateLimiter(
            per_device_per_min=limit,
            per_device_per_day=1000,
            per_ip_per_min=1000,
            global_per_day=1000,
        )
        return TestClient(app, raise_server_exceptions=False)

    def test_create_document_is_rate_limited_before_db_write(self):
        client = self._client(documents_api.router)
        payload = {"title": "限流测试", "raw_content": "正文"}
        with patch.object(documents_api, "get_supabase_client", side_effect=RuntimeError("downstream boom")) as mocked:
            r1 = client.post("/api/v1/documents/", json=payload)
            r2 = client.post("/api/v1/documents/", json=payload)

        self.assertEqual(r1.status_code, 500)
        self.assertEqual(r2.status_code, 429)
        self.assertEqual(mocked.call_count, 1)

    def test_inline_rag_is_rate_limited_before_embedding(self):
        client = self._client(rag_api.router)
        payload = {"current_text": "当前段落正文", "top_k": 3}
        with patch.object(rag_api, "embed_texts", side_effect=RuntimeError("embedding boom")) as mocked:
            r1 = client.post("/api/v1/rag/inline", json=payload)
            r2 = client.post("/api/v1/rag/inline", json=payload)

        self.assertEqual(r1.status_code, 500)
        self.assertEqual(r2.status_code, 429)
        self.assertEqual(mocked.call_count, 1)


if __name__ == "__main__":
    unittest.main()
