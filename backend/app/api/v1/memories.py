"""Device-owned learning memories and human-authorized RAG feedback."""

from datetime import datetime, timezone
import logging
import threading
from uuid import UUID, uuid4
from weakref import WeakValueDictionary

from fastapi import APIRouter, Depends, HTTPException, Query
from postgrest.exceptions import APIError

from app.core.db import get_supabase_client
from app.core.deps import get_device_uuid
from app.core.rate_limit import enforce_paid_rate_limit
from app.core.scoped_db import scoped_client
from app.schemas.memory import (
    LearningMemoryCreateRequest, LearningMemoryDeleteResponse, LearningMemoryItem,
    LearningMemoryUpdateRequest, MemoryLinkCreateRequest, MemoryLinkDeleteResponse,
    MemoryLinkItem, MemoryLinkStatus, MemoryStatus, MemoryType,
)
from app.services.memory_rag_service import (
    build_memory_index_text, delete_learning_memory_vector, embed_memory,
    memory_vector_id, upsert_learning_memory_vector, utc_microseconds,
)
from app.services.object_deletion_service import enqueue_pending_object_deletion_from_key

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/api/v1", tags=["LearningMemories"])
_TABLE = "learning_memories"
_LINKS = "memory_links"
_FIELDS = ", ".join(LearningMemoryItem.model_fields)
_LINK_FIELDS = ", ".join(MemoryLinkItem.model_fields)

# Retain locks only while a writer holds or waits for them.
_locks = WeakValueDictionary()
_locks_guard = threading.Lock()


def _get_memory_lock(device_uuid: str, memory_id: str) -> threading.Lock:
    key = (device_uuid, memory_id)
    with _locks_guard:
        lock = _locks.get(key)
        if lock is None:
            lock = _locks[key] = threading.Lock()
        return lock


def _timestamps_match(expected: datetime | None, actual: object) -> bool:
    stamp = utc_microseconds(expected)
    return stamp is not None and stamp == utc_microseconds(actual)


def _check_revision(expected: datetime | None, old: dict) -> None:
    if expected is not None and not _timestamps_match(expected, old.get("updated_at")):
        raise HTTPException(409, "Memory revision mismatch; reload before editing")


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _memory(client, memory_id) -> dict:
    rows = client.table(_TABLE).select(_FIELDS).eq("id", str(memory_id)).limit(1).execute().data
    if not rows:
        raise HTTPException(404, "Learning memory not found")
    return rows[0]


def _ensure_document_owned(client, doc_id: str) -> None:
    docs = (client.table("documents").select("id, parse_status").eq("id", doc_id)
            .limit(1).execute().data)
    if not docs or docs[0].get("parse_status") == "deleting":
        raise HTTPException(404, "Document not found")


def _validated_fields(client, payload: LearningMemoryCreateRequest, *, validate_source_doc: bool = True) -> dict:
    if payload.source_origin == "original_doc":
        raise HTTPException(422, "Learning memories cannot use source_origin=original_doc")
    data = payload.model_dump(mode="json", exclude={"expected_updated_at"})
    for key in ("term_left", "term_right", "client_local_id", "domain", "source_anchor_id"):
        data[key] = (data[key] or "").strip() or None
    data["content"] = payload.content.strip()
    if payload.memory_type == "confirmed_term":
        left, right = data["term_left"], data["term_right"]
        if not left or not right or left.casefold() == right.casefold():
            raise HTTPException(400, "Two distinct non-blank terms are required")
    elif not data["content"]:
        raise HTTPException(400, "Memory content must not be blank")
    if payload.allow_rag_index and payload.status != "confirmed":
        raise HTTPException(400, "Memory must be confirmed before RAG indexing")
    if validate_source_doc and data["source_doc_id"]:
        _ensure_document_owned(client, data["source_doc_id"])
    return data


def _remove_vector(client, row: dict, *, write_id: str | None = None) -> None:
    device_uuid, memory_id = row["device_uuid"], row["id"]
    if delete_learning_memory_vector(device_uuid=device_uuid, memory_id=memory_id, write_id=write_id):
        return
    try:
        if enqueue_pending_object_deletion_from_key(
            client=client, device_uuid=device_uuid, source_type="learning_memory_vector",
            source_id=memory_id, object_key=memory_vector_id(memory_id), allowed_prefix="learning_memory_",
            last_error="Chroma deletion failed",
        ):
            return
    except Exception:
        logger.warning("Could not enqueue memory vector deletion: memory_id=%s", memory_id)
        return
    logger.warning("Rejected memory vector deletion key: memory_id=%s", memory_id)


def _authorized(row: dict) -> bool:
    return row["status"] == "confirmed" and row["allow_rag_index"]


def _same_revision(current: dict, row: dict) -> bool:
    return current.get("updated_at") == row.get("updated_at") and all(
        current.get(key) == row.get(key) for key in LearningMemoryCreateRequest.model_fields if key != "expected_updated_at"
    )


def _check_index_permission(client, row: dict, *, write_id: str | None = None) -> None:
    try:
        current = _memory(client, row["id"])
    except HTTPException as exc:
        if exc.status_code == 404:
            _remove_vector(client, row)
        raise
    if not _authorized(current):
        _remove_vector(client, row)
        raise HTTPException(409, "Memory indexing permission was revoked")
    if not _same_revision(current, row):
        # A newer authorized write may already own the same stable vector ID.
        if write_id:
            _remove_vector(client, row, write_id=write_id)
        raise HTTPException(409, "Memory changed during indexing")


def _handle_index_failure(client, row: dict, *, write_id: str | None = None) -> None:
    _check_index_permission(client, row, write_id=write_id)
    changed = (client.table(_TABLE).update({"allow_rag_index": False, "updated_at": _now()})
               .eq("id", row["id"]).eq("updated_at", row["updated_at"]).execute().data)
    if not changed:
        raise HTTPException(409, "Memory changed during indexing")
    _remove_vector(client, row)
    raise HTTPException(503, "Memory saved but indexing failed; RAG indexing disabled") from None


def _index_memory(client, row: dict) -> None:
    text = build_memory_index_text(row)
    try:
        embedding = embed_memory(text)
    except Exception:
        with _get_memory_lock(row["device_uuid"], row["id"]):
            return _handle_index_failure(client, row)
    with _get_memory_lock(row["device_uuid"], row["id"]):
        _check_index_permission(client, row)
        write_id = str(uuid4())
        try:
            upsert_learning_memory_vector(row=row, text=text, embedding=embedding, write_id=write_id)
        except Exception:
            return _handle_index_failure(client, row, write_id=write_id)
        _check_index_permission(client, row, write_id=write_id)


def _save(client, values: dict, old: dict | None = None) -> dict:
    try:
        if old is None:
            row = client.table(_TABLE).insert(values).execute().data[0]
        else:
            rows = (client.table(_TABLE).update({**values, "updated_at": _now()})
                    .eq("id", old["id"]).eq("updated_at", old["updated_at"]).execute().data)
            if not rows:
                raise HTTPException(409, "Memory changed; reload before editing")
            row = rows[0]
    except APIError as exc:
        if exc.code == "23505":
            raise HTTPException(409, "Memory local ID already exists") from None
        raise
    if _authorized(row):
        _index_memory(client, row)
    elif old and old["allow_rag_index"]:
        with _get_memory_lock(row["device_uuid"], row["id"]):
            # A delayed revocation must not remove a newer reauthorization.
            current = _memory(client, row["id"])
            if not _authorized(current):
                _remove_vector(client, row)
    return row


@router.get("/memories")
def list_memories(
    memory_type: MemoryType | None = None, status: MemoryStatus | None = None,
    source_doc_id: UUID | None = None, domain: str | None = Query(None, max_length=64),
    allow_rag_index: bool | None = None, limit: int = Query(100, ge=1, le=200),
    device_uuid: str = Depends(get_device_uuid),
) -> list[LearningMemoryItem]:
    client = scoped_client(get_supabase_client(), device_uuid)
    query = client.table(_TABLE).select(_FIELDS)
    if source_doc_id is not None:
        _ensure_document_owned(client, str(source_doc_id))
        query = query.eq("source_doc_id", str(source_doc_id))
    for key, value in (("memory_type", memory_type), ("status", status), ("domain", domain),
                       ("allow_rag_index", allow_rag_index)):
        if value is not None:
            query = query.eq(key, value)
    return query.order("updated_at", desc=True).limit(limit).execute().data or []


@router.post("/memories", status_code=201, dependencies=[Depends(enforce_paid_rate_limit)])
def create_memory(payload: LearningMemoryCreateRequest,
                  device_uuid: str = Depends(get_device_uuid)) -> LearningMemoryItem:
    client = scoped_client(get_supabase_client(), device_uuid)
    old = None
    if local_id := (payload.client_local_id or "").strip():
        rows = client.table(_TABLE).select(_FIELDS).eq("client_local_id", local_id).limit(1).execute().data
        if rows:
            old = rows[0]
            _check_revision(payload.expected_updated_at, old)
    return _save(client, _validated_fields(client, payload), old)


@router.get("/memories/links")
def list_links(memory_id: UUID | None = None, status: MemoryLinkStatus | None = None,
               device_uuid: str = Depends(get_device_uuid)) -> list[MemoryLinkItem]:
    client = scoped_client(get_supabase_client(), device_uuid)
    query = client.table(_LINKS).select(_LINK_FIELDS)
    if memory_id is not None:
        _memory(client, memory_id)
        query = query.or_(f"from_memory_id.eq.{memory_id},to_memory_id.eq.{memory_id}")
    if status is not None:
        query = query.eq("status", status)
    return query.order("updated_at", desc=True).execute().data or []


@router.post("/memories/links", status_code=201)
def create_link(payload: MemoryLinkCreateRequest,
                device_uuid: str = Depends(get_device_uuid)) -> MemoryLinkItem:
    client = scoped_client(get_supabase_client(), device_uuid)
    if payload.from_memory_id == payload.to_memory_id:
        raise HTTPException(400, "Cannot link a memory to itself")
    # Migration 019's foreign keys enforce existence only, not ownership.
    _memory(client, payload.from_memory_id)
    _memory(client, payload.to_memory_id)
    values = {**payload.model_dump(mode="json"), "updated_at": _now()}
    return client.table(_LINKS).upsert(
        values, on_conflict="device_uuid,from_memory_id,to_memory_id,relation_type",
    ).execute().data[0]


@router.delete("/memories/links/{link_id}")
def delete_link(link_id: UUID, device_uuid: str = Depends(get_device_uuid)) -> MemoryLinkDeleteResponse:
    client = scoped_client(get_supabase_client(), device_uuid)
    if not client.table(_LINKS).delete().eq("id", str(link_id)).execute().data:
        raise HTTPException(404, "Memory link not found")
    return MemoryLinkDeleteResponse(link_id=str(link_id), deleted=True)


@router.patch("/memories/{memory_id}", dependencies=[Depends(enforce_paid_rate_limit)])
def update_memory(memory_id: UUID, payload: LearningMemoryUpdateRequest,
                  device_uuid: str = Depends(get_device_uuid)) -> LearningMemoryItem:
    client = scoped_client(get_supabase_client(), device_uuid)
    old = _memory(client, memory_id)
    _check_revision(payload.expected_updated_at, old)
    changes = payload.model_dump(exclude_none=True, exclude={"clear_source_doc_id", "expected_updated_at"})
    if payload.clear_source_doc_id:
        changes["source_doc_id"] = None
    if payload.status in ("draft", "revoked"):
        changes.setdefault("allow_rag_index", False)
    merged = LearningMemoryCreateRequest.model_validate({**old, **changes})
    changed_source = str(merged.source_doc_id) != str(old.get("source_doc_id"))
    return _save(client, _validated_fields(client, merged, validate_source_doc=changed_source), old)


@router.delete("/memories/{memory_id}")
def delete_memory(memory_id: UUID, device_uuid: str = Depends(get_device_uuid)) -> LearningMemoryDeleteResponse:
    client = scoped_client(get_supabase_client(), device_uuid)
    rows = client.table(_TABLE).delete().eq("id", str(memory_id)).execute().data
    if not rows:
        raise HTTPException(404, "Learning memory not found")
    with _get_memory_lock(device_uuid, str(memory_id)):
        _remove_vector(client, rows[0])
    return LearningMemoryDeleteResponse(memory_id=str(memory_id), deleted=True)
