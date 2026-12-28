"""Quest 4.1 inline RAG retrieval API and Quest 9.3 vector sync APIs."""

from collections import OrderedDict
from dataclasses import dataclass
import hashlib
import json
import logging
import math
import re
import threading
import time

import anyio
from fastapi import APIRouter, Depends, HTTPException

from app.core.deps import get_device_uuid
from app.core.db import get_supabase_client
from app.core.errors import internal_error
from app.core.rate_limit import enforce_paid_rate_limit
from app.core.scoped_db import scoped_client
from app.schemas.rag import (
    RagInlineHit,
    RagInlineRequest,
    RagInlineResponse,
    RagRetrievalTrace,
    VectorChunkItem,
    VectorSyncDeltaRequest,
    VectorSyncDeltaResponse,
    VectorSyncPullResponse,
    VectorSyncStatusResponse,
)
from app.services.hybrid_rag_service import (
    fetch_lexical_chunk_rows, fuse_ranked_candidates_rrf, score_bm25_documents,
)
from app.services.memory_rag_service import (
    authorized_memory_ids_for_metadatas, get_authorized_handwritten_card_ids,
    is_handwritten_card_metadata_authorized, is_memory_metadata_authorized,
)
from app.services.rerank_service import rerank_texts
from app.services.vectorizer_service import embed_texts
from app.utils.chroma_client import get_active_collection_name, get_collection_space, get_or_create_collection
from app.core.config import settings

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/v1/rag", tags=["RAG"])

_VECTOR_SYNC_VERSION_DIGEST_CHARS = 24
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
    device_uuid: str, query: str, top_k: int, exclude_doc_id: str,
    scope: list[str] | None, collection_name: str,
) -> tuple | None:
    if (
        not settings.rag_query_cache_enabled
        or settings.rag_query_cache_ttl_sec <= 0
        or settings.rag_query_cache_max_entries <= 0
    ):
        return None
    scope_hash = "__all__" if scope is None else hashlib.sha256(json.dumps(scope).encode()).hexdigest()
    return (
        device_uuid, hashlib.sha256(query.encode()).hexdigest(), top_k, exclude_doc_id,
        scope_hash, collection_name, settings.embedding_provider, settings.qwen_embedding_model,
        settings.rag_rerank_enabled, settings.qwen_rerank_model if settings.rag_rerank_enabled else None,
        settings.rag_rerank_top_n, settings.rag_rerank_score_gap_threshold,
        settings.rag_min_embedding_score, settings.rag_min_rerank_score, settings.rag_max_per_doc,
        settings.rag_hybrid_lexical_enabled, settings.rag_hybrid_rrf_k, settings.rag_hybrid_lexical_weight,
        settings.rag_hybrid_min_lexical_score, settings.rag_hybrid_max_lexical_candidates,
    )


def _cached_response(key: tuple, started_at: float) -> RagInlineResponse | None:
    with _cache_lock:
        entry = _inline_cache.get(key)
        if entry is None:
            return None
        expires_at, response, metadatas = entry
        if time.monotonic() >= expires_at:
            del _inline_cache[key]
            return None
        _inline_cache.move_to_end(key)
    # Another worker may have tombstoned a document without clearing this process's cache.
    doc_ids = {hit.doc_id for hit in response.hits if hit.content_type not in _NON_DOCUMENT_TYPES}
    if doc_ids and not doc_ids.issubset(get_authorized_ready_doc_ids(key[0], doc_ids)):
        return None
    if metadatas:
        authorized = authorized_memory_ids_for_metadatas(key[0], metadatas)
        cards = get_authorized_handwritten_card_ids(scoped_client(get_supabase_client(), key[0]), key[0]) if any(
            isinstance(meta, dict) and meta.get("content_type") == "handwritten_index_card"
            for meta in metadatas
        ) else set()
        if not all(
            is_memory_metadata_authorized(meta, authorized)
            and is_handwritten_card_metadata_authorized(meta, cards)
            for meta in metadatas
        ):
            return None
    cached = response.model_copy(deep=True)
    if cached.trace is not None:
        cached.trace.cache_hit = True
        cached.trace.latency_ms = max(0, round((time.perf_counter() - started_at) * 1000))
    return cached


def _cache_response(
    key: tuple, response: RagInlineResponse, *, device_uuid: str, expected_generation: tuple[int, int],
    metadatas: list[dict],
) -> None:
    snapshot = response.model_copy(deep=True)
    with _cache_lock:
        if _cache_generation_locked(device_uuid) != expected_generation:
            return
        now = time.monotonic()
        for old_key, (expiry, _, _) in list(_inline_cache.items()):
            if expiry <= now:
                del _inline_cache[old_key]
        _inline_cache[key] = (now + settings.rag_query_cache_ttl_sec, snapshot, metadatas)
        _inline_cache.move_to_end(key)
        while len(_inline_cache) > settings.rag_query_cache_max_entries:
            _inline_cache.popitem(last=False)


@dataclass
class RagCandidate:
    doc_id: str
    chunk_id: str
    content: str
    embedding_score: float
    section_title: str | None
    content_type: str | None
    rerank_score: float | None = None
    chunk_strategy: str | None = None
    parent_chunk_id: str | None = None
    stable_paragraph_id: str | None = None
    page_index: int | None = None
    source_origin: str | None = None
    lexical_score: float | None = None
    rrf_score: float | None = None
    retrieval_channel: str = "vector"


def _normalize_vector_metadata(metadata: object) -> dict:
    if not isinstance(metadata, dict):
        return {}
    return {str(key): value for key, value in metadata.items()}


def _build_vector_sync_version(
    *,
    collection_name: str,
    ids: list[object],
    documents: list[object],
    metadatas: list[object],
) -> str:
    rows = []
    for idx, vector_id in enumerate(ids):
        rows.append(
            (
                str(vector_id),
                str(documents[idx] if idx < len(documents) else ""),
                _normalize_vector_metadata(metadatas[idx] if idx < len(metadatas) else {}),
            )
        )

    digest = hashlib.sha256()
    for vector_id, document, metadata in sorted(rows, key=lambda item: item[0]):
        metadata_json = json.dumps(metadata, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
        digest.update(vector_id.encode("utf-8"))
        digest.update(b"\0")
        digest.update(document.encode("utf-8"))
        digest.update(b"\0")
        digest.update(metadata_json.encode("utf-8"))
        digest.update(b"\n")
    version_hash = digest.hexdigest()[:_VECTOR_SYNC_VERSION_DIGEST_CHARS]
    return f"{collection_name}:{len(rows)}:{version_hash}"


def _sanitize_upstream_diagnostic(raw: str, *, fallback: str = "upstream_error") -> str:
    text = str(raw or "").strip()
    if not text:
        return fallback
    # Strip URL query strings (which may carry signed tokens) and cap length.
    text = re.sub(r"(https?://[^\s?'\"<>]+)\?[^\s'\"<>]+", r"\1?[redacted]", text)
    text = re.sub(r"(?i)(bearer\s+)[A-Za-z0-9._~+/=-]+", r"\1[redacted]", text)
    text = re.sub(r"(?i)(api[_-]?key|token|secret|signature)=([^&\s'\"]+)", r"\1=[redacted]", text)
    return text[:200] or fallback


def _fetch_device_vector_snapshot(collection, device_uuid: str) -> tuple[list, list, list]:
    result = collection.get(
        where={"$and": [{"device_uuid": device_uuid}, {"rag_status": "ready"}]},
        include=["documents", "metadatas"],
    )
    ids = list(result.get("ids") or [])
    documents = list(result.get("documents") or [])
    metadatas = list(result.get("metadatas") or [])
    deleting_doc_ids: set[str] = set()
    doc_ids = sorted({
        str(meta.get("doc_id"))
        for meta in metadatas
        if isinstance(meta, dict)
        and meta.get("doc_id")
        and meta.get("content_type") not in ("learning_memory", "handwritten_index_card")
    })
    if doc_ids:
        try:
            doc_rows = (
                scoped_client(get_supabase_client(), device_uuid)
                .table("documents")
                .select("id, parse_status")
                .in_("id", doc_ids)
                .execute()
                .data
                or []
            )
            deleting_doc_ids = {
                str(row.get("id")) for row in doc_rows if row.get("parse_status") == "deleting"
            }
        except Exception:
            # Keep offline Chroma-only snapshots usable when DB is unavailable;
            # live deletions are filtered whenever Supabase responds.
            pass
    # Status and delta must hash the same authorized snapshot, even if Chroma deletion failed.
    authorized = authorized_memory_ids_for_metadatas(device_uuid, metadatas)
    cards = (
        get_authorized_handwritten_card_ids(scoped_client(get_supabase_client(), device_uuid), device_uuid)
        if any(isinstance(meta, dict) and meta.get("content_type") == "handwritten_index_card" for meta in metadatas)
        else set()
    )
    excluded = {i for i, meta in enumerate(metadatas)
                if isinstance(meta, dict) and (
                    (meta.get("content_type") not in ("learning_memory", "handwritten_index_card")
                     and str(meta.get("doc_id") or "") in deleting_doc_ids)
                    or not is_memory_metadata_authorized(meta, authorized)
                    or not is_handwritten_card_metadata_authorized(meta, cards)
                )}
    if excluded:
        ids = [v for i, v in enumerate(ids) if i not in excluded]
        documents = [v for i, v in enumerate(documents) if i not in excluded]
        metadatas = [v for i, v in enumerate(metadatas) if i not in excluded]
    return ids, documents, metadatas


def _build_vector_sync_status_from_snapshot(
    device_uuid: str,
    ids: list,
    documents: list,
    metadatas: list,
) -> VectorSyncStatusResponse:
    device_vector_count = len(ids)
    collection_name = get_active_collection_name()
    server_version = _build_vector_sync_version(
        collection_name=collection_name,
        ids=ids,
        documents=documents,
        metadatas=metadatas,
    )
    return VectorSyncStatusResponse(
        device_uuid=device_uuid,
        server_version=server_version,
        total_vectors=device_vector_count,
        collection_name=collection_name,
    )


def _build_vector_sync_status(device_uuid: str) -> VectorSyncStatusResponse:
    collection = get_or_create_collection()
    ids, documents, metadatas = _fetch_device_vector_snapshot(collection, device_uuid)
    return _build_vector_sync_status_from_snapshot(device_uuid, ids, documents, metadatas)


def _build_trace(
    *,
    started_at: float,
    collection_name: str,
    scope_applied: bool,
    space: str | None = None,
    requested_top_k: int,
    candidate_count: int,
    returned_count: int,
    rerank_applied: bool,
    rerank_error: str | None,
    degraded_note: str | None = None,
    lexical_candidate_count: int = 0,
) -> RagRetrievalTrace:
    return RagRetrievalTrace(
        embedding_provider=settings.embedding_provider,
        embedding_model=settings.qwen_embedding_model,
        collection_name=collection_name,
        collection_version=f"{collection_name}:{space}" if space else collection_name,
        scope_applied=scope_applied,
        requested_top_k=requested_top_k,
        candidate_count=candidate_count,
        returned_count=returned_count,
        rerank_enabled=settings.rag_rerank_enabled,
        rerank_applied=rerank_applied,
        rerank_model=settings.qwen_rerank_model if settings.rag_rerank_enabled else None,
        rerank_error=rerank_error,
        degraded_note=degraded_note,
        hybrid_lexical_applied=lexical_candidate_count > 0,
        lexical_candidate_count=lexical_candidate_count,
        fusion_method="rrf" if lexical_candidate_count else "vector_only",
        latency_ms=max(0, round((time.perf_counter() - started_at) * 1000)),
    )


def _candidate_to_hit(candidate: RagCandidate) -> RagInlineHit:
    score = candidate.rerank_score
    if score is None:
        score = candidate.embedding_score
        if candidate.retrieval_channel != "vector":
            score = max(score, candidate.lexical_score or 0.0)
    return RagInlineHit(
        doc_id=candidate.doc_id,
        chunk_id=candidate.chunk_id,
        content=candidate.content,
        score=score,
        embedding_score=candidate.embedding_score,
        lexical_score=candidate.lexical_score,
        rrf_score=candidate.rrf_score,
        retrieval_channel=candidate.retrieval_channel,
        rerank_score=candidate.rerank_score,
        section_title=candidate.section_title,
        content_type=candidate.content_type,
        source_origin=candidate.source_origin,
        chunk_strategy=candidate.chunk_strategy,
        parent_chunk_id=candidate.parent_chunk_id,
        stable_paragraph_id=candidate.stable_paragraph_id,
        page_index=candidate.page_index,
    )


def _metadata_text(metadata: dict, key: str) -> str | None:
    value = metadata.get(key)
    if value is None:
        return None
    text = str(value).strip()
    return text or None


def _metadata_int(metadata: dict, key: str) -> int | None:
    value = metadata.get(key)
    return value if isinstance(value, int) and not isinstance(value, bool) and value >= 0 else None


def _anchor_metadata(metadata: dict) -> dict:
    return {
        "chunk_strategy": _metadata_text(metadata, "chunk_strategy"),
        "parent_chunk_id": _metadata_text(metadata, "parent_chunk_id"),
        "stable_paragraph_id": _metadata_text(metadata, "stable_paragraph_id"),
        "page_index": _metadata_int(metadata, "page_index"),
    }


def get_authorized_ready_doc_ids(device_uuid: str, doc_ids: set[str]) -> set[str]:
    if not doc_ids:
        return set()
    try:
        result = (
            scoped_client(get_supabase_client(), device_uuid)
            .table("documents")
            .select("id")
            .in_("id", sorted(doc_ids))
            .eq("parse_status", "ready")
            .execute()
        )
        return {str(row["id"]) for row in (result.data or []) if row.get("id")}
    except Exception:
        logger.warning("Could not verify ready documents; excluding document vectors")
        return set()


def _distance_to_similarity(raw_distance: object, *, space: str | None = None) -> float | None:
    if isinstance(raw_distance, bool) or not isinstance(raw_distance, (float, int)):
        return None
    try:
        distance = float(raw_distance)
    except OverflowError:
        return None
    if not math.isfinite(distance):
        return None
    # Legacy L2 and unknown spaces historically use the same clipped score as cosine.
    return max(0.0, min(1.0, 1.0 - distance))


def _authorized_candidate_pool(
    *, dense_rows: tuple[list, list, list], distances: list, lexical_rows: tuple[list, list, list],
    device_uuid: str, allowed_doc_ids: set[str] | None, exclude_doc_id: str, space: str | None,
) -> tuple[dict[str, RagCandidate], list[dict], bool]:
    # Verify both channels in one snapshot so conflicting memory revisions fail closed.
    metas = [*dense_rows[2], *lexical_rows[2]]
    authorized = authorized_memory_ids_for_metadatas(device_uuid, metas)
    cards = (
        get_authorized_handwritten_card_ids(scoped_client(get_supabase_client(), device_uuid), device_uuid)
        if any(isinstance(m, dict) and m.get("content_type") == "handwritten_index_card" for m in metas)
        else set()
    )
    pool = {}
    protected = []
    rejected = set()
    auth_rejected = False
    document_ids = {
        meta["doc_id"] for meta in metas
        if isinstance(meta, dict) and meta.get("content_type") not in _NON_DOCUMENT_TYPES
        and isinstance(meta.get("doc_id"), str) and meta["doc_id"]
    }
    ready_doc_ids = get_authorized_ready_doc_ids(device_uuid, document_ids)
    for channel, rows in (("vector", dense_rows), ("lexical", lexical_rows)):
        for idx, (cid, content, meta) in enumerate(zip(*rows)):
            if not isinstance(cid, str) or not cid or cid in rejected:
                continue
            if not isinstance(meta, dict):
                meta = {}
            doc_id = meta.get("doc_id")
            is_document = meta.get("content_type") not in _NON_DOCUMENT_TYPES
            if not (is_memory_metadata_authorized(meta, authorized)
                    and is_handwritten_card_metadata_authorized(meta, cards)
                    and (not is_document or (isinstance(doc_id, str) and doc_id in ready_doc_ids))):
                auth_rejected = True
                rejected.add(cid)
            elif (meta.get("device_uuid") != device_uuid or meta.get("rag_status") != "ready"
                  or not isinstance(doc_id, str) or not doc_id or doc_id == exclude_doc_id
                  or (allowed_doc_ids is not None and doc_id not in allowed_doc_ids)):
                rejected.add(cid)
            if cid in rejected:
                pool.pop(cid, None)
                continue
            if cid in pool or not isinstance(content, str):
                continue
            score = 0.0
            if channel == "vector":
                score = _distance_to_similarity(distances[idx] if idx < len(distances) else None, space=space)
                if score is None:
                    continue
            if not is_document:
                protected.append(meta.copy())
            pool[cid] = RagCandidate(
                doc_id=doc_id, chunk_id=cid, content=content, embedding_score=score,
                section_title=_metadata_text(meta, "section_title"), content_type=_metadata_text(meta, "content_type"),
                source_origin=_metadata_text(meta, "source_origin"), retrieval_channel=channel, **_anchor_metadata(meta),
            )
    return pool, protected, auth_rejected


def _rank_candidate_pool(
    query: str, pool: dict[str, RagCandidate], *, capacity: int,
) -> tuple[list[RagCandidate], int]:
    vector_ids = [cid for cid, c in pool.items() if c.retrieval_channel == "vector"]
    if not settings.rag_hybrid_lexical_enabled:
        return [pool[cid] for cid in vector_ids], 0
    scores = score_bm25_documents(query, [(cid, c.section_title or "", c.content) for cid, c in pool.items()])
    lexical_ids = sorted((cid for cid in scores if scores[cid] > 0), key=scores.get, reverse=True)
    if not lexical_ids:
        return [pool[cid] for cid in vector_ids], 0
    order, rrf, channels = fuse_ranked_candidates_rrf(
        vector_ids, lexical_ids, k=settings.rag_hybrid_rrf_k, lexical_weight=settings.rag_hybrid_lexical_weight,
    )
    candidates = []
    for cid in order[:capacity]:
        candidate = pool[cid]
        candidate.lexical_score = scores[cid] or None
        candidate.rrf_score = rrf[cid]
        candidate.retrieval_channel = channels[cid]
        candidates.append(candidate)
    return candidates, len(lexical_ids)


def _should_apply_rerank(
    candidates: list[RagCandidate], *, requested_top_k: int, rerank_enabled: bool,
    score_gap_threshold: float,
) -> bool:
    if not rerank_enabled:
        return False
    if any(c.retrieval_channel == "lexical" for c in candidates):
        return True
    if len(candidates) <= 1:
        return False
    if score_gap_threshold <= 0 or len(candidates) > requested_top_k:
        return True
    scores = sorted((c.embedding_score for c in candidates), reverse=True)
    return scores[0] - scores[1] <= score_gap_threshold


def _select_eligible_candidates(
    ranked: list[RagCandidate], min_score: float, *, rerank_applied: bool = False,
    min_rerank_score: float | None = None,
) -> tuple[list[RagCandidate], str | None]:
    if rerank_applied:
        if min_rerank_score is None:
            min_rerank_score = settings.rag_min_rerank_score
        eligible = [
            candidate for candidate in ranked
            if candidate.rerank_score is not None and candidate.rerank_score >= min_rerank_score
        ]
        return eligible, None if eligible else f"no_candidate_above_min_rerank_score({min_rerank_score:.2f})"
    eligible = [
        candidate for candidate in ranked
        if candidate.embedding_score >= min_score
        or (candidate.lexical_score is not None and candidate.lexical_score >= settings.rag_hybrid_min_lexical_score)
    ]
    note = None if eligible else f"no_candidate_above_min_score({min_score:.2f})"
    return eligible, note


@router.post("/inline", response_model=RagInlineResponse, dependencies=[Depends(enforce_paid_rate_limit)])
async def inline_rag_retrieve(
    payload: RagInlineRequest,
    device_uuid: str = Depends(get_device_uuid),
) -> RagInlineResponse:
    """Retrieve top-k related chunks for current reading text within device sandbox."""
    return await anyio.to_thread.run_sync(_inline_rag_retrieve_sync, payload, device_uuid)


def _inline_rag_retrieve_sync(payload: RagInlineRequest, device_uuid: str) -> RagInlineResponse:
    started_at = time.perf_counter()
    try:
        query = payload.current_text.strip()
        requested_top_k = payload.top_k
        collection_name = get_active_collection_name()
        exclude_doc_id = (payload.exclude_doc_id or "").strip()
        scope_applied = payload.scope_doc_ids is not None
        allowed_doc_ids = None
        normalized_scope = None
        if payload.scope_doc_ids is not None:
            allowed_doc_ids = {doc.strip() for doc in payload.scope_doc_ids} - {"", exclude_doc_id}
            normalized_scope = sorted(allowed_doc_ids)
        if normalized_scope == [] or not query:
            return RagInlineResponse(
                hits=[],
                trace=_build_trace(
                    started_at=started_at,
                    collection_name=collection_name,
                    scope_applied=scope_applied,
                    degraded_note="empty_scope" if normalized_scope == [] else None,
                    requested_top_k=payload.top_k,
                    candidate_count=0,
                    returned_count=0,
                    rerank_applied=False,
                    rerank_error=None,
                ),
            )

        cache_key = _inline_cache_key(
            device_uuid, query, requested_top_k, exclude_doc_id, normalized_scope, collection_name
        )
        if cache_key is not None:
            cached = _cached_response(cache_key, started_at)
            if cached is not None:
                return cached
            generation = _capture_cache_generation(device_uuid)

        query_embedding = embed_texts([query])[0]
        # Pull extra candidates so we can safely filter out current reading doc.
        query_top_k = min(max(requested_top_k * 6, requested_top_k + 8), 30)
        collection = get_or_create_collection()
        collection_space = get_collection_space(collection)
        query_conditions: list[dict] = [{"device_uuid": device_uuid}, {"rag_status": "ready"}]
        if normalized_scope is not None:
            query_conditions.append({"doc_id": {"$in": normalized_scope}})
        elif exclude_doc_id:
            query_conditions.append({"doc_id": {"$ne": exclude_doc_id}})
        query_filter = {"$and": query_conditions}
        result = collection.query(
            query_embeddings=[query_embedding],
            n_results=query_top_k,
            where=query_filter,
            include=["documents", "metadatas", "distances"],
        )

        ids_nested = result.get("ids") or [[]]
        docs_nested = result.get("documents") or [[]]
        metas_nested = result.get("metadatas") or [[]]
        distances_nested = result.get("distances") or [[]]

        ids = ids_nested[0] if ids_nested else []
        docs = docs_nested[0] if docs_nested else []
        metas = metas_nested[0] if metas_nested else []
        distances = distances_nested[0] or []

        lexical_rows = ([], [], [])
        if settings.rag_hybrid_lexical_enabled:
            lexical_rows = fetch_lexical_chunk_rows(
                collection, where=query_filter, query=query, limit=settings.rag_hybrid_max_lexical_candidates,
            )
        pool, candidate_metadatas, auth_rejected = _authorized_candidate_pool(
            dense_rows=(ids, docs, metas), distances=distances, lexical_rows=lexical_rows,
            device_uuid=device_uuid, allowed_doc_ids=allowed_doc_ids, exclude_doc_id=exclude_doc_id,
            space=collection_space,
        )
        if auth_rejected:
            cache_key = None
        candidates, lexical_count = _rank_candidate_pool(
            query, pool, capacity=max(query_top_k, settings.rag_rerank_top_n * 2),
        )

        rerank_applied = False
        rerank_error = None
        ranked_candidates = candidates
        if _should_apply_rerank(
            candidates,
            requested_top_k=requested_top_k,
            rerank_enabled=settings.rag_rerank_enabled,
            score_gap_threshold=settings.rag_rerank_score_gap_threshold,
        ):
            try:
                rerank_top_n = min(max(settings.rag_rerank_top_n, requested_top_k), len(candidates))
                rerank_results = rerank_texts(
                    query=query,
                    documents=[candidate.content[:1600] for candidate in candidates],
                    top_n=rerank_top_n,
                )
                reranked: list[RagCandidate] = []
                for item in rerank_results:
                    if item.index < 0 or item.index >= len(candidates):
                        continue
                    candidate = candidates[item.index]
                    candidate.rerank_score = item.score
                    reranked.append(candidate)
                if reranked:
                    # P0-2: unranked candidates cannot pass the rerank score gate.
                    ranked_candidates = reranked
                    rerank_applied = True
                else:
                    rerank_applied = False
                    rerank_error = "empty_rerank_results"
                    logger.warning("Rerank returned no valid indices; using retrieval order")
            except Exception as exc:
                rerank_error = _sanitize_upstream_diagnostic(str(exc), fallback="rerank_failed")

        eligible_candidates, degraded_note = _select_eligible_candidates(
            ranked_candidates, settings.rag_min_embedding_score,
            rerank_applied=rerank_applied, min_rerank_score=settings.rag_min_rerank_score,
        )

        selected: list[RagCandidate] = []
        max_per_doc = max(1, int(settings.rag_max_per_doc))
        per_doc_kind_count: dict[tuple[str, bool], int] = {}
        for candidate in eligible_candidates:
            is_memory = candidate.content_type == "learning_memory"
            key = (candidate.doc_id, is_memory)
            count = per_doc_kind_count.get(key, 0)
            if count >= (1 if is_memory else max_per_doc):
                continue
            selected.append(candidate)
            per_doc_kind_count[key] = count + 1
            if len(selected) >= requested_top_k:
                break

        hits = [_candidate_to_hit(candidate) for candidate in selected[:requested_top_k]]
        response = RagInlineResponse(
            hits=hits,
            trace=_build_trace(
                started_at=started_at,
                collection_name=collection_name,
                space=collection_space,
                scope_applied=scope_applied,
                requested_top_k=requested_top_k,
                candidate_count=len(candidates),
                lexical_candidate_count=lexical_count,
                returned_count=len(hits),
                rerank_applied=rerank_applied,
                rerank_error=rerank_error,
                degraded_note=degraded_note,
            ),
        )
        if cache_key is not None and rerank_error is None:
            _cache_response(cache_key, response, device_uuid=device_uuid, expected_generation=generation,
                            metadatas=candidate_metadatas)
        return response
    except Exception as exc:
        raise internal_error(exc, label="Inline RAG failed") from exc


@router.get("/vector-sync/status", response_model=VectorSyncStatusResponse)
async def vector_sync_status(
    device_uuid: str = Depends(get_device_uuid),
) -> VectorSyncStatusResponse:
    """Return current server-side vector status for this device sandbox."""
    try:
        return await anyio.to_thread.run_sync(_build_vector_sync_status, device_uuid)
    except Exception as exc:
        raise internal_error(exc, label="Vector sync status failed") from exc


@router.post("/vector-sync/pull", response_model=VectorSyncPullResponse)
async def vector_sync_pull(
    device_uuid: str = Depends(get_device_uuid),
) -> VectorSyncPullResponse:
    """Return latest vector sync snapshot; used by client as pull-based sync skeleton."""
    try:
        status = await anyio.to_thread.run_sync(_build_vector_sync_status, device_uuid)
        return VectorSyncPullResponse(
            synced=True,
            device_uuid=status.device_uuid,
            server_version=status.server_version,
            total_vectors=status.total_vectors,
            collection_name=status.collection_name,
        )
    except Exception as exc:
        raise internal_error(exc, label="Vector sync pull failed") from exc


@router.post("/vector-sync/pull-delta", response_model=VectorSyncDeltaResponse)
async def vector_sync_pull_delta(
    payload: VectorSyncDeltaRequest,
    device_uuid: str = Depends(get_device_uuid),
) -> VectorSyncDeltaResponse:
    """Return vector chunk payload for client-side local store sync.

    Current skeleton strategy:
    - If client version matches server version, return empty delta.
    - Otherwise return a bounded full snapshot for this device.
    """
    return await anyio.to_thread.run_sync(_vector_sync_pull_delta_sync, payload, device_uuid)


def _vector_sync_pull_delta_sync(payload: VectorSyncDeltaRequest, device_uuid: str) -> VectorSyncDeltaResponse:
    try:
        collection = get_or_create_collection()
        ids, docs, metas = _fetch_device_vector_snapshot(collection, device_uuid)
        status = _build_vector_sync_status_from_snapshot(device_uuid, ids, docs, metas)
        target_doc_ids = {doc_id.strip() for doc_id in payload.doc_ids if doc_id.strip()}
        if (
            not target_doc_ids
            and not payload.cursor
            and payload.last_version
            and payload.last_version == status.server_version
        ):
            return VectorSyncDeltaResponse(
                synced=True,
                device_uuid=status.device_uuid,
                server_version=status.server_version,
                total_vectors=status.total_vectors,
                collection_name=status.collection_name,
                is_full_sync=False,
                next_cursor=None,
                returned_count=0,
                has_more=False,
                chunks=[],
            )

        chunk_rows: list[tuple[int, VectorChunkItem]] = []
        for idx, chunk_id in enumerate(ids):
            metadata = metas[idx] if idx < len(metas) and isinstance(metas[idx], dict) else {}
            doc_id = str(metadata.get("doc_id", ""))
            if target_doc_ids and doc_id not in target_doc_ids:
                continue
            chunk_index = int(metadata.get("chunk_index", idx))
            chunk_rows.append(
                (
                    chunk_index,
                    VectorChunkItem(
                        chunk_id=str(chunk_id),
                        doc_id=doc_id,
                        content=str(docs[idx] if idx < len(docs) else ""),
                        chunk_index=chunk_index,
                        source_url=_metadata_text(metadata, "source_url"),
                        section_title=_metadata_text(metadata, "section_title"),
                        content_type=_metadata_text(metadata, "content_type"),
                        source_origin=_metadata_text(metadata, "source_origin"),
                        parse_status=_metadata_text(metadata, "parse_status"),
                        quality_status=_metadata_text(metadata, "quality_status"),
                        quality_reason_code=_metadata_text(metadata, "quality_reason_code"),
                        rag_status=_metadata_text(metadata, "rag_status"),
                        **_anchor_metadata(metadata),
                    ),
                )
            )

        chunk_rows.sort(key=lambda item: (item[1].doc_id, item[0], item[1].chunk_id))
        try:
            offset = int(payload.cursor or "0")
        except ValueError:
            offset = -1
        if offset < 0:
            raise ValueError("Invalid vector sync cursor")
        page_rows = chunk_rows[offset : offset + payload.limit]
        chunks = [row[1] for row in page_rows]
        next_offset = offset + len(chunks)
        has_more = next_offset < len(chunk_rows)

        return VectorSyncDeltaResponse(
            synced=True,
            device_uuid=status.device_uuid,
            server_version=status.server_version,
            total_vectors=status.total_vectors,
            collection_name=status.collection_name,
            is_full_sync=not bool(target_doc_ids),
            next_cursor=str(next_offset) if has_more else None,
            returned_count=len(chunks),
            has_more=has_more,
            chunks=chunks,
        )
    except Exception as exc:
        raise internal_error(exc, label="Vector sync pull-delta failed") from exc
