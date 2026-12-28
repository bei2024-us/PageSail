"""Atomic vectors for confirmed, explicitly authorized learning memories."""

from datetime import datetime, timezone
import logging

from app.core.db import get_supabase_client
from app.core.scoped_db import scoped_client
from app.services.vectorizer_service import embed_texts
from app.utils.chroma_client import get_or_create_collection

logger = logging.getLogger(__name__)


def _invalidate_cache(device_uuid: str) -> None:
    from app.services.rag_cache import clear_inline_rag_cache

    clear_inline_rag_cache(device_uuid=device_uuid)


def utc_microseconds(value: object) -> int | None:
    try:
        stamp = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
        if stamp.tzinfo is None:
            stamp = stamp.replace(tzinfo=timezone.utc)
        delta = stamp - datetime(1970, 1, 1, tzinfo=timezone.utc)
        return (delta.days * 86400 + delta.seconds) * 1_000_000 + delta.microseconds
    except (ValueError, OverflowError):
        return None


def authorized_memory_ids_for_metadatas(device_uuid: str, metadatas: list[dict]) -> set[str]:
    revisions: dict[str, set[int | None]] = {}
    for meta in metadatas:
        if not isinstance(meta, dict) or meta.get("content_type") != "learning_memory":
            continue
        mid = str(meta.get("memory_id") or "").strip()
        if mid:
            stamps = revisions.setdefault(mid, set())
            if "memory_updated_at" in meta:
                stamps.add(utc_microseconds(meta["memory_updated_at"]))
    if not revisions:
        return set()
    try:
        client = scoped_client(get_supabase_client(), device_uuid)
        rows = (client.table("learning_memories").select("id, status, allow_rag_index, updated_at")
                .in_("id", sorted(revisions)).execute().data)
        authorized = set()
        for row in rows:
            mid = str(row["id"])
            if row.get("status") != "confirmed" or row.get("allow_rag_index") is not True:
                continue
            # Conflicting versions of one stable ID cannot safely share an authorization.
            stamps = revisions[mid]
            if not stamps or (None not in stamps and stamps == {utc_microseconds(row.get("updated_at"))}):
                authorized.add(mid)
        return authorized
    except Exception:
        logger.warning("Could not verify learning memory permissions; excluding memory vectors")
        return set()


def is_memory_metadata_authorized(metadata: dict, authorized_ids: set[str]) -> bool:
    return (metadata.get("content_type") != "learning_memory"
            or str(metadata.get("memory_id") or "").strip() in authorized_ids)


def get_authorized_handwritten_card_ids(client, device_uuid: str) -> set[str]:
    try:
        rows = (
            client.table("handwritten_index_cards")
            .select("id")
            .eq("device_uuid", device_uuid)
            .eq("confirmed", True)
            .eq("allow_rag_index", True)
            .execute()
            .data
            or []
        )
        return {str(row.get("id") or "").strip() for row in rows if str(row.get("id") or "").strip()}
    except Exception:
        logger.warning("Could not verify handwritten card permissions; excluding card vectors")
        return set()


def is_handwritten_card_metadata_authorized(metadata: dict, authorized_ids: set[str]) -> bool:
    return (metadata.get("content_type") != "handwritten_index_card"
            or str(metadata.get("card_id") or "").strip() in authorized_ids)


def memory_vector_id(memory_id: str) -> str:
    return f"learning_memory_{memory_id}"


def _label(row: dict, key: str) -> str:
    value = (row.get("source_provenance") or {}).get(key)
    return value.strip() if isinstance(value, str) else ""


def _term_pair(row: dict) -> str:
    return f"{row['term_left'].strip()} = {row['term_right'].strip()}"


def build_memory_index_text(row: dict) -> str:
    content = (row.get("content") or "").strip()
    if row["memory_type"] == "confirmed_term":
        domain = (row.get("domain") or "").strip()
        parts = [f"术语对应：{_term_pair(row)}", f"领域：{domain}" if domain else "", content]
    else:
        parts = [content, _label(row, "fileName"), _label(row, "section")]
    return "\n".join(filter(None, parts))


def embed_memory(text: str) -> list[float]:
    embeddings = embed_texts([text])
    if not embeddings or len(embeddings) != 1 or not embeddings[0]:
        raise ValueError("Missing memory embedding")
    return embeddings[0]


def upsert_learning_memory_vector(*, row: dict, text: str, embedding: list[float], write_id: str) -> None:
    memory_id = str(row["id"])
    title = _term_pair(row) if row["memory_type"] == "confirmed_term" else _label(row, "fileName")
    get_or_create_collection().upsert(
        ids=[memory_vector_id(memory_id)], documents=[text], embeddings=[embedding],
        metadatas=[{
            "device_uuid": row["device_uuid"], "memory_id": memory_id,
            "memory_write_id": write_id, "memory_updated_at": str(row.get("updated_at") or ""),
            "doc_id": str(row.get("source_doc_id") or "").strip() or f"memory:{memory_id}",
            "memory_type": row["memory_type"], "source_origin": row["source_origin"],
            "content_type": "learning_memory", "chunk_strategy": "atomic_memory",
            "section_title": title[:256] or "独立学习记忆", "section_depth": 1,
            "stable_paragraph_id": (row.get("source_anchor_id") or "").strip() or f"mem-{memory_id}",
            "chunk_char_count": len(text), "parse_status": "ready", "quality_status": "ready",
            "rag_status": "ready",
        }],
    )
    _invalidate_cache(row["device_uuid"])


def delete_learning_memory_vector(*, device_uuid: str, memory_id: str, write_id: str | None = None) -> bool:
    if not (device_uuid or "").strip() or not (memory_id or "").strip():
        return False
    conditions = [{"device_uuid": device_uuid}, {"memory_id": memory_id}]
    if write_id:
        conditions.append({"memory_write_id": write_id})
    try:
        get_or_create_collection().delete(where={"$and": conditions})
    except Exception:
        logger.warning("Could not remove learning memory vector: memory_id=%s", memory_id)
        return False
    finally:
        _invalidate_cache(device_uuid)
    return True
