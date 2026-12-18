"""Quest 3.2 vectorization service: chunk + embedding + Chroma insert."""

from __future__ import annotations

from dataclasses import dataclass
import json
import logging
import re
import time
import uuid

import httpx
from chromadb.errors import InvalidArgumentError
from langchain_text_splitters import RecursiveCharacterTextSplitter
from openai import OpenAI

from app.core.config import settings
from app.utils.chroma_client import get_or_create_collection


MAX_SENTENCE_CHARS = 500
MAX_IMAGE_REF_PREVIEW = 3
CHUNK_TARGET_CHARS = 420
CHUNK_OVERLAP_CHARS = 80
QWEN_EMBEDDING_BATCH_SIZE = 10

logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class MarkdownChunk:
    text: str
    section_title: str
    content_type: str
    section_depth: int


def _trim_heading_marker(line: str) -> tuple[int, str] | None:
    match = re.match(r"^(#{1,6})\s+(.+?)\s*$", line)
    if not match:
        return None
    return len(match.group(1)), match.group(2).strip()


def _detect_block_type(lines: list[str]) -> str:
    stripped = [line.strip() for line in lines if line.strip()]
    if not stripped:
        return "paragraph"
    if stripped[0].startswith("```"):
        return "code"
    if all(line.startswith(">") for line in stripped):
        return "blockquote"
    if all(re.match(r"^(\-|\*|\+|\d+[.)])\s+", line) for line in stripped):
        return "list"
    if len(stripped) >= 2 and all(line.startswith("|") and line.endswith("|") for line in stripped[:2]):
        return "table"
    return "paragraph"


def _section_title(heading_stack: list[tuple[int, str]]) -> str:
    return " > ".join(title for _level, title in heading_stack)


def _with_section_context(text: str, section_title: str) -> str:
    if not section_title:
        return text.strip()
    return f"{section_title}\n{text.strip()}"


def build_markdown_chunks(markdown_text: str) -> list[MarkdownChunk]:
    """Build section-aware chunks for retrieval while keeping compact chunk sizes."""
    line_blocks: list[tuple[list[str], str, int]] = []
    heading_stack: list[tuple[int, str]] = []
    current_lines: list[str] = []
    in_code = False

    def flush_current() -> None:
        nonlocal current_lines
        block_lines = [line.rstrip() for line in current_lines if line.strip()]
        if block_lines:
            line_blocks.append((block_lines, _section_title(heading_stack), len(heading_stack)))
        current_lines = []

    for raw_line in markdown_text.splitlines():
        line = raw_line.rstrip()
        if line.strip().startswith("```"):
            current_lines.append(line)
            in_code = not in_code
            if not in_code:
                flush_current()
            continue

        heading = _trim_heading_marker(line) if not in_code else None
        if heading:
            flush_current()
            level, title = heading
            heading_stack = [item for item in heading_stack if item[0] < level]
            heading_stack.append((level, title))
            continue

        if not line.strip() and not in_code:
            flush_current()
            continue

        current_lines.append(line)

    flush_current()

    splitter = RecursiveCharacterTextSplitter(
        chunk_size=CHUNK_TARGET_CHARS,
        chunk_overlap=CHUNK_OVERLAP_CHARS,
        separators=["\n\n", "\n", "。", "！", "？", "；", "，", " ", ""],
    )
    chunks: list[MarkdownChunk] = []
    for lines, section, depth in line_blocks:
        block_text = "\n".join(lines).strip()
        if not block_text:
            continue
        content_type = _detect_block_type(lines)
        contextual_text = _with_section_context(block_text, section)
        pieces = [piece.strip() for piece in splitter.split_text(contextual_text) if piece.strip()]
        for piece in _enforce_max_sentence_chars(pieces, limit=MAX_SENTENCE_CHARS):
            chunks.append(
                MarkdownChunk(
                    text=piece,
                    section_title=section,
                    content_type=content_type,
                    section_depth=depth,
                )
            )
    return chunks


def _enforce_max_sentence_chars(chunks: list[str], limit: int = MAX_SENTENCE_CHARS) -> list[str]:
    """Keep embedding requests in a conservative per-chunk size."""
    normalized: list[str] = []
    for chunk in chunks:
        text = chunk.strip()
        if not text:
            continue
        if len(text) <= limit:
            normalized.append(text)
            continue

        start = 0
        while start < len(text):
            piece = text[start : start + limit].strip()
            if piece:
                normalized.append(piece)
            start += limit
    return normalized


def build_image_reference_metadata(image_assets: list[dict] | None) -> dict[str, int | str]:
    assets = image_assets or []
    preview = []
    for asset in assets[:MAX_IMAGE_REF_PREVIEW]:
        image_url = str(asset.get("image_url", "")).strip()
        if not image_url:
            continue
        preview.append(
            {
                "image_url": image_url,
                "page_index": asset.get("page_index"),
                "caption": str(asset.get("caption", "")).strip() or None,
            }
        )

    return {
        "has_images": 1 if preview else 0,
        "image_ref_count": len(assets),
        "image_ref_preview": json.dumps(preview, ensure_ascii=False),
    }


def _is_retryable_embedding_error(exc: Exception) -> bool:
    if isinstance(exc, (httpx.TimeoutException, httpx.TransportError)):
        return True
    if exc.__class__.__name__ in {
        "APITimeoutError",
        "APIConnectionError",
        "RateLimitError",
        "InternalServerError",
    }:
        return True
    message = str(exc).lower()
    return (
        "timed out" in message
        or "timeout" in message
        or "rate limit" in message
        or "429" in message
        or "temporarily unavailable" in message
    )


def _qwen_embedding_timeout_sec() -> float:
    return max(1.0, float(settings.qwen_embedding_timeout_sec or 120.0))


def _qwen_embedding_max_attempts() -> int:
    return max(1, int(settings.qwen_embedding_max_retries or 0) + 1)


def _qwen_embedding_retry_delay(attempt_index: int) -> float:
    base_delay = max(0.0, float(settings.qwen_embedding_retry_base_delay_sec or 0.0))
    return min(base_delay * (2 ** attempt_index), 20.0)


def _create_qwen_embedding_client() -> tuple[OpenAI, httpx.Client]:
    http_client = httpx.Client(
        timeout=_qwen_embedding_timeout_sec(),
        trust_env=settings.ai_trust_env_proxy,
    )
    client = OpenAI(
        api_key=settings.qwen_api_key,
        base_url=settings.qwen_compatible_base_url,
        http_client=http_client,
        max_retries=0,
    )
    return client, http_client


def _embed_qwen_batch_with_retry(
    client: OpenAI,
    batch: list[str],
    *,
    batch_start: int,
    total_count: int,
) -> list[list[float]]:
    kwargs: dict[str, object] = {
        "model": settings.qwen_embedding_model,
        "input": batch,
    }
    if settings.qwen_embedding_dimension > 0:
        kwargs["dimensions"] = settings.qwen_embedding_dimension

    max_attempts = _qwen_embedding_max_attempts()
    for attempt_index in range(max_attempts):
        try:
            response = client.embeddings.create(**kwargs)
            embeddings = [list(item.embedding) for item in response.data]
            if len(embeddings) != len(batch):
                raise RuntimeError(
                    f"Embedding batch count mismatch at {batch_start}: expected {len(batch)}, got {len(embeddings)}"
                )
            return embeddings
        except Exception as exc:
            if attempt_index >= max_attempts - 1 or not _is_retryable_embedding_error(exc):
                raise
            delay = _qwen_embedding_retry_delay(attempt_index)
            logger.warning(
                "Qwen embedding batch retry: start=%s size=%s total=%s attempt=%s/%s delay=%.1fs error=%s",
                batch_start,
                len(batch),
                total_count,
                attempt_index + 1,
                max_attempts,
                delay,
                exc,
            )
            if delay > 0:
                time.sleep(delay)

    raise RuntimeError("Qwen embedding retry loop exited unexpectedly")


def _iter_qwen_embedding_batches(
    sentences: list[str],
    *,
    batch_size: int = QWEN_EMBEDDING_BATCH_SIZE,
) -> list[tuple[int, list[list[float]]]]:
    if not sentences:
        return []
    if not settings.qwen_api_key:
        raise ValueError("QWEN_API_KEY is required for Qwen embedding requests")

    client, http_client = _create_qwen_embedding_client()
    try:
        batches: list[tuple[int, list[list[float]]]] = []
        safe_batch_size = max(1, batch_size)
        for start in range(0, len(sentences), safe_batch_size):
            batch = sentences[start : start + safe_batch_size]
            embeddings = _embed_qwen_batch_with_retry(
                client,
                batch,
                batch_start=start,
                total_count=len(sentences),
            )
            batches.append((start, embeddings))
        return batches
    finally:
        http_client.close()


def embed_text_batches(sentences: list[str]) -> list[tuple[int, list[list[float]]]]:
    provider = settings.embedding_provider.strip().lower()
    if provider == "qwen":
        return _iter_qwen_embedding_batches(sentences)
    raise ValueError(
        f"Unsupported EMBEDDING_PROVIDER: {settings.embedding_provider}. Only 'qwen' is supported."
    )


def _embed_with_qwen(sentences: list[str]) -> list[list[float]]:
    embeddings: list[list[float]] = []
    for _start, batch_embeddings in _iter_qwen_embedding_batches(sentences):
        embeddings.extend(batch_embeddings)
    return embeddings


def embed_texts(sentences: list[str]) -> list[list[float]]:
    provider = settings.embedding_provider.strip().lower()
    if provider == "qwen":
        return _embed_with_qwen(sentences)
    raise ValueError(
        f"Unsupported EMBEDDING_PROVIDER: {settings.embedding_provider}. Only 'qwen' is supported."
    )


def _normalize_collection_get_list(result: dict, key: str) -> list:
    value = result.get(key)
    if value is None:
        return []
    return list(value)


def _find_reusable_chunk_ids(
    existing_result: dict | None,
    *,
    expected_ids: list[str],
    expected_chunks: list[str],
    device_uuid: str,
    doc_id: str,
) -> dict[int, str]:
    if not isinstance(existing_result, dict):
        return {}

    ids = _normalize_collection_get_list(existing_result, "ids")
    documents = _normalize_collection_get_list(existing_result, "documents")
    metadatas = _normalize_collection_get_list(existing_result, "metadatas")
    expected_index_by_id = {chunk_id: index for index, chunk_id in enumerate(expected_ids)}
    reusable: dict[int, str] = {}

    for row_index, raw_id in enumerate(ids):
        chunk_id = str(raw_id)
        metadata = metadatas[row_index] if row_index < len(metadatas) and isinstance(metadatas[row_index], dict) else {}
        expected_index = metadata.get("chunk_index")
        if not isinstance(expected_index, int):
            expected_index = expected_index_by_id.get(chunk_id)
        if expected_index is None:
            continue
        if expected_index < 0 or expected_index >= len(expected_chunks):
            continue
        if str(metadata.get("device_uuid") or "") != device_uuid:
            continue
        if str(metadata.get("doc_id") or "") != doc_id:
            continue
        document = str(documents[row_index] if row_index < len(documents) else "")
        if document == expected_chunks[expected_index] and metadata.get("rag_status", "ready") == "ready":
            reusable[expected_index] = chunk_id

    return reusable


def chunk_and_store(
    markdown_text: str,
    device_uuid: str,
    doc_id: str | None = None,
    source_url: str = "",
    image_assets: list[dict] | None = None,
) -> dict[str, int | str]:
    """Split markdown, embed chunks, and store vectors in ChromaDB."""
    normalized_doc_id = doc_id or str(uuid.uuid4())

    markdown_chunks = build_markdown_chunks(markdown_text)
    chunks = [chunk.text for chunk in markdown_chunks]

    if not chunks:
        raise ValueError("No valid chunks generated from input text")

    legacy_ids = [f"{normalized_doc_id}_chunk_{idx}" for idx in range(len(chunks))]
    image_metadata = build_image_reference_metadata(image_assets)
    ready_metadatas = [
        {
            "device_uuid": device_uuid,
            "doc_id": normalized_doc_id,
            "chunk_index": idx,
            "section_title": markdown_chunks[idx].section_title,
            "section_depth": markdown_chunks[idx].section_depth,
            "content_type": markdown_chunks[idx].content_type,
            "chunk_char_count": len(chunks[idx]),
            "source_url": source_url,
            "parse_status": "ready",
            "quality_status": "ready",
            "rag_status": "ready",
            **image_metadata,
        }
        for idx in range(len(chunks))
    ]
    processing_metadatas = [
        {
            **metadata,
            "rag_status": "processing",
        }
        for metadata in ready_metadatas
    ]

    collection = get_or_create_collection()
    staged_ids: list[str] = []
    try:
        existing_result = collection.get(
            where={"$and": [{"device_uuid": device_uuid}, {"doc_id": normalized_doc_id}]},
            include=["documents", "metadatas"],
        )
        reusable_ids = _find_reusable_chunk_ids(
            existing_result,
            expected_ids=legacy_ids,
            expected_chunks=chunks,
            device_uuid=device_uuid,
            doc_id=normalized_doc_id,
        )
        missing_indices = [idx for idx in range(len(chunks)) if idx not in reusable_ids]
        missing_chunks = [chunks[idx] for idx in missing_indices]
        generation = uuid.uuid4().hex
        stage_by_index = {idx: f"{normalized_doc_id}_v_{generation}_chunk_{idx}" for idx in missing_indices}
        staged_ids = list(stage_by_index.values())
        ids = [reusable_ids.get(idx) or stage_by_index[idx] for idx in range(len(chunks))]
        id_set = set(ids)

        if missing_chunks:
            for missing_start, batch_embeddings in embed_text_batches(missing_chunks):
                batch_indices = missing_indices[missing_start : missing_start + len(batch_embeddings)]
                if len(batch_embeddings) != len(batch_indices):
                    raise RuntimeError(
                        f"Embedding count mismatch: expected {len(batch_indices)}, got {len(batch_embeddings)}"
                    )
                collection.upsert(
                    ids=[stage_by_index[idx] for idx in batch_indices],
                    embeddings=batch_embeddings,
                    documents=[chunks[idx] for idx in batch_indices],
                    metadatas=[processing_metadatas[idx] for idx in batch_indices],
                )

        if not hasattr(collection, "update"):
            raise RuntimeError("Chroma collection does not support publishing staged vector chunks")
        if staged_ids:
            collection.update(
                ids=staged_ids,
                metadatas=[ready_metadatas[idx] for idx in missing_indices],
            )
        if reusable_ids:
            collection.update(
                ids=[reusable_ids[idx] for idx in sorted(reusable_ids)],
                metadatas=[ready_metadatas[idx] for idx in sorted(reusable_ids)],
            )

        stale_result = collection.get(
            where={"$and": [{"device_uuid": device_uuid}, {"doc_id": normalized_doc_id}]},
            include=["metadatas"],
        )
        stale_ids = []
        if isinstance(stale_result, dict):
            existing_ids = list(stale_result.get("ids") or [])
            existing_metadatas = list(stale_result.get("metadatas") or [])
            for idx, existing_id in enumerate(existing_ids):
                existing_id = str(existing_id)
                metadata = (
                    existing_metadatas[idx]
                    if idx < len(existing_metadatas) and isinstance(existing_metadatas[idx], dict)
                    else {}
                )
                if str(metadata.get("device_uuid") or "") != device_uuid:
                    continue
                if str(metadata.get("doc_id") or "") != normalized_doc_id:
                    continue
                if existing_id not in id_set:
                    stale_ids.append(existing_id)
        if stale_ids:
            collection.delete(ids=stale_ids)
    except Exception as exc:
        if staged_ids:
            try:
                collection.delete(ids=staged_ids)
            except Exception:
                logger.exception("Failed to clean staged vector chunks: doc_id=%s", normalized_doc_id)
        if not isinstance(exc, InvalidArgumentError):
            raise
        raise RuntimeError(
            "Chroma collection 向量维度不匹配。请使用新集合名（例如 "
            "`CHROMA_COLLECTION_NAME=readverse_chunks_qwen_v4_2048`），或清空旧测试集合后重试。"
        ) from exc

    return {
        "doc_id": normalized_doc_id,
        "chunk_count": len(chunks),
        "collection_count": collection.count(),
    }
