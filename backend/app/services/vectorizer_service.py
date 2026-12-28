"""Quest 3.2 vectorization service: chunk + embedding + Chroma insert."""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass
from typing import Any
import json
import logging
import re
import threading
import time
import uuid
from weakref import WeakValueDictionary

import httpx
from chromadb.errors import InvalidArgumentError
from langchain_text_splitters import RecursiveCharacterTextSplitter
from openai import OpenAI

from app.core.config import settings
from app.core.http_timeouts import remaining_timeout, upstream_timeout
from app.utils.chroma_client import get_or_create_collection


MAX_SENTENCE_CHARS = 500
MAX_SECTION_CONTEXT_CHARS = 120
MIN_BODY_CHUNK_CHARS = 120
MAX_CHUNKS_PER_DOCUMENT = 600
MAX_IMAGE_REF_PREVIEW = 3
CHUNK_TARGET_CHARS = 420
CHUNK_OVERLAP_CHARS = 80
CHILD_CHUNK_TARGET_CHARS = 240
CHILD_CHUNK_OVERLAP_CHARS = 48
QWEN_EMBEDDING_BATCH_SIZE = 10

logger = logging.getLogger(__name__)

_vectorization_locks = WeakValueDictionary()
_vectorization_locks_guard = threading.Lock()


def _get_vectorization_lock(device_uuid: str, doc_id: str) -> threading.Lock:
    key = (device_uuid, doc_id)
    with _vectorization_locks_guard:
        lock = _vectorization_locks.get(key)
        if lock is None:
            lock = _vectorization_locks[key] = threading.Lock()
        return lock


@dataclass(frozen=True)
class MarkdownChunk:
    text: str
    section_title: str
    content_type: str
    section_depth: int
    chunk_strategy: str = "academic_parent_child"
    parent_chunk_id: str = ""
    stable_paragraph_id: str = ""
    page_index: int | None = None


def _trim_heading_marker(line: str) -> tuple[int, str] | None:
    match = re.match(r"^(#{1,6})\s+(.+?)\s*$", line)
    if not match:
        return None
    return len(match.group(1)), match.group(2).strip()


# Mirror documents.py's Markdown normalization and readerAnchor.ts's plain-text IDs.
# Keep the service independent of the API module that imports it.
def _strip_markdown_for_paragraph_anchor(text: str) -> str:
    normalized = (text or "").replace("\r\n", "\n")
    normalized = re.sub(r"```[\s\S]*?```", lambda match: match.group(0).replace("```", ""), normalized)
    normalized = re.sub(r"^>\s?", "", normalized, flags=re.MULTILINE)
    normalized = re.sub(r"^#{1,6}\s+", "", normalized, flags=re.MULTILINE)
    normalized = re.sub(r"^\s*[-*+]\s+", "", normalized, flags=re.MULTILINE)
    normalized = re.sub(r"^\s*\d+\.\s+", "", normalized, flags=re.MULTILINE)
    normalized = re.sub(r"\[(.*?)\]\((.*?)\)", r"\1", normalized)
    normalized = re.sub(r"[*_~`>#|]", "", normalized)
    return re.sub(r"\s+", " ", normalized).strip()


def _normalize_paragraph_anchor_text(text: str) -> str:
    return re.sub(r"\s+", " ", text or "").strip().lower()


def _base36(value: int) -> str:
    digits = "0123456789abcdefghijklmnopqrstuvwxyz"
    value = max(0, value)
    if value == 0:
        return "0".rjust(7, "0")
    encoded = ""
    while value:
        value, remainder = divmod(value, 36)
        encoded = digits[remainder] + encoded
    return encoded.rjust(7, "0")


def _stable_paragraph_hash(text: str) -> str:
    hash_value = 0x811C9DC5
    for byte in text.encode("utf-8"):
        hash_value ^= byte
        hash_value = (hash_value * 0x01000193) & 0xFFFFFFFF
    return _base36(hash_value)


def _build_stable_paragraph_ids(paragraphs: list[str]) -> list[str]:
    occurrences: dict[str, int] = {}
    ids: list[str] = []
    for paragraph in paragraphs:
        normalized = _normalize_paragraph_anchor_text(_strip_markdown_for_paragraph_anchor(paragraph)) or "empty"
        occurrence_index = occurrences.get(normalized, 0)
        occurrences[normalized] = occurrence_index + 1
        suffix = f"-{occurrence_index + 1}" if occurrence_index > 0 else ""
        ids.append(f"rvp-{_stable_paragraph_hash(normalized)}{suffix}")
    return ids


@dataclass(frozen=True)
class _Block:
    text: str
    section: str
    kind: str
    depth: int
    segment_index: int


def _line_kind(line: str) -> str:
    if line.startswith(">"):
        return "blockquote"
    if re.match(r"^(?:[-*+]|\d+[.)])\s+", line):
        return "list"
    return "paragraph"


def _starts_table(lines: list[str], i: int) -> bool:
    if "|" not in lines[i] or i + 1 >= len(lines):
        return False
    divider = lines[i + 1].strip()
    return "|" in divider and all(
        re.fullmatch(r":?-+:?", cell.strip()) for cell in divider.strip("|").split("|")
    )


def split_markdown_block_segments(markdown: str) -> list[str]:
    """Mirror readerAnchor.ts: only a line starting with the active delimiter can close it."""
    segments, current = [], []
    protected = None
    for line in markdown.replace("\r\n", "\n").split("\n"):
        stripped = line.strip()
        if not stripped and not protected:
            if current:
                segments.append("\n".join(current).strip())
                current = []
            continue
        current.append(line)
        if protected:
            if stripped.startswith(protected):
                protected = None
        elif stripped.startswith("```"):
            protected = "```"
        elif stripped.startswith("$$") and not stripped[2:].endswith("$$"):
            protected = "$$"
    if current:
        segments.append("\n".join(current).strip())
    return segments


def _parse_blocks(markdown: str, title: str | None = None) -> tuple[list[_Block], bool]:
    headings: list[tuple[int, str]] = []
    blocks = []
    heading_count = 0
    leading_h1 = None
    for segment_index, segment in enumerate(split_markdown_block_segments(markdown)):
        lines = segment.splitlines()
        i = 0
        while i < len(lines):
            start = i
            line = lines[i].strip()
            i += 1
            if not line:
                continue
            heading = _trim_heading_marker(line)
            if heading:
                # Ignore a synthetic title for strategy only, keeping its breadcrumb.
                if not blocks and not headings and heading[0] == 1:
                    leading_h1 = heading[1]
                heading_count += 1
                while headings and headings[-1][0] >= heading[0]:
                    headings.pop()
                headings.append(heading)
                continue

            if line.startswith("```"):
                kind = "code"
                while i < len(lines):
                    i += 1
                    if lines[i - 1].strip().startswith("```"):
                        break
            elif line.startswith("$$"):
                kind = "formula"
                if not line[2:].endswith("$$"):
                    while i < len(lines):
                        i += 1
                        if lines[i - 1].strip().startswith("$$"):
                            break
            elif _starts_table(lines, start):
                kind = "table"
                while i < len(lines) and "|" in lines[i]:
                    i += 1
            else:
                kind = _line_kind(line)
                while i < len(lines):
                    following = lines[i].strip()
                    if (
                        not following or following.startswith(("```", "$$"))
                        or _trim_heading_marker(following) or _starts_table(lines, i)
                        or _line_kind(following) != kind
                    ):
                        break
                    i += 1
            section = " > ".join(title for _, title in headings)
            blocks.append(_Block("\n".join(lines[start:i]).strip(), section, kind, len(headings), segment_index))
    if leading_h1 and (heading_count == 1 or leading_h1 == (title or "").strip()):
        heading_count -= 1
    return blocks, heading_count > 0


def _is_glossary_entry(text: str) -> bool:
    sides = re.split("[=＝]", text)
    return len(sides) == 2 and all(
        re.fullmatch(r"[^\W\d_][\w \t]*", side.strip()) for side in sides
    )


def _detect_chunk_strategy(blocks: list[_Block], has_headings: bool) -> str:
    total = sum(len(block.text) for block in blocks)
    if total <= 320 and blocks and all(block.kind == "paragraph" for block in blocks):
        if all(_is_glossary_entry(block.text) for block in blocks):
            return "atomic_note"
        if len(blocks) == 1 and not re.search(
            r"[=＝]|\\[a-zA-Z]+|\$.*\$|^\d+\s*[+*/^−-]\s*\d+", blocks[0].text
        ):
            return "atomic_note"
    if total > 320 and not has_headings and not any(
        block.kind in {"code", "table", "formula"} for block in blocks
    ):
        return "sliding_window"
    return "academic_parent_child"


def _with_section_context(text: str, section_title: str) -> str:
    return f"{section_title}\n{text}" if section_title else text


def _pack_lines(body: str, limit: int) -> list[str]:
    # Only hard-wrap a line when even an otherwise empty chunk cannot hold it.
    pieces = []
    batch = ""
    for line in body.split("\n"):
        if batch and len(batch) + 1 + len(line) > limit:
            pieces.append(batch)
            batch = ""
        while len(line) > limit:
            pieces.append(line[:limit])
            line = line[limit:]
        batch = f"{batch}\n{line}" if batch else line
    if batch:
        pieces.append(batch)
    return pieces


def _structured_pieces(block: _Block, section: str) -> list[str]:
    target = CHUNK_TARGET_CHARS if block.kind == "table" else MAX_SENTENCE_CHARS
    contextual = _with_section_context(block.text, section)
    if len(contextual) <= target:
        return [contextual]

    if block.kind == "table":
        lines = block.text.split("\n")
        prefix, suffix = "\n".join(lines[:2]) + "\n", ""
        body = "\n".join(lines[2:])
    elif block.kind == "code":
        opening, _, body = block.text.partition("\n")
        prefix, suffix = opening + "\n", "\n```"
        body = body.removesuffix("\n```")
    else:
        prefix, suffix = "$$\n", "\n$$"
        body = block.text[2:].removesuffix("$$").strip()

    # Reserve framing and at least one body character, even for pathological headings.
    framing = len(prefix) + len(suffix)
    if not body or framing >= MAX_SENTENCE_CHARS:
        # A header larger than an embedding cannot be repeated verbatim.
        prefix = suffix = ""
        body = block.text
        framing = 0
    section = section[:max(0, MAX_SENTENCE_CHARS - framing - 2)]
    overhead = len(_with_section_context(prefix + suffix, section))
    limit = MAX_SENTENCE_CHARS - overhead
    if block.kind == "table":
        longest = max(map(len, body.split("\n")))
        limit = min(limit, max(target - overhead, longest))
    return [_with_section_context(prefix + part + suffix, section) for part in _pack_lines(body, limit)]


def _block_pieces(block: _Block, strategy: str) -> list[str]:
    # Keep the complete title in metadata while bounding embedded context so body budget never collapses.
    section = block.section[:MAX_SECTION_CONTEXT_CHARS]
    if block.kind in {"formula", "code", "table"}:
        return _structured_pieces(block, section)
    if strategy == "atomic_note":
        return [_with_section_context(block.text, section[:max(0, MAX_SENTENCE_CHARS - len(block.text) - 1)])]

    available_body = MAX_SENTENCE_CHARS - len(_with_section_context("", section))
    size = min(CHILD_CHUNK_TARGET_CHARS, max(MIN_BODY_CHUNK_CHARS, available_body))
    splitter = RecursiveCharacterTextSplitter(
        chunk_size=size,
        chunk_overlap=min(CHILD_CHUNK_OVERLAP_CHARS, size // 2),
        separators=["\n\n", "\n", "。", "！", "？", "；", ". ", "! ", "? ", "; ", "，", ", ", " ", ""],
        keep_separator="end",
    )
    return [_with_section_context(piece, section) for piece in splitter.split_text(block.text) if piece.strip()]


def _match_text(text: str) -> str:
    return re.sub(r"\s+", "", _strip_markdown_for_paragraph_anchor(text)).casefold()


def _page_candidates(anchors: Sequence[Any] | None) -> list[tuple[str, int]]:
    candidates = []
    for anchor in anchors or ():
        if isinstance(anchor, dict):
            page, text = anchor.get("page_index"), anchor.get("text_excerpt")
        else:
            page, text = getattr(anchor, "page_index", None), getattr(anchor, "text_excerpt", None)
        if type(page) is int and page >= 0 and isinstance(text, str):
            normalized = _match_text(text)
            if len(normalized) >= 8:
                candidates.append((normalized, page))
    return candidates


def _match_page(text: str, candidates: list[tuple[str, int]]) -> int | None:
    if not candidates:
        return None
    normalized = _match_text(text)
    if len(normalized) < 8:
        return None
    pages = {page for excerpt, page in candidates if excerpt in normalized or normalized in excerpt
             or (len(normalized) >= 24 and excerpt.startswith(normalized[:24]))}
    return pages.pop() if len(pages) == 1 else None


def build_markdown_chunks(
    markdown_text: str, title: str | None = None, block_anchors: Sequence[Any] | None = None,
) -> list[MarkdownChunk]:
    blocks, has_headings = _parse_blocks(markdown_text, title)
    strategy = _detect_chunk_strategy(blocks, has_headings)
    # Adjacent structures may require different embedding chunks but share a reader segment.
    segments: dict[int, list[str]] = {}
    for block in blocks:
        segments.setdefault(block.segment_index, []).append(block.text)
    ids = _build_stable_paragraph_ids(["\n".join(parts) for parts in segments.values()])
    anchors = dict(zip(segments, ids))
    candidates = _page_candidates(block_anchors)
    chunks = []
    for index, block in enumerate(blocks):
        anchor = anchors[block.segment_index]
        page = _match_page(block.text, candidates)
        for piece in _block_pieces(block, strategy):
            chunks.append(MarkdownChunk(
                text=piece,
                section_title=block.section,
                content_type=block.kind,
                section_depth=block.depth,
                chunk_strategy=strategy,
                parent_chunk_id=f"parent_{index}_{anchor}",
                stable_paragraph_id=anchor,
                page_index=page,
            ))
    return chunks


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
        timeout=upstream_timeout(_qwen_embedding_timeout_sec()),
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
    deadline = time.monotonic() + min(_qwen_embedding_timeout_sec() * 2.0, 180.0)
    for attempt_index in range(max_attempts):
        timeout = remaining_timeout(deadline, _qwen_embedding_timeout_sec())
        if timeout is None:
            raise TimeoutError("Qwen embedding retry deadline exhausted")
        try:
            response = client.embeddings.create(**kwargs, timeout=timeout)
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
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise TimeoutError("Qwen embedding retry deadline exhausted") from exc
            delay = min(delay, remaining)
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
    expected_metadata: list[dict],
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
        # Chroma merges metadata on update. Re-stage to actually drop a stale page.
        if "page_index" in metadata and "page_index" not in expected_metadata[expected_index]:
            continue
        document = str(documents[row_index] if row_index < len(documents) else "")
        if document == expected_chunks[expected_index] and metadata.get("rag_status", "ready") == "ready":
            reusable[expected_index] = chunk_id

    return reusable


def _claim_active_vector_generation(client, device_uuid: str, doc_id: str, generation: str) -> str:
    """Persist and verify active_vector_generation (Migration 022) to fence multi-writer cleanup."""
    if client is None:
        return "unmanaged"
    try:
        updated = (
            client.table("documents")
            .update({"active_vector_generation": generation})
            .eq("id", doc_id)
            .eq("device_uuid", device_uuid)
            .neq("parse_status", "deleting")
            .execute()
        )
        if not (updated.data or []):
            return "deleting_or_missing"
        current = (
            client.table("documents")
            .select("active_vector_generation, parse_status")
            .eq("id", doc_id)
            .eq("device_uuid", device_uuid)
            .limit(1)
            .execute()
        )
        row = (current.data or [{}])[0]
        if row.get("parse_status") == "deleting":
            return "deleting_or_missing"
        winner = row.get("active_vector_generation")
        if winner and winner != generation:
            return "superseded"
        return "active"
    except Exception as exc:
        err_lower = str(exc).lower()
        if "active_vector_generation" in err_lower or "pgrst204" in err_lower or "42703" in err_lower:
            logger.warning("active_vector_generation column missing; run migration 022 for multi-writer fencing")
            return "unmanaged"
        raise


def chunk_and_store(
    markdown_text: str,
    device_uuid: str,
    doc_id: str | None = None,
    source_url: str = "",
    image_assets: list[dict] | None = None,
    title: str | None = None,
    block_anchors: Sequence[Any] | None = None,
    client: Any | None = None,
) -> dict[str, int | str]:
    """Split markdown, embed chunks, and store vectors in ChromaDB."""
    normalized_doc_id = doc_id or str(uuid.uuid4())

    markdown_chunks = build_markdown_chunks(markdown_text, title=title, block_anchors=block_anchors)
    if len(markdown_chunks) > MAX_CHUNKS_PER_DOCUMENT:
        logger.warning(
            "Truncating document chunks to ceiling: doc_id=%s original=%s max=%s",
            normalized_doc_id, len(markdown_chunks), MAX_CHUNKS_PER_DOCUMENT,
        )
        markdown_chunks = markdown_chunks[:MAX_CHUNKS_PER_DOCUMENT]
    chunks = [chunk.text for chunk in markdown_chunks]

    if not chunks:
        raise ValueError("No valid chunks generated from input text")

    legacy_ids = [f"{normalized_doc_id}_chunk_{idx}" for idx in range(len(chunks))]
    image_metadata = build_image_reference_metadata(image_assets)
    generation = uuid.uuid4().hex
    ready_metadatas = [
        {
            "device_uuid": device_uuid,
            "doc_id": normalized_doc_id,
            "vector_generation": generation,
            "chunk_index": idx,
            "section_title": chunk.section_title,
            "section_depth": chunk.section_depth,
            "content_type": chunk.content_type,
            "chunk_strategy": chunk.chunk_strategy,
            "parent_chunk_id": chunk.parent_chunk_id,
            "stable_paragraph_id": chunk.stable_paragraph_id,
            **({"page_index": chunk.page_index} if chunk.page_index is not None else {}),
            "chunk_char_count": len(chunk.text),
            "source_url": source_url,
            "parse_status": "ready",
            "quality_status": "ready",
            "rag_status": "ready",
            **image_metadata,
        }
        for idx, chunk in enumerate(markdown_chunks)
    ]
    processing_metadatas = [
        {
            **metadata,
            "rag_status": "processing",
        }
        for metadata in ready_metadatas
    ]

    lock = _get_vectorization_lock(device_uuid, normalized_doc_id)
    lock.acquire()
    collection = None
    staged_ids: list[str] = []
    try:
        collection = get_or_create_collection()
        existing_result = collection.get(
            where={"$and": [{"device_uuid": device_uuid}, {"doc_id": normalized_doc_id}]},
            include=["documents", "metadatas"],
        )
        reusable_ids = _find_reusable_chunk_ids(
            existing_result,
            expected_ids=legacy_ids,
            expected_chunks=chunks,
            expected_metadata=ready_metadatas,
            device_uuid=device_uuid,
            doc_id=normalized_doc_id,
        )
        missing_indices = [idx for idx in range(len(chunks)) if idx not in reusable_ids]
        missing_chunks = [chunks[idx] for idx in missing_indices]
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

        fence_state = _claim_active_vector_generation(client, device_uuid, normalized_doc_id, generation)
        if fence_state in ("deleting_or_missing", "superseded"):
            # Never delete another writer's chunks; remove only chunks staged by this losing writer.
            if staged_ids:
                collection.delete(ids=staged_ids)
                staged_ids = []
            return {
                "doc_id": normalized_doc_id,
                "chunk_count": 0,
                "collection_count": collection.count(),
                "fenced_out": fence_state,
            }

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
                # Cards and memories share document scope but have independent lifecycles.
                if metadata.get("content_type") in ("handwritten_index_card", "learning_memory"):
                    continue
                if existing_id not in id_set:
                    stale_ids.append(existing_id)
        if stale_ids:
            collection.delete(ids=stale_ids)
    except Exception as exc:
        if staged_ids and collection is not None:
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
    finally:
        lock.release()

    return {
        "doc_id": normalized_doc_id,
        "chunk_count": len(chunks),
        "collection_count": collection.count(),
    }
