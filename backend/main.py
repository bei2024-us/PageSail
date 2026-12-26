"""FastAPI application entrypoint."""

import logging

import anyio
from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from app.api.v1.study_guides import router as study_guides_router
from app.api.v1.translations import router as translations_router
from app.api.v1.documents import router as documents_router
from app.api.v1.handwritten_cards import router as handwritten_cards_router
from app.api.v1.insight_tree import router as insight_tree_router
from app.api.v1.llm import router as llm_router
from app.api.v1.memories import router as memories_router
from app.api.v1.mind_sync import router as mind_sync_router
from app.api.v1.rag import router as rag_router
from app.api.v1.reader_qa import router as reader_qa_router
from app.core.byok import build_byok_quota_store_from_settings
from app.core.config import settings
from app.core.db import check_db_connection
from app.core.errors import new_trace_id
from app.core.rate_limit import build_rate_limiter_from_settings

app = FastAPI(title="ReadVerse API", version="0.1.0")
logger = logging.getLogger("readverse.error")

# WA-Q1：进程级限流器挂在 app.state 上；付费端点经 enforce_paid_rate_limit 依赖读取。
# 未挂载（如自建裸 app 的单测）则天然不限流，互不影响。
app.state.rate_limiter = build_rate_limiter_from_settings()
app.state.byok_quota_store = build_byok_quota_store_from_settings()


@app.exception_handler(Exception)
async def _handle_unhandled_exception(request: Request, exc: Exception) -> JSONResponse:
    """Defense-in-depth: any uncaught error returns a sanitized body, never a traceback."""
    trace_id = new_trace_id()
    logger.exception("Unhandled error [trace=%s] path=%s", trace_id, request.url.path)
    return JSONResponse(
        status_code=500,
        content={"code": "internal_error", "trace_id": trace_id, "message": "服务暂时出错，请稍后重试"},
    )


app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        "http://localhost",
        "http://localhost:3000",
        "http://127.0.0.1:3000",
        "http://localhost:5173",
        "http://127.0.0.1:5173",
        "capacitor://localhost",
    ],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)
app.include_router(documents_router)
app.include_router(study_guides_router)
app.include_router(translations_router)
app.include_router(handwritten_cards_router)
app.include_router(memories_router)
app.include_router(mind_sync_router)
app.include_router(rag_router)
app.include_router(reader_qa_router)
app.include_router(llm_router)
app.include_router(insight_tree_router)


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
