"""Reader QA API for in-reader concise question answering."""

import asyncio
from collections.abc import AsyncIterator
import json
import queue
import threading

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import StreamingResponse

from app.core.byok import resolve_generative_llm_access
from app.core.config import settings as settings
from app.core.db import get_supabase_client
from app.core.deps import ensure_uuid, get_device_uuid
from app.core.errors import internal_error, log_sanitized_exception, sse_error_payload
from app.core.rate_limit import enforce_paid_rate_limit
from app.core.scoped_db import scoped_client
from app.schemas.reader_qa import ReaderQaRequest
from app.services.byok_llm_client import ByokUpstreamError
from app.services.reader_qa_service import (
    astream_reader_question_answer,
    build_reader_qa_context,
    sanitize_reader_qa_answer,
    stream_reader_question_answer,
)
from app.services.prompt_safety import redact_llm_output

router = APIRouter(prefix="/api/v1/reader", tags=["Reader QA"])
_PING_INTERVAL = 8.0
_DEFAULT_STREAM_READER_QA = stream_reader_question_answer
_MAX_ANSWER_BYTES = 256 * 1024
_MAX_STREAM_DURATION_SEC = 120.0


def _assert_current_doc_exists(client, payload: ReaderQaRequest, device_uuid: str) -> None:
    current_doc_result = (
        client.table("documents")
        .select("id, parse_status")
        .eq("id", payload.current_doc_id)
        .eq("device_uuid", device_uuid)
        .limit(1)
        .execute()
    )
    rows = current_doc_result.data or []
    if not rows or rows[0].get("parse_status") == "deleting":
        raise HTTPException(status_code=404, detail="Current document not found")


def _sse_event(event: str, payload: dict) -> str:
    return f"event: {event}\ndata: {json.dumps(payload, ensure_ascii=False)}\n\n"


def _redact_source_payload(value, *, secret: str | None):
    if isinstance(value, str):
        return redact_llm_output(value, secret=secret)
    if isinstance(value, list):
        return [_redact_source_payload(item, secret=secret) for item in value]
    if isinstance(value, dict):
        return {key: _redact_source_payload(item, secret=secret) for key, item in value.items()}
    return value


@router.post("/qa/stream", dependencies=[Depends(enforce_paid_rate_limit)])
def reader_qa_stream(
    request: Request,
    payload: ReaderQaRequest,
    device_uuid: str = Depends(get_device_uuid),
) -> StreamingResponse:
    """Stream reader QA answer as SSE events: meta, delta, done, or error."""
    ensure_uuid(payload.current_doc_id, field="current_doc_id")
    for hit in payload.rag_hits:
        ensure_uuid(hit.doc_id, field="rag_hits[].doc_id")
    for doc_id in payload.scope_doc_ids or []:
        if doc_id.strip():
            ensure_uuid(doc_id.strip(), field="scope_doc_ids[]")
    access = resolve_generative_llm_access(request, device_uuid)
    try:
        client = scoped_client(get_supabase_client(), device_uuid)
        _assert_current_doc_exists(client, payload, device_uuid)
        context = build_reader_qa_context(client=client, device_uuid=device_uuid, payload=payload)
    except HTTPException:
        raise
    except Exception as exc:
        raise internal_error(exc, label="Reader QA failed") from exc

    async def generate_events() -> AsyncIterator[str]:
        answer_parts: list[str] = []
        source_payload = _redact_source_payload(
            [source.model_dump() for source in context.sources],
            secret=access.byok.api_key if access.byok else None,
        )
        yield _sse_event(
            "meta",
            {
                "sources": source_payload,
                "used_rag": context.used_rag,
                "degraded_note": context.degraded_note,
                "resolved_tier": context.resolved_tier,
                "resolved_scope": context.resolved_scope,
                "rcs_screened_count": context.rcs_screened_count,
                "byok_used": access.byok is not None,
                "llm_protocol": access.byok.protocol if access.byok else None,
                "free_quota_remaining": access.free_quota_remaining,
            },
        )
        q: queue.Queue[str | Exception | None] = queue.Queue(maxsize=16)
        cancelled = threading.Event()
        sync_stream = None
        started_at = asyncio.get_running_loop().time()
        total_bytes = 0

        def done_event() -> str:
            answer = sanitize_reader_qa_answer("".join(answer_parts), byok_config=access.byok)
            return _sse_event("done", {"answer": answer})

        def send(item: str | Exception | None) -> bool:
            while not cancelled.is_set():
                try:
                    q.put(item, timeout=0.1)
                    return True
                except queue.Full:
                    continue
            return False

        def produce() -> None:
            nonlocal sync_stream
            try:
                sync_stream = stream_reader_question_answer(
                    context,
                    byok_config=access.byok,
                    max_bytes=_MAX_ANSWER_BYTES,
                    max_duration_sec=_MAX_STREAM_DURATION_SEC,
                )
                for delta in sync_stream:
                    if not send(delta):
                        return
                send(None)
            except Exception as exc:
                send(exc)
            finally:
                close = getattr(sync_stream, "close", None)
                if close is not None:
                    try:
                        close()
                    except Exception:
                        pass

        def _timeout_error() -> Exception:
            if access.byok is not None:
                return ByokUpstreamError("byok_stream_timeout", "模型响应超时，请重试")
            return TimeoutError("Reader QA stream timed out")

        async def emit_default_stream() -> AsyncIterator[str]:
            nonlocal total_bytes
            aiter = astream_reader_question_answer(
                context,
                byok_config=access.byok,
                max_bytes=_MAX_ANSWER_BYTES,
                max_duration_sec=_MAX_STREAM_DURATION_SEC,
            )
            pending: asyncio.Task | None = None
            try:
                while True:
                    if pending is None:
                        pending = asyncio.create_task(aiter.__anext__())
                    done, _ = await asyncio.wait({pending}, timeout=_PING_INTERVAL)
                    if not done:
                        if await request.is_disconnected():
                            return
                        if asyncio.get_running_loop().time() - started_at > _MAX_STREAM_DURATION_SEC:
                            raise _timeout_error()
                        yield ": ping\n\n"
                        continue
                    try:
                        item = pending.result()
                    except StopAsyncIteration:
                        break
                    pending = None
                    total_bytes += len(item.encode("utf-8"))
                    if total_bytes > _MAX_ANSWER_BYTES:
                        if access.byok is not None:
                            raise ByokUpstreamError("byok_response_too_large", "模型响应过大")
                        raise ValueError("response_too_large")
                    answer_parts.append(item)
                    yield _sse_event("delta", {"content": item})
                yield done_event()
            finally:
                if pending is not None:
                    if not pending.done():
                        pending.cancel()
                    try:
                        await pending
                    except (asyncio.CancelledError, StopAsyncIteration, Exception):
                        pass
                try:
                    await aiter.aclose()
                except Exception:
                    pass

        try:
            if stream_reader_question_answer is _DEFAULT_STREAM_READER_QA:
                async for event in emit_default_stream():
                    yield event
            else:
                threading.Thread(target=produce, daemon=True).start()
                while True:
                    try:
                        item = await asyncio.to_thread(q.get, timeout=_PING_INTERVAL)
                    except queue.Empty:
                        if await request.is_disconnected():
                            return
                        if asyncio.get_running_loop().time() - started_at > _MAX_STREAM_DURATION_SEC:
                            raise _timeout_error()
                        yield ": ping\n\n"
                        continue
                    if item is None:
                        break
                    if isinstance(item, Exception):
                        raise item
                    total_bytes += len(item.encode("utf-8"))
                    if total_bytes > _MAX_ANSWER_BYTES:
                        if access.byok is not None:
                            raise ByokUpstreamError("byok_response_too_large", "模型响应过大")
                        raise ValueError("response_too_large")
                    answer_parts.append(item)
                    yield _sse_event("delta", {"content": item})
                yield done_event()
        except Exception as exc:
            extra_secrets = (
                settings.qwen_api_key,
                settings.supabase_service_key,
                access.byok.api_key if access.byok else None,
            )
            if access.byok is None:
                error = sse_error_payload(
                    exc,
                    label="Reader QA stream failed",
                    extra_secrets=extra_secrets,
                )
            elif isinstance(exc, ByokUpstreamError):
                log_sanitized_exception(exc, label="Reader QA BYOK stream failed", extra_secrets=extra_secrets)
                error = {
                    "code": exc.error_code,
                    "message": redact_llm_output(exc.message, secret=access.byok.api_key),
                }
            else:
                trace_id = log_sanitized_exception(
                    exc,
                    label="Reader QA BYOK stream failed",
                    extra_secrets=extra_secrets,
                )
                error = {"code": "internal_error", "trace_id": trace_id, "message": "回答生成失败，请稍后重试"}
            yield _sse_event("error", error)
        finally:
            cancelled.set()

    return StreamingResponse(
        generate_events(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "X-Accel-Buffering": "no",
        },
    )
