"""Atomic handwritten notes and non-persistent draft helpers."""

from collections.abc import Sequence
import json
import logging
import re

from app.core.byok import sanitize_secret_text
from app.services.rag_cache import clear_inline_rag_cache
from app.services.vectorizer_service import embed_texts
from app.utils.chroma_client import get_or_create_collection

logger = logging.getLogger(__name__)


def normalize_keywords(keywords: Sequence[str]) -> list[str]:
    result = []
    seen = set()
    for value in keywords:
        word = value.strip()[:64].rstrip()
        if word and word.casefold() not in seen:
            seen.add(word.casefold())
            result.append(word)
            if len(result) == 12:
                break
    return result


def card_vector_id(card_id: str) -> str:
    return f"handwritten_card_{card_id}"


def build_card_index_text(title: str, keywords: Sequence[str], summary: str) -> str:
    words = "、".join(normalize_keywords(keywords))
    return "\n".join(filter(None, [title.strip(), f"关键词：{words}" if words else "", summary.strip()]))


def embed_card(text: str) -> list[float]:
    embeddings = embed_texts([text])
    if len(embeddings) != 1 or not embeddings[0]:
        raise ValueError("Missing card embedding")
    return embeddings[0]


def upsert_handwritten_card_vector(
    *, device_uuid: str, doc_id: str, card_id: str, title: str,
    text: str, embedding: list[float], source_origin: str, write_id: str | None = None,
) -> None:
    get_or_create_collection().upsert(
        ids=[card_vector_id(card_id)], embeddings=[embedding], documents=[text],
        metadatas=[{
            **({"write_id": write_id} if write_id is not None else {}),
            "device_uuid": device_uuid, "doc_id": doc_id, "card_id": card_id,
            "source_origin": source_origin, "content_type": "handwritten_index_card",
            "chunk_strategy": "atomic_note", "section_title": title, "section_depth": 1,
            "stable_paragraph_id": f"hwc-{card_id}", "chunk_char_count": len(text),
            "parse_status": "ready", "quality_status": "ready", "rag_status": "ready",
        }],
    )
    clear_inline_rag_cache(device_uuid=device_uuid)


def delete_handwritten_card_vector(*, device_uuid: str, card_id: str, write_id: str | None = None) -> bool:
    try:
        collection = get_or_create_collection()
        if write_id is not None:
            collection.delete(where={"$and": [
                {"device_uuid": device_uuid}, {"card_id": card_id}, {"write_id": write_id},
            ]})
        else:
            collection.delete(ids=[card_vector_id(card_id)])
    except Exception:
        logger.warning("Could not remove handwritten card vector: card_id=%s", card_id)
        return False
    finally:
        clear_inline_rag_cache(device_uuid=device_uuid)
    return True


def build_offline_card_draft(*, doc_title: str, raw_content: str, hint: str | None) -> tuple[str, list[str], str]:
    title = doc_title.strip()[:200] or "手写笔记"
    summary = " ".join(((hint or "").strip() or raw_content or title).split())[:300]
    tokens = re.findall(r"[一-鿿]{2,8}|[a-zA-Z0-9][a-zA-Z0-9_-]+", f"{summary} {title}")
    return title, normalize_keywords(tokens)[:5], summary


def _sanitize_decoded(value, secret: str | None):
    if isinstance(value, str):
        return sanitize_secret_text(value, secret)
    if isinstance(value, list):
        return [_sanitize_decoded(item, secret) for item in value]
    if isinstance(value, dict):
        return {key: _sanitize_decoded(item, secret) for key, item in value.items()}
    return value


def parse_ai_draft_json(
    text: str, *, fallback_title: str, fallback_summary: str, api_key: str | None = None,
) -> tuple[str, list[str], str]:
    fallback = build_offline_card_draft(doc_title=fallback_title, raw_content=fallback_summary, hint=None)
    cleaned = re.sub(r"^```(?:json)?\s*|\s*```$", "", text.strip(), flags=re.I)
    try:
        data = json.loads(cleaned)
    except (ValueError, RecursionError):
        return fallback
    if not isinstance(data, dict):
        return fallback
    data = _sanitize_decoded(data, api_key)
    title, words, summary = (data.get(key) for key in ("title", "keywords", "summary"))
    if not isinstance(title, str) or not isinstance(summary, str) or not isinstance(words, list):
        return fallback
    return (
        title.strip()[:200] or fallback[0],
        normalize_keywords(words)[:5],
        summary.strip()[:2000] or fallback[2],
    )
