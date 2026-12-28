"""Device-owned handwritten cards; draft generation never grants indexing consent."""

from datetime import datetime, timezone
import logging
import threading
from weakref import WeakValueDictionary
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, HTTPException, Request

from app.core.byok import ByokLlmConfig, parse_byok_headers, resolve_generative_llm_access
from app.core.config import settings
from app.core.db import get_supabase_client
from app.core.deps import get_device_uuid
from app.core.rate_limit import enforce_paid_rate_limit
from app.core.scoped_db import scoped_client
from app.schemas.handwritten_card import (
    HandwrittenCardCreateRequest, HandwrittenCardDeleteResponse, HandwrittenCardDraftRequest,
    HandwrittenCardDraftResponse, HandwrittenCardItem, HandwrittenCardUpdateRequest,
)
from app.services.byok_llm_client import ByokUpstreamError, complete_text
from app.services.handwritten_card_service import (
    build_card_index_text, card_vector_id, embed_card,
    build_offline_card_draft, delete_handwritten_card_vector, normalize_keywords,
    parse_ai_draft_json, upsert_handwritten_card_vector,
)
from app.services.object_deletion_service import enqueue_pending_object_deletion_from_key
from app.services.prompt_safety import (
    UNTRUSTED_DATA_BOUNDARY_RULE_ZH, wrap_untrusted_json_payload, redact_llm_output,
)

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/api/v1", tags=["HandwrittenCards"])
_TABLE = "handwritten_index_cards"
_FIELDS = "id, device_uuid, doc_id, title, keywords, summary, source_origin, confirmed, allow_rag_index, created_at, updated_at"

_locks = WeakValueDictionary()
_locks_guard = threading.Lock()


def _get_card_lock(device_uuid: str, card_id: str) -> threading.Lock:
    key = (device_uuid, card_id)
    with _locks_guard:
        lock = _locks.get(key)
        if lock is None:
            lock = _locks[key] = threading.Lock()
        return lock


def _ensure_document_owned(client, device_uuid, doc_id) -> dict:
    rows = (client.table("documents").select("id, title, raw_content, parse_status")
            .eq("device_uuid", device_uuid).eq("id", str(doc_id)).limit(1).execute().data)
    if not rows or rows[0].get("parse_status") == "deleting":
        raise HTTPException(404, "Document not found")
    return rows[0]


def _card(client, card_id) -> dict:
    rows = client.table(_TABLE).select(_FIELDS).eq("id", str(card_id)).limit(1).execute().data
    if not rows:
        raise HTTPException(404, "Handwritten card not found")
    return rows[0]


def _validated_fields(payload: HandwrittenCardCreateRequest) -> dict:
    data = payload.model_dump()
    data["title"] = payload.title.strip()
    if not data["title"]:
        raise HTTPException(400, "Handwritten card title must not be blank")
    if payload.allow_rag_index and not payload.confirmed:
        raise HTTPException(400, "Handwritten index card must be confirmed before RAG indexing")
    data["keywords"] = normalize_keywords(payload.keywords)
    return data


def _remove_vector(client, device_uuid: str, card_id: str, *, write_id: str | None = None) -> None:
    if delete_handwritten_card_vector(device_uuid=device_uuid, card_id=card_id, write_id=write_id):
        return
    try:
        if enqueue_pending_object_deletion_from_key(
            client=client, device_uuid=device_uuid, source_type="handwritten_card_vector",
            source_id=card_id, object_key=card_vector_id(card_id), allowed_prefix="handwritten_card_",
            last_error="Chroma deletion failed",
        ):
            return
    except Exception:
        logger.warning("Could not enqueue card vector deletion: card_id=%s", card_id)
        return
    logger.warning("Rejected card vector deletion key: card_id=%s", card_id)


def _same_revision(current: dict, row: dict) -> bool:
    return all(current.get(k) == row.get(k) for k in (
        "updated_at", "title", "keywords", "summary", "source_origin",
    ))


def _check_index_permission(client, row: dict, *, write_id: str | None = None) -> dict:
    try:
        current = _card(client, row["id"])
    except HTTPException as exc:
        if exc.status_code == 404:
            _remove_vector(client, row["device_uuid"], row["id"], write_id=write_id)
        raise
    if not (current["confirmed"] and current["allow_rag_index"]):
        _remove_vector(client, row["device_uuid"], row["id"], write_id=write_id)
        raise HTTPException(409, "Card indexing permission was revoked")
    if write_id and not _same_revision(current, row):
        _remove_vector(client, row["device_uuid"], row["id"], write_id=write_id)
    return current


def _handle_index_failure(client, row: dict, *, write_id: str | None = None) -> None:
    if not _same_revision(_check_index_permission(client, row, write_id=write_id), row):
        return
    update = client.table(_TABLE).update({
        "allow_rag_index": False, "updated_at": datetime.now(timezone.utc).isoformat(),
    }).eq("id", row["id"])
    if row.get("updated_at"):
        update = update.eq("updated_at", row["updated_at"])
    if not update.execute().data:
        return
    _remove_vector(client, row["device_uuid"], row["id"])
    raise HTTPException(503, "Card saved but indexing failed; RAG indexing disabled") from None


def _index_card(client, row: dict) -> None:
    text = build_card_index_text(row["title"], row["keywords"], row["summary"])
    try:
        embedding = embed_card(text)
    except Exception:
        with _get_card_lock(row["device_uuid"], row["id"]):
            return _handle_index_failure(client, row)
    with _get_card_lock(row["device_uuid"], row["id"]):
        if not _same_revision(_check_index_permission(client, row), row):
            return
        write_id = str(uuid4())
        try:
            upsert_handwritten_card_vector(
                device_uuid=row["device_uuid"], doc_id=row["doc_id"], card_id=row["id"],
                title=row["title"], text=text, embedding=embedding, source_origin=row["source_origin"],
                write_id=write_id,
            )
        except Exception:
            return _handle_index_failure(client, row, write_id=write_id)
        _check_index_permission(client, row, write_id=write_id)


@router.get("/documents/{doc_id}/handwritten-cards")
def list_cards(doc_id: UUID, device_uuid: str = Depends(get_device_uuid)) -> list[HandwrittenCardItem]:
    client = scoped_client(get_supabase_client(), device_uuid)
    _ensure_document_owned(client, device_uuid, doc_id)
    return (client.table(_TABLE).select(_FIELDS).eq("doc_id", str(doc_id))
            .order("created_at", desc=True).execute().data or [])


@router.post("/documents/{doc_id}/handwritten-cards", status_code=201, dependencies=[Depends(enforce_paid_rate_limit)])
def create_card(doc_id: UUID, payload: HandwrittenCardCreateRequest,
                device_uuid: str = Depends(get_device_uuid)) -> HandwrittenCardItem:
    client = scoped_client(get_supabase_client(), device_uuid)
    _ensure_document_owned(client, device_uuid, doc_id)
    row = client.table(_TABLE).insert({"doc_id": str(doc_id), **_validated_fields(payload)}).execute().data[0]
    if row["confirmed"] and row["allow_rag_index"]:
        _index_card(client, row)
    return row


@router.patch("/handwritten-cards/{card_id}", dependencies=[Depends(enforce_paid_rate_limit)])
def update_card(card_id: UUID, payload: HandwrittenCardUpdateRequest,
                device_uuid: str = Depends(get_device_uuid)) -> HandwrittenCardItem:
    client = scoped_client(get_supabase_client(), device_uuid)
    old = _card(client, card_id)
    changes = payload.model_dump(exclude_none=True)
    # Withdrawing confirmation also withdraws implicit permission, never an explicit conflicting request.
    if payload.confirmed is False:
        changes.setdefault("allow_rag_index", False)
    values = _validated_fields(HandwrittenCardCreateRequest.model_validate({**old, **changes}))
    values["updated_at"] = datetime.now(timezone.utc).isoformat()
    update = client.table(_TABLE).update(values).eq("id", str(card_id))
    if old.get("updated_at"):
        update = update.eq("updated_at", old["updated_at"])
    rows = update.execute().data
    if not rows:
        _card(client, card_id)
        raise HTTPException(409, "Card changed; reload before editing")
    if values["confirmed"] and values["allow_rag_index"]:
        _index_card(client, rows[0])
    elif old["allow_rag_index"]:
        with _get_card_lock(device_uuid, str(card_id)):
            current = _card(client, card_id)
            if not (current["confirmed"] and current["allow_rag_index"]):
                _remove_vector(client, device_uuid, str(card_id))
    return rows[0]


@router.delete("/handwritten-cards/{card_id}")
def delete_card(card_id: UUID, device_uuid: str = Depends(get_device_uuid)) -> HandwrittenCardDeleteResponse:
    client = scoped_client(get_supabase_client(), device_uuid)
    _card(client, card_id)
    client.table(_TABLE).delete().eq("id", str(card_id)).execute()
    with _get_card_lock(device_uuid, str(card_id)):
        _remove_vector(client, device_uuid, str(card_id))
    return HandwrittenCardDeleteResponse(card_id=str(card_id), deleted=True)


@router.post("/documents/{doc_id}/handwritten-cards/draft", dependencies=[Depends(enforce_paid_rate_limit)])
def draft_card(doc_id: UUID, payload: HandwrittenCardDraftRequest, request: Request,
               device_uuid: str = Depends(get_device_uuid)) -> HandwrittenCardDraftResponse:
    client = scoped_client(get_supabase_client(), device_uuid)
    doc = _ensure_document_owned(client, device_uuid, doc_id)
    raw = doc.get("raw_content") or ""
    title, words, summary = build_offline_card_draft(
        doc_title=doc.get("title") or "", raw_content=raw, hint=payload.hint,
    )
    model = None
    if payload.use_ai:
        byok_hint = parse_byok_headers(request)
        if byok_hint is None and not settings.qwen_api_key.strip():
            raise HTTPException(503, "Platform AI model is not configured; provide BYOK credentials")
        access = resolve_generative_llm_access(request, device_uuid)
        config = access.byok or ByokLlmConfig(
            protocol="openai_chat", base_url=settings.qwen_compatible_base_url,
            api_key=settings.qwen_api_key, model=settings.qwen_text_model,
        )
        try:
            text = complete_text(
                config,
                system_prompt=UNTRUSTED_DATA_BOUNDARY_RULE_ZH + "根据用户提供的资料拟一张手写索引卡。只返回 JSON 对象，包含 title、keywords 字符串数组和 summary。",
                user_prompt=wrap_untrusted_json_payload({"title": title, "hint": payload.hint, "content": raw[:6000]}),
                max_tokens=600, temperature=0.2, timeout_sec=30, enable_thinking=False,
            )
        except ByokUpstreamError:
            raise HTTPException(502, "Unable to generate card draft") from None
        model = redact_llm_output(config.model, config.api_key)
        title, words, summary = parse_ai_draft_json(
            redact_llm_output(text, config.api_key), fallback_title=title, fallback_summary=summary,
            api_key=config.api_key,
        )
        title = redact_llm_output(title, config.api_key)
        words = [redact_llm_output(word, config.api_key) for word in words]
        summary = redact_llm_output(summary, config.api_key)
    return HandwrittenCardDraftResponse(
        title=title, keywords=words, summary=summary, used_ai=payload.use_ai, model=model,
        source_origin="ai_verified_note" if payload.use_ai else "user_note",
    )
