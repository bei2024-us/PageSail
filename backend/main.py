"""FastAPI application entrypoint."""

import anyio
from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from starlette.datastructures import Headers, MutableHeaders
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from app.api.v1.study_guides import router as study_guides_router
from app.api.v1.translations import router as translations_router
from app.api.v1.documents import router as documents_router
from app.api.v1.handwritten_cards import router as handwritten_cards_router
from app.api.v1.insight_tree import router as insight_tree_router
from app.api.v1.knowledge_graph import router as knowledge_graph_router
from app.api.v1.llm import router as llm_router
from app.api.v1.memories import router as memories_router
from app.api.v1.mind_sync import router as mind_sync_router
from app.api.v1.podcasts import router as podcasts_router
from app.api.v1.rag import router as rag_router
from app.api.v1.reader_qa import router as reader_qa_router
from app.core.byok import build_byok_quota_store_from_settings
from app.core.config import settings
from app.core.db import check_db_connection
from app.core.errors import log_sanitized_exception, new_trace_id
from app.core.rate_limit import build_rate_limiter_from_settings

def validate_startup_security_invariants() -> None:
    if settings.app_env == "production" and not settings.device_secret_auth_required:
        raise RuntimeError(
            "DEVICE_SECRET_AUTH_REQUIRED must be true when APP_ENV=production"
        )


validate_startup_security_invariants()

app = FastAPI(title="ReadVerse API", version="0.1.0")

# WA-Q1：进程级限流器挂在 app.state 上；付费端点经 enforce_paid_rate_limit 依赖读取。
# 未挂载（如自建裸 app 的单测）则天然不限流，互不影响。
app.state.rate_limiter = build_rate_limiter_from_settings()
app.state.byok_quota_store = build_byok_quota_store_from_settings()


_ALLOWED_ORIGINS = (
    "http://localhost",
    "http://localhost:3000",
    "http://127.0.0.1:3000",
    "http://localhost:5173",
    "http://127.0.0.1:5173",
    "capacitor://localhost",
)
_SENSITIVE_PATHS = ("/api/v1/llm", "/api/v1/reader/qa", "/api/v1/translations/ephemeral")
_DEVICE_SCOPED_PATHS = (
    "/api/v1/documents",
    "/api/v1/translations",
    "/api/v1/study-guides",
    "/api/v1/handwritten-cards",
    "/api/v1/memories",
    "/api/v1/mind-sync",
    "/api/v1/podcasts",
    "/api/v1/rag",
    "/api/v1/insight-tree",
    "/api/v1/knowledge-graph",
)


def _secure_headers(scope: Scope, headers: MutableHeaders) -> None:
    headers["X-Content-Type-Options"] = "nosniff"
    headers["X-Frame-Options"] = "DENY"
    headers["Referrer-Policy"] = "no-referrer"
    headers["Permissions-Policy"] = "camera=(), geolocation=(), microphone=(self)"
    path = scope["path"]
    has_llm_key = "x-llm-api-key" in Headers(scope=scope)
    if path.startswith(_SENSITIVE_PATHS) or has_llm_key:
        cache = ", ".join(headers.getlist("cache-control"))
        if "no-store" not in {part.strip().lower() for part in cache.split(",")}:
            headers["Cache-Control"] = f"{cache}, no-store" if cache else "no-store"
    elif path.startswith(_DEVICE_SCOPED_PATHS):
        cache = ", ".join(headers.getlist("cache-control"))
        if "no-store" not in {part.strip().lower() for part in cache.split(",")}:
            headers["Cache-Control"] = "private, no-store"


class SecurityHeadersMiddleware:
    def __init__(self, app: ASGIApp):
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        async def send_response(message: Message) -> None:
            if message["type"] == "http.response.start":
                _secure_headers(scope, MutableHeaders(scope=message))
            await send(message)

        await self.app(scope, receive, send_response)


@app.exception_handler(Exception)
async def _handle_unhandled_exception(request: Request, exc: Exception) -> JSONResponse:
    """Defense-in-depth: any uncaught error returns a sanitized body, never a traceback."""
    trace_id = new_trace_id()
    log_sanitized_exception(
        exc,
        label=f"Unhandled error path={request.url.path}",
        extra_secrets=(
            settings.qwen_api_key,
            settings.supabase_service_key,
            request.headers.get("x-llm-api-key"),
        ),
        trace_id=trace_id,
    )
    response = JSONResponse(
        status_code=500,
        content={"code": "internal_error", "trace_id": trace_id, "message": "服务暂时出错，请稍后重试"},
    )
    origin = request.headers.get("origin")
    if origin in _ALLOWED_ORIGINS:
        response.headers["Access-Control-Allow-Origin"] = origin
        response.headers["Access-Control-Allow-Credentials"] = "true"
        response.headers["Vary"] = "Origin"
    # ServerErrorMiddleware handles unhandled exceptions outside user middleware.
    _secure_headers(request.scope, response.headers)
    return response


app.add_middleware(
    CORSMiddleware,
    allow_origins=_ALLOWED_ORIGINS,
    allow_credentials=True,
    allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS", "HEAD"],
    allow_headers=[
        "Accept", "Authorization", "Content-Type", "Range", "X-Device-UUID", "X-Device-Secret",
        "X-Idempotency-Key", "X-LLM-Protocol", "X-LLM-Api-Key", "X-LLM-Model", "X-LLM-Base-Url",
    ],
    expose_headers=["Accept-Ranges", "Content-Range", "Content-Length", "Retry-After"],
)
app.add_middleware(SecurityHeadersMiddleware)
app.include_router(documents_router)
app.include_router(study_guides_router)
app.include_router(translations_router)
app.include_router(handwritten_cards_router)
app.include_router(memories_router)
app.include_router(mind_sync_router)
app.include_router(podcasts_router)
app.include_router(rag_router)
app.include_router(reader_qa_router)
app.include_router(llm_router)
app.include_router(insight_tree_router)
app.include_router(knowledge_graph_router)


@app.get("/api/health", tags=["System"])
@app.get("/health", tags=["System"])
async def health_check(deep: bool = False) -> dict[str, bool | str]:
    """Return API and database connectivity status."""
    if not deep:
        return {
            "status": "ok",
            "db_connected": bool(settings.supabase_url and settings.supabase_service_key),
            "db_checked": False,
            "podcast_protocol": "measured-v1",
        }
    db_ok = await anyio.to_thread.run_sync(check_db_connection)
    return {
        "status": "ok" if db_ok else "degraded",
        "db_connected": db_ok,
        "db_checked": True,
        "podcast_protocol": "measured-v1",
    }


@app.get("/ready", tags=["System"], response_model=None)
@app.get("/api/ready", tags=["System"], response_model=None)
async def readiness_check() -> dict[str, bool | str] | JSONResponse:
    db_ok = await anyio.to_thread.run_sync(check_db_connection)
    content = {
        "status": "ok" if db_ok else "degraded",
        "db_connected": db_ok,
        "db_checked": True,
        "podcast_protocol": "measured-v1",
    }
    if db_ok:
        return content
    return JSONResponse(status_code=503, content=content)
