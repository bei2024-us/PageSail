"""In-process inline RAG response cache with generation-based invalidation."""

from __future__ import annotations

from collections import OrderedDict
from collections.abc import Callable
import hashlib
import json
import threading
import time

from app.core.config import settings
from app.core.db import get_supabase_client
from app.core.scoped_db import scoped_client
from app.schemas.rag import RagInlineResponse
from app.services.memory_rag_service import (
    authorized_memory_ids_for_metadatas,
    get_authorized_handwritten_card_ids,
    is_handwritten_card_metadata_authorized,
    is_memory_metadata_authorized,
)

_NON_DOCUMENT_TYPES = ("learning_memory", "handwritten_index_card")
_inline_cache: OrderedDict[tuple, tuple[float, RagInlineResponse, list[dict]]] = OrderedDict()
_cache_lock = threading.Lock()
_MAX_DEVICE_GENERATIONS = 2048
_device_cache_generations = OrderedDict[str, int]()
_global_cache_generation = 0


def _cache_generation_locked(device_uuid: str) -> tuple[int, int]:
    global _global_cache_generation
    generation = _device_cache_generations.setdefault(device_uuid, 0)
    _device_cache_generations.move_to_end(device_uuid)
    if len(_device_cache_generations) > _MAX_DEVICE_GENERATIONS:
        _device_cache_generations.popitem(last=False)
        # Reject in-flight writes even if the evicted counter later starts over.
        _global_cache_generation += 1
    return _global_cache_generation, generation


def _capture_cache_generation(device_uuid: str) -> tuple[int, int]:
    with _cache_lock:
        return _cache_generation_locked(device_uuid)


def clear_inline_rag_cache(device_uuid: str | None = None) -> int:
    """Invalidate one device or all devices in this process."""
    global _global_cache_generation
    with _cache_lock:
        # Even an empty cache can have in-flight misses.
        if device_uuid is None:
            _global_cache_generation += 1
            _device_cache_generations.clear()
        else:
            _, generation = _cache_generation_locked(device_uuid)
            _device_cache_generations[device_uuid] = generation + 1
        keys = [key for key in _inline_cache if device_uuid is None or key[0] == device_uuid]
        for key in keys:
            del _inline_cache[key]
        return len(keys)


def _inline_cache_key(
    device_uuid: str,
    query: str,
    top_k: int,
    exclude_doc_id: str,
    scope: list[str] | None,
    collection_name: str,
) -> tuple | None:
    if (
        not settings.rag_query_cache_enabled
        or settings.rag_query_cache_ttl_sec <= 0
        or settings.rag_query_cache_max_entries <= 0
    ):
        return None
    scope_hash = "__all__" if scope is None else hashlib.sha256(json.dumps(scope).encode()).hexdigest()
    return (
        device_uuid,
        hashlib.sha256(query.encode()).hexdigest(),
        top_k,
        exclude_doc_id,
        scope_hash,
        collection_name,
        settings.embedding_provider,
        settings.qwen_embedding_model,
        settings.rag_rerank_enabled,
        settings.qwen_rerank_model if settings.rag_rerank_enabled else None,
        settings.rag_rerank_top_n,
        settings.rag_rerank_score_gap_threshold,
        settings.rag_min_embedding_score,
        settings.rag_min_rerank_score,
        settings.rag_max_per_doc,
        settings.rag_hybrid_lexical_enabled,
        settings.rag_hybrid_rrf_k,
        settings.rag_hybrid_lexical_weight,
        settings.rag_hybrid_min_lexical_score,
        settings.rag_hybrid_max_lexical_candidates,
    )


def _cached_response(
    key: tuple,
    started_at: float,
    *,
    get_authorized_ready_doc_ids: Callable[[str, set[str]], set[str]],
    get_supabase_client_fn: Callable[[], object] = get_supabase_client,
    authorized_memory_ids_fn: Callable[[str, list[dict]], set[str]] = authorized_memory_ids_for_metadatas,
    get_authorized_handwritten_card_ids_fn: Callable[[object, str], set[str]] = get_authorized_handwritten_card_ids,
    time_module=time,
) -> RagInlineResponse | None:
    with _cache_lock:
        entry = _inline_cache.get(key)
        if entry is None:
            return None
        expires_at, response, metadatas = entry
        if time_module.monotonic() >= expires_at:
            del _inline_cache[key]
            return None
        _inline_cache.move_to_end(key)
    # Another worker may have tombstoned a document without clearing this process's cache.
    doc_ids = {hit.doc_id for hit in response.hits if hit.content_type not in _NON_DOCUMENT_TYPES}
    if doc_ids and not doc_ids.issubset(get_authorized_ready_doc_ids(key[0], doc_ids)):
        return None
    if metadatas:
        authorized = authorized_memory_ids_fn(key[0], metadatas)
        cards = (
            get_authorized_handwritten_card_ids_fn(scoped_client(get_supabase_client_fn(), key[0]), key[0])
            if any(
                isinstance(meta, dict) and meta.get("content_type") == "handwritten_index_card"
                for meta in metadatas
            )
            else set()
        )
        if not all(
            is_memory_metadata_authorized(meta, authorized)
            and is_handwritten_card_metadata_authorized(meta, cards)
            for meta in metadatas
        ):
            return None
    cached = response.model_copy(deep=True)
    if cached.trace is not None:
        cached.trace.cache_hit = True
        cached.trace.latency_ms = max(0, round((time_module.perf_counter() - started_at) * 1000))
    return cached


def _cache_response(
    key: tuple,
    response: RagInlineResponse,
    *,
    device_uuid: str,
    expected_generation: tuple[int, int],
    metadatas: list[dict],
    time_module=time,
) -> None:
    snapshot = response.model_copy(deep=True)
    with _cache_lock:
        if _cache_generation_locked(device_uuid) != expected_generation:
            return
        now = time_module.monotonic()
        for old_key, (expiry, _, _) in list(_inline_cache.items()):
            if expiry <= now:
                del _inline_cache[old_key]
        _inline_cache[key] = (now + settings.rag_query_cache_ttl_sec, snapshot, metadatas)
        _inline_cache.move_to_end(key)
        while len(_inline_cache) > settings.rag_query_cache_max_entries:
            _inline_cache.popitem(last=False)
