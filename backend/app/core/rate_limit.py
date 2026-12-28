"""WA-Q1 付费接口限流 + 全局每日配额硬上限。

守护所有付费上游接口（QA 流式 / 改标题向量追平 / 单篇播客 / mind-sync
trigger·retry / 重新向量化 / 链接导入 / 文档解析上传 / 语音笔记上传），
防止单设备短时间刷爆，并设全局每日总量硬上限保命，避免答辩现场被刷爆账单。

设计取舍：
- 进程级定长窗口计数器（沿用 TOFIX「进程级（或 Redis）」允许的最轻方案）。
  部署目标是单进程 uvicorn；若改多 worker，可在同一 `RateLimiter` 接口下
  把存储换成 Redis，调用方无感。
- 双层（device_uuid + 客户端 IP）× 双窗（分钟 + 天），外加一个全局每日硬上限：
  无论谁调用，全局达上限即拒，保护账单。
- 锁内「先探测后提交」：被拒请求不消耗任何配额，单个滥用者无法靠刷自己的
  限额把全局每日配额烧光。
- 通过 `app.state.rate_limiter` 选择性挂载：生产在 main.py 注入；自建裸 app
  的单测不挂即天然 no-op，互不影响（不误伤现有端点）。
"""

from __future__ import annotations

import threading
import time
import sqlite3
from pathlib import Path
from contextlib import closing
from dataclasses import dataclass

from fastapi import Depends, HTTPException, Request

from app.core.deps import get_device_uuid

# 命中限流统一返回通用文案（不泄露阈值/维度细节给客户端）。
_RATE_LIMITED_MESSAGE = "请求过于频繁，请稍后再试"
_QUOTA_MESSAGE = "今日服务调用已达上限，请明天再试"

# 计数器条目数量上限：超过则顺手清掉已滚动过期的条目，约束长跑进程内存。
_MAX_KEYS = 20000


def _rate_limited(code: str, message: str, retry_after: int) -> HTTPException:
    return HTTPException(
        status_code=429,
        detail={"code": code, "message": message},
        headers={"Retry-After": str(max(1, retry_after))},
    )


@dataclass(frozen=True)
class _Rule:
    key: str
    limit: int
    window_sec: int
    code: str
    message: str


class RateLimiter:
    """进程内定长窗口限流器，线程安全。

    所有维度共用一把锁，单次 check 在锁内完成「探测 + 提交」，保证：
      - 被拒请求不消耗任何维度的配额；
      - 已放行（已提交）的请求不会被后续请求回收——即「已在途请求不受影响」。
    """

    def __init__(
        self,
        *,
        per_device_per_min: int,
        per_device_per_day: int,
        per_ip_per_min: int,
        global_per_day: int,
        clock=time.time,
    ) -> None:
        self._clock = clock
        self._lock = threading.Lock()
        # key -> (window_start, count, window_sec)
        self._counters: dict[str, tuple[int, int, int]] = {}
        self._per_device_per_min = per_device_per_min
        self._per_device_per_day = per_device_per_day
        self._per_ip_per_min = per_ip_per_min
        self._global_per_day = global_per_day

    def reset(self) -> None:
        """清空全部计数（测试 / 运维手动复位用）。"""
        with self._lock:
            self._counters.clear()

    @staticmethod
    def _bucket_start(now: float, window_sec: int) -> int:
        return (int(now) // window_sec) * window_sec

    def _rules(self, device_uuid: str, ip: str) -> list[_Rule]:
        return [
            _Rule(f"devmin:{device_uuid}", self._per_device_per_min, 60, "rate_limited", _RATE_LIMITED_MESSAGE),
            _Rule(f"devday:{device_uuid}", self._per_device_per_day, 86400, "rate_limited", _RATE_LIMITED_MESSAGE),
            _Rule(f"ipmin:{ip}", self._per_ip_per_min, 60, "rate_limited", _RATE_LIMITED_MESSAGE),
            _Rule("global:day", self._global_per_day, 86400, "quota_exceeded", _QUOTA_MESSAGE),
        ]

    def _live_count(self, key: str, window_sec: int, now: float) -> int:
        entry = self._counters.get(key)
        if entry is None:
            return 0
        window_start, count, _w = entry
        if self._bucket_start(now, window_sec) != window_start:
            return 0  # 窗口已滚动，旧计数失效
        return count

    def _commit(self, key: str, window_sec: int, now: float) -> None:
        cur = self._bucket_start(now, window_sec)
        entry = self._counters.get(key)
        count = entry[1] + 1 if (entry is not None and entry[0] == cur) else 1
        self._counters[key] = (cur, count, window_sec)

    def _prune(self, now: float) -> None:
        stale = [
            key
            for key, (window_start, _c, window_sec) in self._counters.items()
            if self._bucket_start(now, window_sec) != window_start
        ]
        for key in stale:
            del self._counters[key]

    def check(self, *, device_uuid: str, ip: str) -> None:
        """放行则静默返回；任一维度超限则抛 429 HTTPException。limit<=0 表示该维度禁用。"""
        with self._lock:
            now = self._clock()
            if len(self._counters) > _MAX_KEYS:
                self._prune(now)
            rules = self._rules(device_uuid, ip)
            # 探测：任一启用维度将超限则拒绝，且不提交任何计数。
            for rule in rules:
                if rule.limit <= 0:
                    continue
                if self._live_count(rule.key, rule.window_sec, now) + 1 > rule.limit:
                    retry_after = self._bucket_start(now, rule.window_sec) + rule.window_sec - int(now)
                    raise _rate_limited(rule.code, rule.message, retry_after)
            # 提交：全部通过，各维度各消耗一格。
            for rule in rules:
                if rule.limit <= 0:
                    continue
                self._commit(rule.key, rule.window_sec, now)


class SqliteRateLimiter(RateLimiter):
    """Durable counters shared by workers on one host via SQLite write locks."""

    def __init__(self, *, db_path: str, **kwargs) -> None:
        super().__init__(**kwargs)
        self._db_path = Path(db_path).resolve()
        self._db_path.parent.mkdir(parents=True, exist_ok=True)
        with closing(self._connect()) as db:
            db.execute(
                "CREATE TABLE IF NOT EXISTS rate_limit_counters ("
                "key TEXT NOT NULL, window_start INTEGER NOT NULL, "
                "window_sec INTEGER NOT NULL, count INTEGER NOT NULL, "
                "PRIMARY KEY (key, window_start))"
            )

    def _connect(self):
        db = sqlite3.connect(self._db_path, timeout=10, isolation_level=None)
        db.execute("PRAGMA busy_timeout=10000")
        db.execute("PRAGMA journal_mode=WAL")
        db.execute("PRAGMA synchronous=NORMAL")
        return db

    def reset(self) -> None:
        with closing(self._connect()) as db:
            db.execute("BEGIN IMMEDIATE")
            db.execute("DELETE FROM rate_limit_counters")
            db.commit()

    def check(self, *, device_uuid: str, ip: str) -> None:
        now = self._clock()
        rules = self._rules(device_uuid, ip)
        with closing(self._connect()) as db:
            try:
                db.execute("BEGIN IMMEDIATE")
                for rule in rules:
                    if rule.limit <= 0:
                        continue
                    start = self._bucket_start(now, rule.window_sec)
                    row = db.execute(
                        "SELECT count FROM rate_limit_counters WHERE key=? AND window_start=?",
                        (rule.key, start),
                    ).fetchone()
                    if (row[0] if row else 0) + 1 > rule.limit:
                        retry_after = start + rule.window_sec - int(now)
                        raise _rate_limited(rule.code, rule.message, retry_after)
                for rule in rules:
                    if rule.limit <= 0:
                        continue
                    start = self._bucket_start(now, rule.window_sec)
                    db.execute(
                        "INSERT INTO rate_limit_counters(key, window_start, window_sec, count) "
                        "VALUES (?, ?, ?, 1) ON CONFLICT(key, window_start) "
                        "DO UPDATE SET count=count+1",
                        (rule.key, start, rule.window_sec),
                    )
                db.execute("DELETE FROM rate_limit_counters WHERE window_start + window_sec < ?", (int(now) - 60,))
                db.commit()
            except Exception:
                db.rollback()
                raise


def build_rate_limiter_from_settings() -> RateLimiter | None:
    """按配置构建生产限流器；`rate_limit_enabled=False` 时返回 None（不挂载即不限流）。"""
    from app.core.config import BASE_DIR, settings

    if not settings.rate_limit_enabled:
        return None
    db_path = Path(settings.rate_limit_db_path)
    if not db_path.is_absolute():
        db_path = BASE_DIR / db_path
    return SqliteRateLimiter(
        db_path=str(db_path),
        per_device_per_min=settings.rate_limit_per_device_per_min,
        per_device_per_day=settings.rate_limit_per_device_per_day,
        per_ip_per_min=settings.rate_limit_per_ip_per_min,
        global_per_day=settings.rate_limit_global_per_day,
    )


def _client_ip(request: Request) -> str:
    from app.core.config import settings

    if settings.rate_limit_trust_forwarded_for:
        forwarded = request.headers.get("x-forwarded-for")
        if forwarded:
            first = forwarded.split(",")[0].strip()
            if first:
                return first
    client = request.client
    return client.host if client else "unknown"


def enforce_paid_rate_limit(
    request: Request,
    device_uuid: str = Depends(get_device_uuid),
) -> None:
    """付费端点限流依赖。

    依赖 `get_device_uuid`：缺失/非法 UUID 先被 400 拦截（不计入限流），
    因此不会误伤合法游客；仅对已通过校验的请求按 device_uuid + IP 限流。
    `app.state.rate_limiter` 未挂载时直接放行（测试/禁用场景）。
    """
    limiter = getattr(request.app.state, "rate_limiter", None)
    if limiter is None:
        return
    limiter.check(device_uuid=device_uuid, ip=_client_ip(request))
