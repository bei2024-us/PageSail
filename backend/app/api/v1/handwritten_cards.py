"""Device-owned handwritten cards; draft generation never grants indexing consent."""

from datetime import datetime, timezone
import json
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Request

from app.core.byok import resolve_generative_llm_access, sanitize_secret_text
from app.core.db import get_supabase_client
from app.core.deps import get_device_uuid
from app.core.scoped_db import scoped_client
from app.schemas.handwritten_card import (
    HandwrittenCardCreateRequest, HandwrittenCardDeleteResponse, HandwrittenCardDraftRequest,
    HandwrittenCardDraftResponse, HandwrittenCardItem, HandwrittenCardUpdateRequest,
)
from app.services.byok_llm_client import ByokUpstreamError, complete_text
from app.services.handwritten_card_service import (
    build_offline_card_draft, delete_handwritten_card_vector, normalize_keywords,
    parse_ai_draft_json, upsert_handwritten_card_vector,
)

router = APIRouter(prefix="/api/v1", tags=["HandwrittenCards"])
_TABLE = "handwritten_index_cards"
_FIELDS = "id, device_uuid, doc_id, title, keywords, summary, source_origin, confirmed, allow_rag_index, created_at, updated_at"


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


def _index_card(client, row: dict) -> None:
    try:
        upsert_handwritten_card_vector(
            device_uuid=row["device_uuid"], doc_id=row["doc_id"], card_id=row["id"],
            title=row["title"], keywords=row["keywords"], summary=row["summary"], source_origin=row["source_origin"],
        )
    except Exception:
        delete_handwritten_card_vector(device_uuid=row["device_uuid"], card_id=row["id"])
        client.table(_TABLE).update({
            "allow_rag_index": False, "updated_at": datetime.now(timezone.utc).isoformat(),
        }).eq("id", row["id"]).execute()
        raise HTTPException(503, "Card saved but indexing failed; RAG indexing disabled") from None
    # A delete or revocation can finish while the embedding provider is running.
    try:
        current = _card(client, row["id"])
    except Exception:
        delete_handwritten_card_vector(device_uuid=row["device_uuid"], card_id=row["id"])
        raise
    if not (current["confirmed"] and current["allow_rag_index"]):
        delete_handwritten_card_vector(device_uuid=row["device_uuid"], card_id=row["id"])
        raise HTTPException(409, "Card indexing permission was revoked")


@router.get("/documents/{doc_id}/handwritten-cards")
def list_cards(doc_id: UUID, device_uuid: str = Depends(get_device_uuid)) -> list[HandwrittenCardItem]:
    client = scoped_client(get_supabase_client(), device_uuid)
    _ensure_document_owned(client, device_uuid, doc_id)
    return (client.table(_TABLE).select(_FIELDS).eq("doc_id", str(doc_id))
            .order("created_at", desc=True).execute().data or [])


@router.post("/documents/{doc_id}/handwritten-cards", status_code=201)
def create_card(doc_id: UUID, payload: HandwrittenCardCreateRequest,
                device_uuid: str = Depends(get_device_uuid)) -> HandwrittenCardItem:
    client = scoped_client(get_supabase_client(), device_uuid)
    _ensure_document_owned(client, device_uuid, doc_id)
    row = client.table(_TABLE).insert({"doc_id": str(doc_id), **_validated_fields(payload)}).execute().data[0]
    if row["confirmed"] and row["allow_rag_index"]:
        _index_card(client, row)
    return row


@router.patch("/handwritten-cards/{card_id}")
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
        delete_handwritten_card_vector(device_uuid=device_uuid, card_id=str(card_id))
    return rows[0]


@router.delete("/handwritten-cards/{card_id}")
def delete_card(card_id: UUID, device_uuid: str = Depends(get_device_uuid)) -> HandwrittenCardDeleteResponse:
    client = scoped_client(get_supabase_client(), device_uuid)
    _card(client, card_id)
    client.table(_TABLE).delete().eq("id", str(card_id)).execute()
    delete_handwritten_card_vector(device_uuid=device_uuid, card_id=str(card_id))
    return HandwrittenCardDeleteResponse(card_id=str(card_id), deleted=True)


@router.post("/documents/{doc_id}/handwritten-cards/draft")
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
        config = resolve_generative_llm_access(request, device_uuid).byok
        if config is None:
            model = "platform-fallback"
        else:
            try:
                text = complete_text(
                    config, system_prompt="根据用户提供的资料拟一张手写索引卡。只返回 JSON 对象，包含 title、keywords 字符串数组和 summary。",
                    user_prompt=json.dumps({"title": title, "hint": payload.hint, "content": raw[:6000]}, ensure_ascii=False),
                    max_tokens=600, temperature=0.2, timeout_sec=30,
                )
            except ByokUpstreamError:
                raise HTTPException(502, "Unable to generate card draft") from None
            model = sanitize_secret_text(config.model, config.api_key)
            title, words, summary = parse_ai_draft_json(
                sanitize_secret_text(text, config.api_key), fallback_title=title, fallback_summary=summary,
            )
    return HandwrittenCardDraftResponse(
        title=title, keywords=words, summary=summary, used_ai=payload.use_ai, model=model,
    )
