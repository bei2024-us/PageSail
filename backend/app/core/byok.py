"""Request-scoped generative credentials and per-device platform access."""

from contextlib import closing
from dataclasses import dataclass, field
from pathlib import Path
import sqlite3
import threading
import time
from typing import Literal, cast

from fastapi import HTTPException, Request
import httpx

from app.core.config import BASE_DIR, settings
from app.core.security import validate_public_http_url

LlmProtocol = Literal["openai_chat", "openai_responses", "anthropic_messages"]
SUPPORTED_LLM_PROTOCOLS = ("openai_chat", "openai_responses", "anthropic_messages")
DEFAULT_BASE_URLS = {
    "openai_chat": "https://api.openai.com/v1",
    "openai_responses": "https://api.openai.com/v1",
    "anthropic_messages": "https://api.anthropic.com",
}
_DAY = 86400


@dataclass(frozen=True, repr=False)
class ByokLlmConfig:
    protocol: LlmProtocol
    base_url: str
    api_key: str = field(repr=False)
    model: str

    def __repr__(self) -> str:
        return "ByokLlmConfig([REDACTED])"


def sanitize_secret_text(text: str, secret: str | None) -> str:
    return text.replace(secret, "[REDACTED]") if secret else text


def _invalid(code: str, message: str) -> HTTPException:
    return HTTPException(400, detail={"code": code, "message": message})


def _has_control(value: str) -> bool:
    return any(ord(c) < 32 or ord(c) == 127 for c in value)


def parse_byok_headers(request: Request) -> ByokLlmConfig | None:
    headers = request.headers
    raw_key = headers.get("X-LLM-Api-Key", "")
    key = raw_key.strip()
    if not key:
        return None
    if not 8 <= len(key) <= 512 or _has_control(raw_key):
        raise _invalid("invalid_byok_api_key", "无效的 BYOK API Key")
    protocol = headers.get("X-LLM-Protocol", "").strip() or "openai_chat"
    if protocol not in SUPPORTED_LLM_PROTOCOLS:
        raise _invalid("invalid_byok_protocol", "不支持的 BYOK 协议")
    raw_model = headers.get("X-LLM-Model", "")
    model = raw_model.strip()
    if not 1 <= len(model) <= 128 or _has_control(raw_model):
        raise _invalid("invalid_byok_model", "请提供有效的 BYOK 模型名称")
    base = (headers.get("X-LLM-Base-Url", "").strip() or DEFAULT_BASE_URLS[protocol]).rstrip("/")
    try:
        # Validate the same canonical authority HTTPX will use. Never put keys in logged URLs.
        if key in base or _has_control(base) or any(c in base for c in "?#\\"):
            raise ValueError
        url = httpx.URL(base)
        if url.userinfo or key in str(url):
            raise ValueError
        base = str(url).rstrip("/")
        validate_public_http_url(base, allow_http=False)
    except (ValueError, HTTPException, httpx.InvalidURL, OSError):
        raise _invalid("invalid_byok_base_url", "请提供有效的公网 HTTPS 模型地址") from None
    return ByokLlmConfig(cast(LlmProtocol, protocol), base, key, model)


def require_byok_headers(request: Request) -> ByokLlmConfig:
    config = parse_byok_headers(request)
    if config is None:
        raise _invalid("byok_headers_required", "请提供 BYOK API Key")
    return config


def _check_remaining(remaining: int, daily_limit: int, now: int) -> None:
    if remaining <= 0:
        raise HTTPException(429, detail={
            "code": "free_quota_exceeded",
            "message": "今日免费体验额度已用完，请在设置中配置自带模型（BYOK）",
            "daily_limit": daily_limit,
            "remaining": 0,
        }, headers={"Retry-After": str(_DAY - now % _DAY)})


class FreeQuotaStore:
    """Fixed UTC days, matching the platform rate limiter."""

    def __init__(self, clock=time.time):
        self._clock = clock
        self._lock = threading.Lock()
        self._day = None
        self._counts: dict[str, int] = {}

    def peek_remaining(self, device_uuid: str, daily_limit: int) -> int:
        return self._remaining(device_uuid, daily_limit, consume=False)

    def consume(self, device_uuid: str, daily_limit: int) -> int:
        return self._remaining(device_uuid, daily_limit, consume=True)

    def _remaining(self, key: str, limit: int, *, consume: bool) -> int:
        with self._lock:
            now = int(self._clock())
            if self._day != now // _DAY:
                self._day = now // _DAY
                self._counts.clear()
            count = self._counts.get(key, 0)
            if consume:
                _check_remaining(limit - count, limit, now)
                count += 1
                self._counts[key] = count
            return max(0, limit - count)


class SqliteFreeQuotaStore(FreeQuotaStore):
    def __init__(self, db_path: str | Path, clock=time.time):
        super().__init__(clock)
        self._path = Path(db_path).resolve()
        self._path.parent.mkdir(parents=True, exist_ok=True)
        with closing(self._connect()) as db:
            db.execute(
                "CREATE TABLE IF NOT EXISTS byok_free_quota_counters ("
                "key TEXT NOT NULL, window_start INTEGER NOT NULL, window_sec INTEGER NOT NULL, "
                "count INTEGER NOT NULL, PRIMARY KEY (key, window_start))"
            )

    def _connect(self):
        return sqlite3.connect(self._path, timeout=10, isolation_level=None)

    def _remaining(self, key: str, limit: int, *, consume: bool) -> int:
        with closing(self._connect()) as db, db:
            if consume:
                db.execute("BEGIN IMMEDIATE")
            now = int(self._clock())
            start = now - now % _DAY
            row = db.execute(
                "SELECT count FROM byok_free_quota_counters WHERE key=? AND window_start=?",
                (key, start),
            ).fetchone()
            count = row[0] if row else 0
            if consume:
                _check_remaining(limit - count, limit, now)
                db.execute(
                    "INSERT INTO byok_free_quota_counters(key, window_start, window_sec, count) "
                    "VALUES (?, ?, ?, 1) ON CONFLICT(key, window_start) DO UPDATE SET count=count+1",
                    (key, start, _DAY),
                )
                db.execute("DELETE FROM byok_free_quota_counters WHERE window_start < ?", (start,))
                count += 1
            return max(0, limit - count)


def build_byok_quota_store_from_settings() -> FreeQuotaStore:
    return SqliteFreeQuotaStore(BASE_DIR / settings.rate_limit_db_path)


_default_store = FreeQuotaStore()


def get_quota_store(request: Request) -> FreeQuotaStore:
    store = getattr(request.app.state, "byok_quota_store", None)
    return _default_store if store is None else store


@dataclass(frozen=True)
class ResolvedLlmAccess:
    byok: ByokLlmConfig | None
    used_platform_fallback: bool
    free_quota_remaining: int | None


def resolve_generative_llm_access(request: Request, device_uuid: str) -> ResolvedLlmAccess:
    config = parse_byok_headers(request)
    if config is not None:
        return ResolvedLlmAccess(config, False, None)
    quota = settings.byok_platform_free_daily_quota
    if quota == 0:
        raise HTTPException(403, detail={
            "code": "byok_required", "message": "请先在设置中配置自带模型（BYOK）API Key",
        })
    if not settings.qwen_api_key:
        raise HTTPException(503, detail="Reader QA 服务暂不可用，请稍后重试")
    remaining = get_quota_store(request).consume(device_uuid, quota) if quota > 0 else None
    return ResolvedLlmAccess(None, True, remaining)


def get_llm_fallback_status(request: Request, device_uuid: str) -> dict:
    quota = settings.byok_platform_free_daily_quota
    if quota > 0:
        mode, remaining = "quota", get_quota_store(request).peek_remaining(device_uuid, quota)
    elif quota == 0:
        mode, remaining = "disabled", 0
    else:
        mode, remaining = "unlimited", None
    return {
        "platform_fallback_mode": mode,
        "free_daily_quota": quota if quota >= 0 else None,
        "free_quota_remaining": remaining,
        "supported_protocols": list(SUPPORTED_LLM_PROTOCOLS),
    }
