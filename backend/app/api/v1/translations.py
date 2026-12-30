"""Progressive document translation and transient selection translation."""

from datetime import datetime, timezone
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Request

from app.api.v1.documents import _fetch_document
from app.core.byok import ByokLlmConfig, parse_byok_headers, resolve_generative_llm_access, sanitize_secret_text
from app.core.config import settings
from app.core.db import get_supabase_client
from app.core.deps import ensure_uuid, get_device_uuid
from app.core.rate_limit import enforce_paid_rate_limit
from app.core.scoped_db import scoped_client
from app.schemas.translation import (
    DocumentTranslationsResponse, EphemeralTranslationRequest, EphemeralTranslationResponse,
    TargetLang, TranslationBatchRequest, TranslationBatchResponse, TranslationItem,
    TranslationSearchHit, TranslationSearchResponse,
)
from app.services.byok_llm_client import ByokUpstreamError
from app.services.translation_service import (
    escape_postgrest_ilike, extract_literal_excerpt, is_non_translatable_block,
    should_skip_translation_block, translate_ephemeral_text, translate_segments_with_llm,
)

router = APIRouter(prefix="/api/v1", tags=["Translations"])
_PATH = "/documents/{doc_id}/translations"
_TABLE = "document_translations"
_FIELDS = "doc_id,anchor_id,target_lang,model_version,translated_text,updated_at"
_CONFLICT = "device_uuid,doc_id,anchor_id,target_lang,model_version"


def _fetch_owned_doc(client, device_uuid, doc_id):
    rows = _fetch_document(client, device_uuid, doc_id, "id, parse_status").data
    if not rows or rows[0].get("parse_status") == "deleting":
        raise HTTPException(404, "Document not found")
    return rows[0]


def _model_version(byok: ByokLlmConfig | None) -> str:
    return sanitize_secret_text(byok.model if byok else settings.qwen_text_model,
                                byok.api_key if byok else settings.qwen_api_key)


def _config(request: Request, device_uuid: str, byok: ByokLlmConfig | None) -> ByokLlmConfig:
    if byok is None and not settings.qwen_api_key.strip():
        raise HTTPException(503, "Platform AI model is not configured; provide BYOK credentials")
    access = resolve_generative_llm_access(request, device_uuid)
    return access.byok or ByokLlmConfig(
        protocol="openai_chat", base_url=settings.qwen_compatible_base_url,
        api_key=settings.qwen_api_key, model=settings.qwen_text_model,
    )


@router.get(_PATH, response_model=DocumentTranslationsResponse)
def get_translations(doc_id: UUID, target_lang: TargetLang = Query(default="zh-CN"),
                     device_uuid: str = Depends(get_device_uuid),
                     model_version: str | None = Query(default=None, max_length=120)):
    client = scoped_client(get_supabase_client(), device_uuid)
    _fetch_owned_doc(client, device_uuid, doc_id)
    query = client.table(_TABLE).select(_FIELDS).eq("doc_id", str(doc_id)).eq("target_lang", target_lang)
    if isinstance(model_version, str) and model_version.strip():
        query = query.eq("model_version", model_version.strip())
    rows = query.order("updated_at", desc=True).execute().data
    latest = {}
    for row in rows:
        latest.setdefault(row["anchor_id"], row)
    return DocumentTranslationsResponse(doc_id=str(doc_id), target_lang=target_lang,
                                        items=[TranslationItem(**row, cached=True) for row in latest.values()])


@router.post(_PATH + "/batch", response_model=TranslationBatchResponse)
def translate_batch(doc_id: UUID, payload: TranslationBatchRequest, request: Request,
                    device_uuid: str = Depends(get_device_uuid), _=Depends(enforce_paid_rate_limit)):
    client = scoped_client(get_supabase_client(), device_uuid)
    if _fetch_owned_doc(client, device_uuid, doc_id).get("parse_status") != "ready":
        raise HTTPException(409, "Document is not ready")
    anchors = {}
    for anchor in payload.anchors:
        anchors.setdefault(anchor.anchor_id, anchor)
    byok = parse_byok_headers(request)
    version = _model_version(byok)
    lang = payload.target_lang
    items = {}
    for key, anchor in anchors.items():
        if should_skip_translation_block(anchor.text, lang):
            items[key] = TranslationItem(anchor_id=key, target_lang=lang, model_version=version,
                                         translated_text=anchor.text, skipped=True)
    skipped = len(items)
    candidates = [key for key in anchors if key not in items]
    if candidates and not payload.force_regenerate:
        rows = (client.table(_TABLE).select(_FIELDS).eq("doc_id", str(doc_id)).eq("target_lang", lang)
                .eq("model_version", version).in_("anchor_id", candidates).execute().data)
        for row in rows:
            items[row["anchor_id"]] = TranslationItem(**row, cached=True)
    pending = [anchors[key] for key in candidates if key not in items]
    if pending:
        config = _config(request, device_uuid, byok)
        try:
            translated = translate_segments_with_llm(config, pending, lang)
        except ByokUpstreamError:
            raise HTTPException(502, "Translation AI request failed") from None
        now = datetime.now(timezone.utc).isoformat()
        for anchor in pending:
            key = anchor.anchor_id
            row = dict(doc_id=str(doc_id), anchor_id=key, target_lang=lang, model_version=version,
                       translated_text=translated[key], updated_at=now)
            _fetch_owned_doc(client, device_uuid, doc_id)
            client.table(_TABLE).upsert(row, on_conflict=_CONFLICT).execute()
            items[key] = TranslationItem(**row)
    return TranslationBatchResponse(
        doc_id=str(doc_id), target_lang=lang, model_version=version, items=[items[key] for key in anchors],
        translated_count=len(pending), cached_count=len(candidates) - len(pending), skipped_count=skipped,
    )


@router.delete(_PATH)
def delete_translations(doc_id: UUID, target_lang: TargetLang | None = Query(default=None),
                        device_uuid: str = Depends(get_device_uuid)):
    client = scoped_client(get_supabase_client(), device_uuid)
    _fetch_owned_doc(client, device_uuid, doc_id)
    query = client.table(_TABLE).delete().eq("doc_id", str(doc_id))
    if target_lang:
        query = query.eq("target_lang", target_lang)
    query.execute()
    return {"doc_id": str(doc_id), "deleted": True}


@router.get("/translations/search", response_model=TranslationSearchResponse)
def search_translations(q: str = Query(..., min_length=1, max_length=500),
                        target_lang: TargetLang | None = Query(default=None),
                        scope_doc_ids: str | None = Query(default=None), limit: int = Query(default=20, ge=1, le=50),
                        device_uuid: str = Depends(get_device_uuid)):
    q = q.strip()
    response = TranslationSearchResponse(query=q, hits=[])
    if not q:
        return response
    ids = None
    if scope_doc_ids is not None:
        parts = [item.strip() for item in scope_doc_ids.split(",") if item.strip()]
        if not parts:
            return response
        if len(parts) > 500:
            raise HTTPException(status_code=422, detail="scope_doc_ids cannot exceed 500 items")
        ids = [ensure_uuid(item, field="scope_doc_ids") for item in parts]
    client = scoped_client(get_supabase_client(), device_uuid)
    docs = client.table("documents").select("id").eq("parse_status", "ready")
    if ids is not None:
        docs = docs.in_("id", ids)
    eligible = [doc["id"] for doc in docs.execute().data]
    if not eligible:
        return response
    fetch_limit = min(max(limit * 5, 100), 500)
    seen = set()
    # Rebuild each query: PostgREST appends limit/offset parameters in place.
    for offset in range(0, min(5 * fetch_limit, 1000), fetch_limit):
        query = client.table(_TABLE).select(_FIELDS).in_("doc_id", eligible)
        if target_lang:
            query = query.eq("target_lang", target_lang)
        query = query.ilike("translated_text", f"%{escape_postgrest_ilike(q)}%").order("updated_at", desc=True)
        if offset == 0:
            query = query.limit(fetch_limit)
        else:
            query = query.range(offset, min(offset + fetch_limit, 1000) - 1)
        rows = query.execute().data or []
        for row in rows:
            key = (row["doc_id"], row["anchor_id"])
            if key in seen:
                continue
            seen.add(key)
            response.hits.append(TranslationSearchHit(
                **row, matched_excerpt=extract_literal_excerpt(row["translated_text"], q),
            ))
            if len(response.hits) == limit:
                return response
        if len(rows) != fetch_limit:
            break
    return response


@router.post("/translations/ephemeral", response_model=EphemeralTranslationResponse)
def translate_selection(payload: EphemeralTranslationRequest, request: Request,
                        device_uuid: str = Depends(get_device_uuid), _=Depends(enforce_paid_rate_limit)):
    byok = parse_byok_headers(request)
    version = _model_version(byok)
    text = payload.text
    if not is_non_translatable_block(text):
        config = _config(request, device_uuid, byok)
        try:
            text = translate_ephemeral_text(config, text, payload.target_lang, payload.context_snippet)
        except ByokUpstreamError:
            raise HTTPException(502, "Translation AI request failed") from None
    return EphemeralTranslationResponse(target_lang=payload.target_lang, model_version=version, translated_text=text)
