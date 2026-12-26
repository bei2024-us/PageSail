"""Unified internal-error handling: log full detail under a trace_id, never leak it.

Raw exceptions (Supabase/PostgREST DB errors, OSS errors, httpx/upstream response
bodies, Python tracebacks) must never reach the client. These helpers log the
full exception with a short ``trace_id`` and return a sanitized payload that
carries only ``{code, trace_id, message}`` so support can still correlate a
report to the server log.
"""

from __future__ import annotations

import logging
import uuid as _uuid
from collections.abc import Iterable

from fastapi import HTTPException

from app.services.prompt_safety import redact_sensitive_output

logger = logging.getLogger("readverse.error")

_GENERIC_MESSAGE = "服务暂时出错，请稍后重试"


def new_trace_id() -> str:
    return _uuid.uuid4().hex[:12]


def _sanitized_exception_summary(exc: Exception, extra_secrets: Iterable[str | None] = ()) -> str:
    summary = redact_sensitive_output(str(exc), extra_secrets=extra_secrets).replace("\n", " ").strip()
    return summary[:240] or "(empty)"


def log_sanitized_exception(
    exc: Exception,
    *,
    label: str,
    extra_secrets: Iterable[str | None] = (),
    trace_id: str | None = None,
) -> str:
    """Log only bounded, redacted exception metadata and return its trace id."""
    trace_id = trace_id or new_trace_id()
    status_code = getattr(exc, "status_code", None)
    summary = _sanitized_exception_summary(exc, extra_secrets)
    status_part = f" status={status_code}" if status_code is not None else ""
    logger.error(
        "%s [trace=%s] type=%s%s summary=%s",
        label,
        trace_id,
        type(exc).__name__,
        status_part,
        summary,
    )
    return trace_id


def internal_error(exc: Exception, *, label: str, status_code: int = 500) -> HTTPException:
    """Log ``exc`` (full traceback) under a trace_id; return a sanitized HTTPException.

    Usage: ``raise internal_error(exc, label="Create document failed") from exc``.
    The response body never contains the raw exception.
    """
    trace_id = new_trace_id()
    logger.exception("%s [trace=%s]", label, trace_id)
    return HTTPException(
        status_code=status_code,
        detail={"code": "internal_error", "trace_id": trace_id, "message": _GENERIC_MESSAGE},
    )


def sse_error_payload(
    exc: Exception,
    *,
    label: str,
    extra_secrets: Iterable[str | None] = (),
) -> dict:
    """Sanitized SSE ``error`` event payload with redacted diagnostic logging."""
    trace_id = log_sanitized_exception(exc, label=label, extra_secrets=extra_secrets)
    return {"code": "internal_error", "trace_id": trace_id, "message": "回答生成失败，请稍后重试"}
