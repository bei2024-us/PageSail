"""Reader QA API for in-reader concise question answering."""

import asyncio
from collections.abc import AsyncIterator
import json
import queue
import threading

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import StreamingResponse

from app.core.byok import resolve_generative_llm_access, sanitize_secret_text
from app.core.config import settings as settings
from app.core.db import get_supabase_client
from app.core.deps import ensure_uuid, get_device_uuid
from app.core.errors import internal_error, new_trace_id, sse_error_payload
from app.core.rate_limit import enforce_paid_rate_limit
from app.core.scoped_db import scoped_client
from app.schemas.reader_qa import ReaderQaRequest
from app.services.byok_llm_client import ByokUpstreamError
from app.services.reader_qa_service import (
    build_reader_qa_context,
    stream_reader_question_answer,
)

router = APIRouter(prefix="/api/v1/reader", tags=["Reader QA"])
_PING_INTERVAL = 8.0


def _assert_current_doc_exists(client, payload: ReaderQaRequest, device_uuid: str) -> None:
    current_doc_result = (
        client.table("documents")
        .select("id")
        .eq("id", payload.current_doc_id)
        .eq("device_uuid", device_uuid)
        .limit(1)
        .execute()
    )
    if not (current_doc_result.data or []):
        raise HTTPException(status_code=404, detail="Current document not found")


def _sse_event(event: str, payload: dict) -> str:
    return f"event: {event}\ndata: {json.dumps(payload, ensure_ascii=False)}\n\n"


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
        source_payload = [source.model_dump() for source in context.sources]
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

        def send(item: str | Exception | None) -> bool:
            while not cancelled.is_set():
                try:
                    q.put(item, timeout=0.1)
                    return True
                except queue.Full:
                    continue
            return False

        def produce() -> None:
            try:
                for delta in stream_reader_question_answer(context, byok_config=access.byok):
                    if not send(delta):
                        return
                send(None)
            except Exception as exc:
                send(exc)

        try:
            threading.Thread(target=produce, daemon=True).start()
            while True:
                try:
                    item = await asyncio.to_thread(q.get, timeout=_PING_INTERVAL)
                except queue.Empty:
                    yield ": ping\n\n"
                    continue
                if item is None:
                    break
                if isinstance(item, Exception):
                    raise item
                answer_parts.append(item)
                yield _sse_event("delta", {"content": item})
            yield _sse_event("done", {"answer": "".join(answer_parts)})
        except Exception as exc:
            if access.byok is None:
                error = sse_error_payload(exc, label="Reader QA stream failed")
            elif isinstance(exc, ByokUpstreamError):
                error = {"code": exc.error_code, "message": sanitize_secret_text(exc.message, access.byok.api_key)}
            else:
                # sse_error_payload logs the raw exception, unsafe for BYOK transports.
                error = {"code": "internal_error", "trace_id": new_trace_id(), "message": "回答生成失败，请稍后重试"}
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
