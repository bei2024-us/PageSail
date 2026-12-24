"""Atomic vectors for confirmed, explicitly authorized learning memories."""

import logging

from app.api.v1.rag import clear_inline_rag_cache
from app.services.vectorizer_service import embed_texts
from app.utils.chroma_client import get_or_create_collection

logger = logging.getLogger(__name__)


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
            "memory_write_id": write_id,
            "doc_id": str(row.get("source_doc_id") or "").strip() or f"memory:{memory_id}",
            "memory_type": row["memory_type"], "source_origin": row["source_origin"],
            "content_type": "learning_memory", "chunk_strategy": "atomic_memory",
            "section_title": title[:256] or "独立学习记忆", "section_depth": 1,
            "stable_paragraph_id": (row.get("source_anchor_id") or "").strip() or f"mem-{memory_id}",
            "chunk_char_count": len(text), "parse_status": "ready", "quality_status": "ready",
            "rag_status": "ready",
        }],
    )
    clear_inline_rag_cache(device_uuid=row["device_uuid"])


def delete_learning_memory_vector(*, device_uuid: str, memory_id: str, write_id: str | None = None) -> bool:
    try:
        collection = get_or_create_collection()
        if write_id:
            collection.delete(where={"$and": [
                {"device_uuid": device_uuid}, {"memory_id": memory_id}, {"memory_write_id": write_id},
            ]})
        else:
            collection.delete(ids=[memory_vector_id(memory_id)])
    except Exception:
        logger.warning("Could not remove learning memory vector: memory_id=%s", memory_id)
        return False
    finally:
        clear_inline_rag_cache(device_uuid=device_uuid)
    return True
