"""Document parse orchestration with runtime collaborators supplied by the API."""

from collections import OrderedDict
from contextlib import AbstractContextManager
from dataclasses import dataclass
from datetime import datetime, timezone
import hashlib
import json
import logging
from pathlib import Path
import re
from types import ModuleType
from typing import Any, Callable
from uuid import UUID

from fastapi import BackgroundTasks, HTTPException, UploadFile

from app.schemas.document import (
    DocumentDuplicateCheckRequest,
    DocumentDuplicateCheckResponse,
    DocumentDuplicateMatch,
    DocumentCreate,
    DocumentCreateResponse,
    DocumentLinkImportRequest,
    DocumentLinkImportResponse,
    DocumentParseTaskItem,
    DocumentRevectorizeRequest,
    DocumentRevectorizeResponse,
    DocumentTitleUpdateRequest,
    DocumentTitleUpdateResponse,
    DocumentUploadResponse,
)
from app.schemas.study_guide import DocumentPurpose
from app.services.parser_provider import ParsedBlockAnchor
from app.services.pdf_text_repair_service import repair_pdf_replacement_chars


def _sanitize_task_error(exc: Exception, *, fallback: str) -> str:
    text = str(exc).strip()
    if not text:
        return fallback
    text = re.sub(r"(https?://[^\s?'\"<>]+)\?[^\s'\"<>]+", r"\1?[redacted]", text)
    text = re.sub(r"(?i)(bearer\s+)[A-Za-z0-9._~+/=-]+", r"\1[redacted]", text)
    text = re.sub(r"(?i)(api[_-]?key|token|secret|signature)=([^&\s'\"]+)", r"\1=[redacted]", text)
    return text[:300] or fallback


@dataclass(frozen=True)
class DocumentParseDeps:
    background_jobs_table: str
    mineru_parse_error: type[Exception]
    path: type[Path]
    anyio: ModuleType
    build_degraded_web_markdown: Callable[..., Any]
    chunk_and_store: Callable[..., Any]
    claim_stale_background_jobs_for_replay: Callable[..., Any]
    clean_web_markdown: Callable[..., Any]
    clear_inline_rag_cache: Callable[..., Any]
    create_background_job: Callable[..., Any]
    datetime: type[datetime]
    detect_scanned_pdf: Callable[..., Any]
    evaluate_indexability: Callable[..., Any]
    extract_title_from_markdown: Callable[..., Any]
    fetch_clean_markdown: Callable[..., Any]
    fetch_clean_markdown_with_source: Callable[..., Any]
    get_latest_background_job: Callable[..., Any]
    get_or_create_collection: Callable[..., Any]
    get_supabase_client: Callable[..., Any]
    hashlib: ModuleType
    inspect_web_markdown: Callable[..., Any]
    internal_error: Callable[..., Any]
    is_oss_configured: Callable[..., Any]
    logger: logging.Logger
    mark_background_job_failed: Callable[..., Any]
    mark_background_job_processing: Callable[..., Any]
    mark_background_job_ready: Callable[..., Any]
    mimetypes: ModuleType
    normalize_mineru_markdown: Callable[..., Any]
    normalize_web_document_title: Callable[..., Any]
    parse_local_document: Callable[..., Any]
    parse_with_provider: Callable[..., Any]
    rewrite_markdown_image_urls: Callable[..., Any]
    schedule_background_task: Callable[..., Any]
    scoped_client: Callable[..., Any]
    should_skip_vectorization: Callable[..., Any]
    summarize_voice_note_transcript: Callable[..., Any]
    transcribe_voice_note: Callable[..., Any]
    upload_file: Callable[..., Any]
    upload_image_assets_from_task_result: Callable[..., Any]
    upload_source_original: Callable[..., Any]
    uuid_lib: ModuleType

    # Upload policy and shared process-local task state.
    background_job_document_parse: str
    default_markdown_fetch: Callable[..., Any]
    document_parse_error_stale: str
    document_parse_stale_message: str
    document_parse_stale_minutes: int
    document_upload_provider: str
    document_vectorize_max_attempts: int
    index_columns: tuple[str, ...]
    levels: tuple[str, ...]
    markdown_upload_provider: str
    markdown_upload_suffixes: set[str]
    max_upload_tasks: int
    upload_allowed_suffixes: set[str]
    upload_tasks: OrderedDict[str, dict]
    upload_tasks_lock: AbstractContextManager
    voice_allowed_suffixes: set[str]

    # Content, validation and storage helpers.
    build_vector_markdown: Callable[..., Any]
    build_voice_note_raw_content: Callable[..., Any]
    fallback_link_title: Callable[..., Any]
    has_missing_document_parse_columns: Callable[..., Any]
    infer_document_type: Callable[..., Any]
    infer_voice_suffix: Callable[..., Any]
    link_url_lookup_candidates: Callable[..., Any]
    missing_source_columns: Callable[..., Any]
    normalize_idempotency_key: Callable[..., Any]
    normalize_link_url_for_storage: Callable[..., Any]
    normalize_uploaded_title: Callable[..., Any]
    rename_section_title: Callable[..., Any]
    select_with_source_columns: Callable[..., Any]
    store_validated_document_upload: Callable[..., Any]
    store_validated_voice_upload: Callable[..., Any]
    stored_block_anchors: Callable[..., Any]
    utc_now: Callable[..., Any]
    utc_now_iso: Callable[..., Any]

    # Router callbacks, including the entry points scheduled for later execution.
    chunk_and_store_with_retry: Callable[..., dict[str, int | str]]
    current_document_title: Callable[..., str]
    delete_or_queue_public_object: Callable[..., bool]
    delete_document_source_objects: Callable[..., int]
    delete_document_vectors: Callable[..., int]
    delete_original: Callable[..., None]
    document_accepts_vectors: Callable[..., bool]
    fail_stale_document_parse_jobs: Callable[..., int]
    fetch_document: Callable[..., Any]
    find_existing_link_document: Callable[..., dict | None]
    find_idempotent_document: Callable[..., dict | None]
    get_background_enqueue_lock: Callable[[str, str, str], AbstractContextManager]
    get_upload_task: Callable[..., dict | None]
    insert_document_row: Callable[..., dict]
    lookup_upload: Callable[..., dict | None]
    mark_document_parse_error: Callable[..., None]
    persist_indexability: Callable[..., bool]
    persist_upload_task: Callable[..., None]
    process_uploaded_document: Callable[..., None]
    recover_upload_task_from_document: Callable[..., dict | None]
    refresh_vector_title_context: Callable[..., None]
    run_document_parse_task: Callable[..., None]
    run_markdown_upload_task: Callable[..., None]
    run_voice_note_task: Callable[..., None]
    schedule_upload: Callable[..., DocumentUploadResponse]
    set_document_parse_status: Callable[..., None]
    to_upload_task_item: Callable[..., DocumentParseTaskItem]
    update_document_after_parse: Callable[..., None]
    update_upload_task: Callable[..., dict | None]
    vectorize_document_content: Callable[..., dict[str, int | str] | None]


def persist_indexability(deps: DocumentParseDeps, client, doc_id, level: str, override: bool = False) -> bool:
    try:
        result = client.table("documents").update({
            "indexability_level": level, "indexability_override": override,
        }).eq("id", str(doc_id)).execute()
        return bool(result.data)
    except Exception as exc:
        if not deps.missing_source_columns(exc):
            deps.logger.warning("Could not persist indexability: doc_id=%s", doc_id)
        return False


def find_existing_link_document(
    deps: DocumentParseDeps,
    *,
    client,
    device_uuid: str,
    source_url: str,
) -> dict | None:
    for candidate in deps.link_url_lookup_candidates(source_url):
        try:
            result = (
                client.table("documents")
                .select("id, device_uuid, title, raw_content, source_url, created_at, updated_at, document_type, parse_status")
                .eq("device_uuid", device_uuid)
                .eq("source_url", candidate)
                .limit(1)
                .execute()
            )
        except Exception as exc:
            deps.logger.warning("link document dedupe lookup failed, continuing with insert: %s", exc)
            return None
        data = result.data or []
        if data:
            return data[0]
    return None


def refresh_vector_title_context(
    deps: DocumentParseDeps,
    *, device_uuid: str, doc_id: str, old_title: str, new_title: str
) -> None:
    """Swap old->new title in stored chunk ``section_title`` + ``content``, reusing embeddings.

    The title is baked into each chunk's ``section_title`` metadata and into the
    leading line of the chunk ``content`` (the `# title` section-context prefix),
    both of which surface in inline RAG / 联想 snippets. We refresh just those
    stored fields and pass the EXISTING embeddings back unchanged, so there is no
    re-embedding (zero quota) and no risk of the default embedding function
    recomputing wrong-dimension vectors. Best-effort: a vector-store hiccup must
    not fail the rename (Supabase title is already updated, and the client still
    resolves its displayed title from the documents cache).
    """
    if not old_title:
        return
    try:
        collection = deps.get_or_create_collection()
        existing = collection.get(
            where={"$and": [{"device_uuid": device_uuid}, {"doc_id": doc_id}]},
            include=["embeddings", "documents", "metadatas"],
        )
        # Chroma returns embeddings as a numpy array; never apply truthiness/`or []`
        # to it (ambiguous for >1 element). Normalize each field via an explicit
        # None check, and emit plain float lists back to update().
        ids = existing.get("ids")
        embeddings = existing.get("embeddings")
        documents = existing.get("documents")
        metadatas = existing.get("metadatas")
        ids = list(ids) if ids is not None else []
        embeddings = list(embeddings) if embeddings is not None else []
        documents = list(documents) if documents is not None else []
        metadatas = list(metadatas) if metadatas is not None else []

        upd_ids: list[str] = []
        upd_embeddings: list = []
        upd_documents: list[str] = []
        upd_metadatas: list[dict] = []
        for idx, chunk_id in enumerate(ids):
            if idx >= len(embeddings):
                break  # cannot safely update content without its embedding; skip refresh
            metadata = metadatas[idx] if idx < len(metadatas) and isinstance(metadatas[idx], dict) else {}
            if metadata.get("content_type") == "handwritten_index_card":
                continue
            old_section = str(metadata.get("section_title", "") or "")
            new_section = deps.rename_section_title(old_section, old_title, new_title)
            if new_section == old_section:
                continue  # this chunk does not carry the doc title
            content = str(documents[idx] if idx < len(documents) else "")
            new_content = (
                new_section + content[len(old_section):]
                if content.startswith(old_section + "\n")
                else content
            )
            upd_ids.append(str(chunk_id))
            upd_embeddings.append([float(value) for value in embeddings[idx]])
            upd_documents.append(new_content)
            upd_metadatas.append({**metadata, "section_title": new_section})

        if upd_ids:
            collection.update(
                ids=upd_ids,
                embeddings=upd_embeddings,
                documents=upd_documents,
                metadatas=upd_metadatas,
            )
            deps.clear_inline_rag_cache(device_uuid=device_uuid)
            deps.logger.info(
                "Refreshed vector title context: doc_id=%s chunks=%s (no re-embed)",
                doc_id,
                len(upd_ids),
            )
    except Exception:
        deps.logger.exception("Vector title-context refresh failed: doc_id=%s", doc_id)


def document_accepts_vectors(deps: DocumentParseDeps, *, device_uuid: str, doc_id: str) -> bool:
    client = deps.scoped_client(deps.get_supabase_client(), device_uuid)
    result = (
        client.table("documents")
        .select("id, parse_status")
        .eq("id", doc_id)
        .eq("device_uuid", device_uuid)
        .limit(1)
        .execute()
    )
    rows = result.data or []
    return bool(rows) and str(rows[0].get("parse_status") or "") != "deleting"


def current_document_title(deps: DocumentParseDeps, *, device_uuid: str, doc_id: str) -> str:
    client = deps.scoped_client(deps.get_supabase_client(), device_uuid)
    result = (
        client.table("documents")
        .select("title")
        .eq("id", doc_id)
        .eq("device_uuid", device_uuid)
        .limit(1)
        .execute()
    )
    rows = result.data or []
    return str(rows[0].get("title") or "").strip() if rows else ""


def chunk_and_store_with_retry(
    deps: DocumentParseDeps,
    *,
    markdown_text: str,
    device_uuid: str,
    doc_id: str,
    source_url: str = "",
    image_assets: list[dict] | None = None,
    block_anchors: list[ParsedBlockAnchor] | None = None,
) -> dict[str, int | str]:
    last_error: Exception | None = None
    for attempt in range(1, deps.document_vectorize_max_attempts + 1):
        vectors_written = False
        try:
            if not deps.document_accepts_vectors(device_uuid=device_uuid, doc_id=doc_id):
                raise RuntimeError("Document was deleted before vectorization")
            try:
                title_before = deps.current_document_title(device_uuid=device_uuid, doc_id=doc_id)
            except Exception:
                title_before = ""
            chunk_kwargs: dict[str, Any] = {
                "markdown_text": markdown_text,
                "device_uuid": device_uuid,
                "doc_id": doc_id,
                "source_url": source_url,
                "image_assets": image_assets,
                "block_anchors": block_anchors,
            }
            scoped = None
            try:
                scoped = deps.scoped_client(deps.get_supabase_client(), device_uuid)
            except Exception:
                scoped = None
            try:
                if scoped is not None:
                    result = deps.chunk_and_store(**chunk_kwargs, client=scoped)
                else:
                    result = deps.chunk_and_store(**chunk_kwargs)
            except TypeError as exc:
                if "unexpected keyword argument 'client'" not in str(exc):
                    raise
                result = deps.chunk_and_store(**chunk_kwargs)
            vectors_written = True
            if not deps.document_accepts_vectors(device_uuid=device_uuid, doc_id=doc_id):
                deps.delete_document_vectors(device_uuid=device_uuid, doc_id=doc_id)
                raise RuntimeError("Document was deleted during vectorization")
            if title_before:
                title_after = deps.current_document_title(device_uuid=device_uuid, doc_id=doc_id)
                if title_after and title_after != title_before:
                    deps.refresh_vector_title_context(
                        device_uuid=device_uuid, doc_id=doc_id,
                        old_title=title_before, new_title=title_after,
                    )
            return result
        except Exception as exc:
            last_error = exc
            if attempt >= deps.document_vectorize_max_attempts:
                break
            deps.logger.warning(
                "Document vectorization attempt failed; retrying once: doc_id=%s attempt=%s/%s error=%s",
                doc_id,
                attempt,
                deps.document_vectorize_max_attempts,
                exc,
            )
        finally:
            if vectors_written:
                deps.clear_inline_rag_cache(device_uuid=device_uuid)
    assert last_error is not None
    raise last_error


def vectorize_document_content(
    deps: DocumentParseDeps,
    *,
    markdown_text: str,
    device_uuid: str,
    doc_id: str,
    source_url: str = "",
    image_assets: list[dict] | None = None,
    block_anchors: list[ParsedBlockAnchor] | None = None,
) -> dict[str, int | str] | None:
    if not markdown_text.strip():
        deps.logger.info("Skip vectorization for empty document: doc_id=%s", doc_id)
        return None
    try:
        result = deps.chunk_and_store_with_retry(
            markdown_text=markdown_text,
            device_uuid=device_uuid,
            doc_id=doc_id,
            source_url=source_url,
            image_assets=image_assets,
            block_anchors=block_anchors,
        )
        deps.logger.info(
            "Document vectorization completed: doc_id=%s chunk_count=%s collection_count=%s",
            doc_id,
            result["chunk_count"],
            result["collection_count"],
        )
        return result
    except Exception:
        deps.logger.exception("Document vectorization failed: doc_id=%s", doc_id)
        return None


def run_voice_note_task(
    deps: DocumentParseDeps,
    *,
    doc_id: str,
    device_uuid: str,
    title: str,
    original_name: str,
    safe_duration: int,
    trimmed_note: str,
    local_path: str,
    background_job_id: str | None = None,
    hosts: list[str] | None = None,
) -> None:
    path = deps.path(local_path)
    client = deps.scoped_client(deps.get_supabase_client(), device_uuid)
    deps.mark_background_job_processing(
        client=client,
        device_uuid=device_uuid,
        job_id=background_job_id,
        job_type=deps.background_job_document_parse,
        resource_id=doc_id,
    )
    audio_url: str | None = None
    persisted = False
    try:
        audio_url = deps.upload_file(
            path,
            f"voice-notes/{device_uuid}/{deps.datetime.now(timezone.utc).strftime('%Y%m%d-%H%M%S')}-"
            f"{deps.uuid_lib.uuid4().hex[:12]}{path.suffix.lower() or '.webm'}",
        )
        transcript_text: str | None = None
        summary_text: str | None = None
        try:
            transcript_text = deps.transcribe_voice_note(audio_path=path)
        except Exception as exc:
            deps.logger.warning("Voice note ASR failed, fallback to metadata-only content: %s", exc)

        if transcript_text:
            try:
                summary_text = deps.summarize_voice_note_transcript(transcript_text)
            except Exception as exc:
                deps.logger.warning("Voice note summary failed, fallback without AI summary: %s", exc)

        raw_content = deps.build_voice_note_raw_content(
            duration_sec=safe_duration,
            audio_url=audio_url,
            transcript_text=transcript_text,
            summary_text=summary_text,
            note=trimmed_note or None,
        )

        deps.update_document_after_parse(
            client=client,
            doc_id=doc_id,
            device_uuid=device_uuid,
            title=title,
            raw_content=raw_content,
            source_url=None,
            document_type="voice_note",
            parse_status="ready",
            source_file_name=original_name,
            indexability_level="caution",
        )
        persisted = True
        if not deps.document_accepts_vectors(device_uuid=device_uuid, doc_id=doc_id):
            deps.delete_document_source_objects(
                client=client,
                device_uuid=device_uuid,
                document={"id": doc_id, "document_type": "voice_note", "raw_content": raw_content},
            )
            raise RuntimeError("Voice note was deleted during processing")
        vector_result = deps.vectorize_document_content(
            markdown_text=raw_content,
            device_uuid=device_uuid,
            doc_id=doc_id,
            source_url=f"local://voice-notes/{original_name}",
        )
        rag_status = "ready" if vector_result else "failed"
        deps.mark_background_job_ready(
            client=client,
            device_uuid=device_uuid,
            job_id=background_job_id,
            job_type=deps.background_job_document_parse,
            resource_id=doc_id,
            metadata={
                "source_file_name": original_name,
                "provider": "voice_note",
                "rag_status": rag_status,
                "vector_chunk_count": int(vector_result["chunk_count"]) if vector_result else None,
                "audio_url": audio_url,
            },
        )
    except Exception as exc:
        if audio_url and not persisted:
            try:
                deps.delete_or_queue_public_object(
                    client=client, device_uuid=device_uuid, object_url=audio_url,
                    allowed_prefix=f"voice-notes/{device_uuid}/", source_type="voice_note", source_id=doc_id,
                )
            except Exception:
                deps.logger.warning("Could not clean up unpersisted voice note: doc_id=%s", doc_id)
        deps.mark_document_parse_error(client=client, doc_id=doc_id, device_uuid=device_uuid)
        deps.mark_background_job_failed(
            client=client,
            device_uuid=device_uuid,
            job_id=background_job_id,
            job_type=deps.background_job_document_parse,
            resource_id=doc_id,
            error_code="VOICE_NOTE_FAILED",
            error_message=str(exc).strip()[:500] or "Voice note processing failed",
        )
        deps.logger.exception("Voice note async processing failed: doc_id=%s", doc_id)
    finally:
        try:
            if path.exists():
                path.unlink()
        except OSError:
            deps.logger.warning("Failed to remove temporary voice note file: %s", path)


def persist_upload_task(deps: DocumentParseDeps, task: dict) -> None:
    with deps.upload_tasks_lock:
        task_id = task["task_id"]
        deps.upload_tasks[task_id] = task
        deps.upload_tasks.move_to_end(task_id)
        while len(deps.upload_tasks) > deps.max_upload_tasks:
            oldest = next((key for key, item in deps.upload_tasks.items()
                           if item.get("status") in {"ready", "failed"}), next(iter(deps.upload_tasks)))
            del deps.upload_tasks[oldest]


def get_upload_task(deps: DocumentParseDeps, task_id: str) -> dict | None:
    with deps.upload_tasks_lock:
        task = deps.upload_tasks.get(task_id)
        return dict(task) if task else None


def recover_upload_task_from_document(deps: DocumentParseDeps, *, task_id: str, device_uuid: str) -> dict | None:
    """Recover upload task state from the persisted document row after process restart.

    New upload tasks use doc_id as task_id. If the process-local task dictionary is
    empty after restart, the frontend can still poll this endpoint and get a stable
    status derived from documents.parse_status instead of a misleading 404.
    """
    try:
        client = deps.scoped_client(deps.get_supabase_client(), device_uuid)
        result = (
            client.table("documents")
            .select("id, device_uuid, source_file_name, document_type, parse_status, created_at, updated_at")
            .eq("id", task_id)
            .eq("device_uuid", device_uuid)
            .limit(1)
            .execute()
        )
    except Exception as exc:
        deps.logger.warning("Upload task recovery lookup failed: task_id=%s error=%s", task_id, exc)
        return None

    rows = result.data or []
    if not rows:
        return None

    row = rows[0]
    job = deps.get_latest_background_job(
        client=client,
        device_uuid=device_uuid,
        job_type=deps.background_job_document_parse,
        resource_id=task_id,
    )
    job_metadata = job.get("metadata") if isinstance(job, dict) and isinstance(job.get("metadata"), dict) else {}
    parse_status = str(row.get("parse_status") or "pending").strip().lower()
    if parse_status == "ready":
        status = "ready"
        # Parsed content is readable even when embedding failed or is pending.
        rag_status = str(job_metadata.get("rag_status") or "failed").strip().lower()
        if rag_status not in {"ready", "failed", "processing", "skipped"}:
            rag_status = "failed"
    elif parse_status == "error":
        status = "failed"
        rag_status = "failed"
    elif parse_status == "processing":
        status = "processing"
        rag_status = "processing"
    else:
        job_status = str(job.get("status") if isinstance(job, dict) else "").strip().lower()
        if job_status in {"processing", "ready", "failed"}:
            status = "failed" if job_status == "failed" else job_status
        else:
            status = "pending"
        rag_status = str(job_metadata.get("rag_status") or status).strip() or status

    document_type = str(row.get("document_type") or "").strip().lower()
    recovered = {
        "recovered_from_document": True,
        "task_id": task_id,
        "doc_id": str(row.get("id") or task_id),
        "device_uuid": device_uuid,
        "source_file_name": row.get("source_file_name") or job_metadata.get("source_file_name") or "uploaded-document",
        "status": status,
        "rag_status": rag_status,
        "provider": job_metadata.get("provider") or (deps.markdown_upload_provider if document_type == "markdown" else deps.document_upload_provider),
        "provider_task_id": job_metadata.get("provider_task_id"),
        "provider_batch_id": job_metadata.get("provider_batch_id"),
        "vector_chunk_count": job_metadata.get("vector_chunk_count"),
        "vector_collection_count": job_metadata.get("vector_collection_count"),
        "error_message": job.get("error_message") if isinstance(job, dict) else ("文件解析失败" if status == "failed" else None),
        "created_at": (job.get("created_at") if isinstance(job, dict) else None) or row.get("created_at") or deps.utc_now_iso(),
        "updated_at": (job.get("updated_at") if isinstance(job, dict) else None) or row.get("updated_at") or row.get("created_at") or deps.utc_now_iso(),
    }
    deps.persist_upload_task(recovered)
    return recovered


def fail_stale_document_parse_jobs(deps: DocumentParseDeps, client, device_uuid: str) -> int:
    """Fail stale parse jobs that cannot be replayed after temp files are gone."""
    claimed = deps.claim_stale_background_jobs_for_replay(
        client=client,
        device_uuid=device_uuid,
        job_type=deps.background_job_document_parse,
        stale_minutes=deps.document_parse_stale_minutes,
        limit=10,
    )
    failed = 0
    for job in claimed:
        doc_id = str(job.get("resource_id") or "").strip()
        job_id = str(job.get("id") or "").strip() or None
        if not doc_id:
            continue
        try:
            current = (
                client.table("documents")
                .select("id, parse_status")
                .eq("id", doc_id)
                .eq("device_uuid", device_uuid)
                .limit(1)
                .execute()
                .data
                or []
            )
            if current and str(current[0].get("parse_status") or "").lower() == "ready":
                deps.mark_background_job_ready(
                    client=client,
                    device_uuid=device_uuid,
                    job_id=job_id,
                    job_type=deps.background_job_document_parse,
                    resource_id=doc_id,
                    metadata=job.get("metadata") if isinstance(job.get("metadata"), dict) else None,
                )
                deps.update_upload_task(doc_id, status="ready", rag_status=None, error_message=None)
                continue
            deps.mark_document_parse_error(client=client, doc_id=doc_id, device_uuid=device_uuid)
            deps.mark_background_job_failed(
                client=client,
                device_uuid=device_uuid,
                job_id=job_id,
                job_type=deps.background_job_document_parse,
                resource_id=doc_id,
                error_code=deps.document_parse_error_stale,
                error_message=deps.document_parse_stale_message,
                metadata=job.get("metadata") if isinstance(job.get("metadata"), dict) else None,
            )
            deps.update_upload_task(
                doc_id,
                status="failed",
                rag_status="failed",
                error_message=deps.document_parse_stale_message,
            )
            failed += 1
        except Exception:
            deps.logger.exception("Failed to mark stale document parse job failed: doc_id=%s", doc_id)
    return failed


def update_upload_task(deps: DocumentParseDeps, task_id: str, **changes) -> dict | None:
    with deps.upload_tasks_lock:
        task = deps.upload_tasks.get(task_id)
        if not task:
            return None
        task.update(changes)
        deps.upload_tasks.move_to_end(task_id)
        task["updated_at"] = deps.utc_now_iso()
        return dict(task)


def to_upload_task_item(deps: DocumentParseDeps, task: dict) -> DocumentParseTaskItem:
    return DocumentParseTaskItem(
        task_id=task["task_id"],
        doc_id=task["doc_id"],
        device_uuid=task["device_uuid"],
        source_file_name=task["source_file_name"],
        status=task["status"],
        rag_status=task.get("rag_status"),
        provider=task.get("provider", deps.document_upload_provider),
        provider_task_id=task.get("provider_task_id"),
        provider_batch_id=task.get("provider_batch_id"),
        vector_chunk_count=task.get("vector_chunk_count"),
        vector_collection_count=task.get("vector_collection_count"),
        error_message=task.get("error_message"),
        created_at=task["created_at"],
        updated_at=task["updated_at"],
    )


def build_idempotency_fingerprint(operation: str, payload: dict[str, Any]) -> str:
    canonical = json.dumps(
        {"operation": operation, "payload": payload},
        ensure_ascii=False,
        sort_keys=True,
        separators=(",", ":"),
        default=str,
    )
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def _is_missing_idempotency_metadata_column(exc: Exception) -> bool:
    message = str(exc).lower()
    return "idempotency_operation" in message or "idempotency_fingerprint" in message


def _assert_idempotency_match(
    row: dict | None,
    *,
    expected_operation: str | None,
    expected_fingerprint: str | None,
) -> None:
    if not row or not expected_operation or not expected_fingerprint:
        return
    stored_op = row.get("idempotency_operation")
    stored_fp = row.get("idempotency_fingerprint")
    if (stored_op is not None and stored_op != expected_operation) or (
        stored_fp is not None and stored_fp != expected_fingerprint
    ):
        raise HTTPException(
            status_code=409,
            detail={
                "code": "idempotency_key_conflict",
                "message": "Idempotency key already used with different request payload",
            },
        )


def _lookup_idempotent_document(
    deps: DocumentParseDeps,
    *,
    client,
    device_uuid: str,
    key: str | None,
    operation: str | None = None,
    fingerprint: str | None = None,
) -> dict | None:
    if not key:
        return None
    try:
        replay = deps.find_idempotent_document(
            client=client,
            device_uuid=device_uuid,
            key=key,
            idempotency_operation=operation,
            idempotency_fingerprint=fingerprint,
        )
    except TypeError:
        replay = deps.find_idempotent_document(client=client, device_uuid=device_uuid, key=key)
    _assert_idempotency_match(
        replay,
        expected_operation=operation,
        expected_fingerprint=fingerprint,
    )
    return replay


def insert_document_row(
    deps: DocumentParseDeps,
    *,
    client,
    device_uuid: str,
    title: str,
    raw_content: str,
    source_url: str | None = None,
    document_type: str,
    parse_status: str,
    source_file_name: str | None = None,
    image_assets: list[dict] | None = None,
    quality_status: str | None = None,
    quality_reason: str | None = None,
    quality_reason_code: str | None = None,
    idempotency_key: str | None = None,
    idempotency_operation: str | None = None,
    idempotency_fingerprint: str | None = None,
    document_purpose: DocumentPurpose | None = None,
) -> dict:
    payload = {
        "device_uuid": device_uuid,
        "title": title,
        "raw_content": raw_content,
        "source_url": source_url,
        "document_type": document_type,
        "parse_status": parse_status,
        "source_file_name": source_file_name,
        "image_assets": image_assets or [],
        "quality_status": quality_status,
        "quality_reason": quality_reason,
        "quality_reason_code": quality_reason_code,
        "updated_at": deps.utc_now_iso(),
    }
    if idempotency_key:
        payload["idempotency_key"] = idempotency_key
        if idempotency_operation:
            payload["idempotency_operation"] = idempotency_operation
        if idempotency_fingerprint:
            payload["idempotency_fingerprint"] = idempotency_fingerprint
    if document_purpose is not None:
        payload["document_purpose"] = document_purpose
    try:
        try:
            result = client.table("documents").insert(payload).execute()
        except Exception as exc:
            retried = False
            if document_purpose is not None and deps.missing_source_columns(exc) and "document_purpose" in str(exc).lower():
                payload.pop("document_purpose", None)
                retried = True
            if _is_missing_idempotency_metadata_column(exc):
                payload.pop("idempotency_operation", None)
                payload.pop("idempotency_fingerprint", None)
                retried = True
            if not retried:
                raise
            result = client.table("documents").insert(payload).execute()
    except Exception as exc:
        if "23505" in str(exc) or "documents_device_idempotency_key" in str(exc) or "documents_device_link_source_url" in str(exc):
            replay = _lookup_idempotent_document(
                deps,
                client=client,
                device_uuid=device_uuid,
                key=idempotency_key,
                operation=idempotency_operation,
                fingerprint=idempotency_fingerprint,
            )
            if not replay and document_type in ("link", "arxiv_html") and source_url:
                replay = deps.find_existing_link_document(client=client, device_uuid=device_uuid, source_url=source_url)
            if replay:
                return {**replay, "_idempotent_replay": True}
        if not deps.has_missing_document_parse_columns(exc):
            raise
        deps.logger.warning(
            "documents parse metadata columns missing, falling back to legacy insert. "
            "Run migration 007_add_documents_parse_metadata.sql to finish Quest 7.3."
        )
        result = (
            client.table("documents")
            .insert(
                {
                    "device_uuid": device_uuid,
                    "title": title,
                    "raw_content": raw_content,
                }
            )
            .execute()
        )
    data = result.data or []
    if not data:
        raise HTTPException(status_code=500, detail="Failed to create document")
    created = data[0]
    created.setdefault("document_type", document_type)
    created.setdefault("parse_status", parse_status)
    created.setdefault("source_url", source_url)
    created.setdefault("source_file_name", source_file_name)
    created.setdefault("image_assets", image_assets or [])
    created.setdefault("quality_status", quality_status)
    created.setdefault("quality_reason", quality_reason)
    created.setdefault("quality_reason_code", quality_reason_code)
    created.setdefault("updated_at", created.get("created_at"))
    return created


def find_idempotent_document(
    deps: DocumentParseDeps,
    *,
    client,
    device_uuid: str,
    key: str | None,
    idempotency_operation: str | None = None,
    idempotency_fingerprint: str | None = None,
) -> dict | None:
    if not key:
        return None
    fields_with_fp = (
        "id, device_uuid, title, source_url, document_type, parse_status, source_file_name, "
        "created_at, idempotency_operation, idempotency_fingerprint"
    )
    fields_legacy = (
        "id, device_uuid, title, source_url, document_type, parse_status, source_file_name, created_at"
    )
    try:
        result = (
            client.table("documents")
            .select(fields_with_fp)
            .eq("device_uuid", device_uuid)
            .eq("idempotency_key", key)
            .limit(1)
            .execute()
        )
    except Exception as exc:
        if not _is_missing_idempotency_metadata_column(exc):
            raise
        result = (
            client.table("documents")
            .select(fields_legacy)
            .eq("device_uuid", device_uuid)
            .eq("idempotency_key", key)
            .limit(1)
            .execute()
        )
    row = (result.data or [None])[0]
    _assert_idempotency_match(
        row,
        expected_operation=idempotency_operation,
        expected_fingerprint=idempotency_fingerprint,
    )
    return row


def update_document_after_parse(
    deps: DocumentParseDeps,
    *,
    client,
    doc_id: str,
    device_uuid: str,
    title: str,
    raw_content: str,
    source_url: str | None,
    document_type: str,
    parse_status: str,
    source_file_name: str | None,
    image_assets: list[dict] | None = None,
    indexability_level: str,
    indexability_override: bool = False,
) -> None:
    payload = {
        "title": title,
        "raw_content": raw_content,
        "source_url": source_url,
        "document_type": document_type,
        "parse_status": parse_status,
        "source_file_name": source_file_name,
        "image_assets": image_assets or [],
        "updated_at": deps.utc_now_iso(),
    }

    def persist(values):
        (
            client.table("documents")
            .update(values)
            .eq("id", doc_id)
            .eq("device_uuid", device_uuid)
            .neq("parse_status", "deleting")
            .execute()
        )

    try:
        try:
            persist({**payload, "indexability_level": indexability_level, "indexability_override": indexability_override})
        except Exception as exc:
            if not deps.missing_source_columns(exc):
                raise
            persist(payload)
    except Exception as exc:
        if not deps.has_missing_document_parse_columns(exc):
            raise
        deps.logger.warning(
            "documents parse metadata columns missing, falling back to legacy update. "
            "Run migration 007_add_documents_parse_metadata.sql to finish Quest 7.3."
        )
        (
            client.table("documents")
            .update(
                {
                    "title": title,
                    "raw_content": raw_content,
                }
            )
            .eq("id", doc_id)
            .eq("device_uuid", device_uuid)
            .execute()
        )


def mark_document_parse_error(
    deps: DocumentParseDeps,
    *,
    client,
    doc_id: str,
    device_uuid: str,
) -> None:
    try:
        (
            client.table("documents")
            .update(
                {
                    "parse_status": "error",
                    "updated_at": deps.utc_now_iso(),
                }
            )
            .eq("id", doc_id)
            .eq("device_uuid", device_uuid)
            .in_("parse_status", ["pending", "processing"])
            .execute()
        )
    except Exception as exc:
        if deps.has_missing_document_parse_columns(exc):
            deps.logger.warning(
                "documents parse metadata columns missing, skip marking parse error. "
                "Run migration 007_add_documents_parse_metadata.sql to finish Quest 7.3."
            )
            return
        raise


def set_document_parse_status(
    deps: DocumentParseDeps,
    *,
    client,
    doc_id: str,
    device_uuid: str,
    parse_status: str,
) -> None:
    try:
        (
            client.table("documents")
            .update(
                {
                    "parse_status": parse_status,
                    "updated_at": deps.utc_now_iso(),
                }
            )
            .eq("id", doc_id)
            .eq("device_uuid", device_uuid)
            .neq("parse_status", "deleting")
            .execute()
        )
    except Exception as exc:
        if deps.has_missing_document_parse_columns(exc):
            deps.logger.warning(
                "documents parse metadata columns missing, skip marking parse_status=%s. "
                "Run migration 007_add_documents_parse_metadata.sql to finish Quest 7.3.",
                parse_status,
            )
            return
        raise


def run_document_parse_task(
    deps: DocumentParseDeps,
    *,
    task_id: str,
    doc_id: str,
    device_uuid: str,
    local_path: str,
    background_job_id: str | None = None,
    hosts: list[str] | None = None,
    force_index: bool = False,
) -> None:
    path = deps.path(local_path)
    deps.update_upload_task(task_id, status="processing")
    deps.mark_background_job_processing(
        client=deps.scoped_client(deps.get_supabase_client(), device_uuid),
        device_uuid=device_uuid,
        job_id=background_job_id,
        job_type=deps.background_job_document_parse,
        resource_id=doc_id,
    )
    try:
        deps.set_document_parse_status(
            client=deps.scoped_client(deps.get_supabase_client(), device_uuid),
            doc_id=doc_id,
            device_uuid=device_uuid,
            parse_status="processing",
        )
    except Exception:
        deps.logger.exception("Failed to mark document parse_status=processing: doc_id=%s", doc_id)
    try:
        task_snapshot = deps.get_upload_task(task_id) or {}
        source_file_name = task_snapshot.get("source_file_name", path.name)
        document_type = deps.infer_document_type(str(source_file_name))
        is_scanned_pdf = document_type == "pdf" and deps.detect_scanned_pdf(path)
        parsed = deps.parse_with_provider(
            path, is_scanned_or_image=(document_type == "image" or is_scanned_pdf), data_id=doc_id,
            mineru_parse_fn=deps.parse_local_document, keep_zip=True,
        )
        normalized_markdown = deps.normalize_mineru_markdown(parsed.markdown_text)
        if document_type == "pdf" and "\ufffd" in normalized_markdown:
            normalized_markdown = repair_pdf_replacement_chars(normalized_markdown, path)
        block_anchors = parsed.block_anchors
        blocks_meta = [anchor.to_dict() for anchor in block_anchors]
        provider_ids = {"provider": parsed.provider, "provider_task_id": parsed.provider_task_id,
                        "provider_batch_id": parsed.provider_batch_id}
        image_assets_metadata: list[dict] = []
        if parsed.provider == "mineru" and parsed.raw_task_result is not None:
            try:
                image_upload_result = deps.upload_image_assets_from_task_result(
                    parsed.raw_task_result, device_uuid=device_uuid,
                )
                normalized_markdown = deps.rewrite_markdown_image_urls(
                    normalized_markdown,
                    image_upload_result.uploaded_assets,
                )
                image_assets_metadata = [
                    {
                        "index": asset.index,
                        "page_index": asset.page_index,
                        "relative_path": asset.relative_path,
                        "image_url": asset.public_url,
                        "caption": asset.caption,
                        "footnote": asset.footnote,
                        "bbox": asset.bbox,
                    }
                    for asset in image_upload_result.uploaded_assets
                ]
            except Exception as image_exc:
                deps.logger.warning(
                    "MinerU image asset upload skipped: task_id=%s doc_id=%s reason=%s",
                    task_id,
                    doc_id,
                    image_exc,
                )
        title = deps.extract_title_from_markdown(
            normalized_markdown,
            fallback_title=deps.normalize_uploaded_title(str(source_file_name)),
        )
        client = deps.scoped_client(deps.get_supabase_client(), device_uuid)
        assessment = deps.evaluate_indexability(
            parser_provider=parsed.provider, is_scanned_pdf=is_scanned_pdf,
            document_type=document_type, parse_status="ready", raw_content=normalized_markdown,
            source_file_name=str(source_file_name), image_assets=image_assets_metadata,
        )
        deps.update_document_after_parse(
            client=client,
            doc_id=doc_id,
            device_uuid=device_uuid,
            title=title,
            raw_content=normalized_markdown,
            source_url=f"local://uploaded/{source_file_name}",
            document_type=document_type,
            parse_status="ready",
            source_file_name=str(source_file_name),
            image_assets=image_assets_metadata,
            indexability_level=assessment.level,
            indexability_override=force_index and assessment.level == "blocked",
        )
        if not deps.document_accepts_vectors(device_uuid=device_uuid, doc_id=doc_id):
            deps.delete_document_source_objects(
                client=deps.scoped_client(deps.get_supabase_client(), device_uuid),
                device_uuid=device_uuid,
                document={"id": doc_id, "image_assets": image_assets_metadata},
            )
            raise RuntimeError("Document was deleted during parsing")
        try:
            client.table("documents").update({
                "parser_provider": parsed.provider, "structured_blocks_meta": blocks_meta,
            }).eq("id", doc_id).execute()
        except Exception as exc:
            if not deps.missing_source_columns(exc):
                deps.logger.warning("Could not persist parser metadata: doc_id=%s", doc_id)
        if deps.should_skip_vectorization(assessment, indexability_override=force_index):
            deps.update_upload_task(task_id, status="ready", rag_status="skipped", error_message=None, **provider_ids)
            deps.mark_background_job_ready(
                client=client, device_uuid=device_uuid, job_id=background_job_id,
                job_type=deps.background_job_document_parse, resource_id=doc_id,
                metadata={
                    **provider_ids, "source_file_name": source_file_name,
                    "rag_status": "skipped", "indexability_level": assessment.level,
                    "indexability_reason_code": assessment.reason_code,
                },
            )
            return
        deps.update_upload_task(task_id, rag_status="processing")
        try:
            vector_result = deps.chunk_and_store_with_retry(
                markdown_text=normalized_markdown,
                device_uuid=device_uuid,
                doc_id=doc_id,
                source_url=f"local://uploaded/{source_file_name}",
                image_assets=image_assets_metadata,
                block_anchors=block_anchors,
            )
            deps.update_upload_task(
                task_id,
                rag_status="ready",
                vector_chunk_count=int(vector_result["chunk_count"]),
                vector_collection_count=int(vector_result["collection_count"]),
                error_message=None,
            )
            deps.mark_background_job_ready(
                client=deps.scoped_client(deps.get_supabase_client(), device_uuid),
                device_uuid=device_uuid,
                job_id=background_job_id,
                job_type=deps.background_job_document_parse,
                resource_id=doc_id,
                metadata={
                    "source_file_name": source_file_name,
                    **provider_ids,
                    "rag_status": "ready",
                    "vector_chunk_count": int(vector_result["chunk_count"]),
                    "vector_collection_count": int(vector_result["collection_count"]),
                },
            )
            deps.logger.info(
                "Document upload vectorization completed: task_id=%s doc_id=%s chunk_count=%s collection_count=%s image_ref_count=%s",
                task_id,
                doc_id,
                vector_result["chunk_count"],
                vector_result["collection_count"],
                len(image_assets_metadata),
            )
        except Exception as vector_exc:
            vector_message = _sanitize_task_error(vector_exc, fallback="Vectorization failed")
            deps.update_upload_task(
                task_id,
                rag_status="failed",
                error_message=vector_message,
            )
            deps.mark_background_job_ready(
                client=deps.scoped_client(deps.get_supabase_client(), device_uuid),
                device_uuid=device_uuid,
                job_id=background_job_id,
                job_type=deps.background_job_document_parse,
                resource_id=doc_id,
                metadata={
                    "source_file_name": source_file_name,
                    **provider_ids,
                    "rag_status": "failed",
                    "error_message": vector_message,
                },
            )
            deps.logger.exception("Document upload vectorization failed: task_id=%s doc_id=%s", task_id, doc_id)
        deps.update_upload_task(
            task_id,
            status="ready",
            **provider_ids,
        )
        deps.logger.info(
            "Document upload parse completed: task_id=%s doc_id=%s batch_id=%s provider_task_id=%s markdown_chars=%s",
            task_id,
            doc_id,
            parsed.provider_batch_id,
            parsed.provider_task_id,
            len(normalized_markdown),
        )
    except Exception as exc:
        message = _sanitize_task_error(exc, fallback="MinerU parse failed")
        try:
            deps.mark_document_parse_error(
                client=deps.scoped_client(deps.get_supabase_client(), device_uuid),
                doc_id=doc_id,
                device_uuid=device_uuid,
            )
        except Exception:
            deps.logger.exception("Failed to mark document parse_status=error: doc_id=%s", doc_id)
        deps.update_upload_task(task_id, status="failed", error_message=message)
        deps.mark_background_job_failed(
            client=deps.scoped_client(deps.get_supabase_client(), device_uuid),
            device_uuid=device_uuid,
            job_id=background_job_id,
            job_type=deps.background_job_document_parse,
            resource_id=doc_id,
            error_code="DOCUMENT_PARSE_FAILED",
            error_message=message,
        )
        deps.logger.exception("Document upload parse failed: task_id=%s doc_id=%s", task_id, doc_id)
    finally:
        raw_task_result = getattr(locals().get("parsed"), "raw_task_result", None)
        cleanup = getattr(raw_task_result, "cleanup_cached_zip", None)
        if cleanup is not None:
            cleanup()
        path.unlink(missing_ok=True)


def run_markdown_upload_task(
    deps: DocumentParseDeps,
    *,
    task_id: str,
    doc_id: str,
    device_uuid: str,
    local_path: str,
    background_job_id: str | None = None,
    hosts: list[str] | None = None,
) -> None:
    path = deps.path(local_path)
    deps.update_upload_task(task_id, status="processing", rag_status="processing")
    deps.mark_background_job_processing(
        client=deps.scoped_client(deps.get_supabase_client(), device_uuid),
        device_uuid=device_uuid,
        job_id=background_job_id,
        job_type=deps.background_job_document_parse,
        resource_id=doc_id,
    )
    try:
        deps.set_document_parse_status(
            client=deps.scoped_client(deps.get_supabase_client(), device_uuid),
            doc_id=doc_id,
            device_uuid=device_uuid,
            parse_status="processing",
        )
    except Exception:
        deps.logger.exception("Failed to mark markdown parse_status=processing: doc_id=%s", doc_id)
    try:
        task_snapshot = deps.get_upload_task(task_id) or {}
        source_file_name = str(task_snapshot.get("source_file_name", path.name))
        markdown_text = path.read_text(encoding="utf-8-sig")
        normalized_markdown = deps.normalize_mineru_markdown(markdown_text)
        title = deps.extract_title_from_markdown(
            normalized_markdown,
            fallback_title=deps.normalize_uploaded_title(source_file_name),
        )
        client = deps.scoped_client(deps.get_supabase_client(), device_uuid)
        deps.update_document_after_parse(
            client=client,
            doc_id=doc_id,
            device_uuid=device_uuid,
            title=title,
            raw_content=normalized_markdown,
            source_url=f"local://uploaded/{source_file_name}",
            document_type="markdown",
            parse_status="ready",
            source_file_name=source_file_name,
            image_assets=[],
            indexability_level="recommended",
        )
        vector_result = deps.vectorize_document_content(
            markdown_text=normalized_markdown,
            device_uuid=device_uuid,
            doc_id=doc_id,
            source_url=f"local://uploaded/{source_file_name}",
        )
        if vector_result:
            deps.update_upload_task(
                task_id,
                rag_status="ready",
                vector_chunk_count=int(vector_result["chunk_count"]),
                vector_collection_count=int(vector_result["collection_count"]),
                error_message=None,
            )
            deps.mark_background_job_ready(
                client=deps.scoped_client(deps.get_supabase_client(), device_uuid),
                device_uuid=device_uuid,
                job_id=background_job_id,
                job_type=deps.background_job_document_parse,
                resource_id=doc_id,
                metadata={
                    "source_file_name": source_file_name,
                    "provider": deps.markdown_upload_provider,
                    "rag_status": "ready",
                    "vector_chunk_count": int(vector_result["chunk_count"]),
                    "vector_collection_count": int(vector_result["collection_count"]),
                },
            )
        else:
            deps.update_upload_task(
                task_id,
                rag_status="failed",
                error_message="Markdown vectorization failed",
            )
            deps.mark_background_job_ready(
                client=deps.scoped_client(deps.get_supabase_client(), device_uuid),
                device_uuid=device_uuid,
                job_id=background_job_id,
                job_type=deps.background_job_document_parse,
                resource_id=doc_id,
                metadata={
                    "source_file_name": source_file_name,
                    "provider": deps.markdown_upload_provider,
                    "rag_status": "failed",
                    "error_message": "Markdown vectorization failed",
                },
            )
        deps.update_upload_task(task_id, status="ready")
        deps.logger.info(
            "Markdown upload completed: task_id=%s doc_id=%s markdown_chars=%s",
            task_id,
            doc_id,
            len(normalized_markdown),
        )
    except UnicodeDecodeError:
        message = "Markdown file must be UTF-8 encoded"
        try:
            deps.mark_document_parse_error(
                client=deps.scoped_client(deps.get_supabase_client(), device_uuid),
                doc_id=doc_id,
                device_uuid=device_uuid,
            )
        except Exception:
            deps.logger.exception("Failed to mark markdown parse_status=error: doc_id=%s", doc_id)
        deps.update_upload_task(task_id, status="failed", rag_status="failed", error_message=message)
        deps.mark_background_job_failed(
            client=deps.scoped_client(deps.get_supabase_client(), device_uuid),
            device_uuid=device_uuid,
            job_id=background_job_id,
            job_type=deps.background_job_document_parse,
            resource_id=doc_id,
            error_code="MARKDOWN_DECODE_FAILED",
            error_message=message,
        )
        deps.logger.exception("Markdown upload decode failed: task_id=%s doc_id=%s", task_id, doc_id)
    except Exception as exc:
        message = str(exc).strip()[:500] or "Markdown upload failed"
        try:
            deps.mark_document_parse_error(
                client=deps.scoped_client(deps.get_supabase_client(), device_uuid),
                doc_id=doc_id,
                device_uuid=device_uuid,
            )
        except Exception:
            deps.logger.exception("Failed to mark markdown parse_status=error: doc_id=%s", doc_id)
        deps.update_upload_task(task_id, status="failed", rag_status="failed", error_message=message)
        deps.mark_background_job_failed(
            client=deps.scoped_client(deps.get_supabase_client(), device_uuid),
            device_uuid=device_uuid,
            job_id=background_job_id,
            job_type=deps.background_job_document_parse,
            resource_id=doc_id,
            error_code="MARKDOWN_UPLOAD_FAILED",
            error_message=message,
        )
        deps.logger.exception("Markdown upload failed: task_id=%s doc_id=%s", task_id, doc_id)
    finally:
        path.unlink(missing_ok=True)


def create_document_sync(
    deps: DocumentParseDeps,
    payload: DocumentCreate,
    background_tasks: BackgroundTasks,
    device_uuid: str,
    idempotency_key: str | None,
) -> DocumentCreateResponse:
    try:
        client = deps.scoped_client(deps.get_supabase_client(), device_uuid)
        key = deps.normalize_idempotency_key(idempotency_key)
        operation = "create_text"
        fingerprint = build_idempotency_fingerprint(
            operation,
            {
                "title": payload.title,
                "raw_content": payload.raw_content,
                "document_purpose": payload.document_purpose,
            },
        )
        previous = _lookup_idempotent_document(
            deps,
            client=client,
            device_uuid=device_uuid,
            key=key,
            operation=operation,
            fingerprint=fingerprint,
        )
        if previous:
            return DocumentCreateResponse(doc_id=previous["id"])
        insert_kwargs = {
            "client": client,
            "device_uuid": device_uuid,
            "title": payload.title,
            "raw_content": payload.raw_content,
            "source_url": None,
            "document_type": "text",
            "document_purpose": payload.document_purpose,
            "parse_status": "ready",
            "idempotency_key": key,
        }
        try:
            created = deps.insert_document_row(
                **insert_kwargs,
                idempotency_operation=operation,
                idempotency_fingerprint=fingerprint,
            )
        except TypeError:
            created = deps.insert_document_row(**insert_kwargs)
        doc_id = str(created["id"])
        if not created.get("_idempotent_replay"):
            deps.persist_indexability(client, doc_id, "recommended")
            deps.schedule_background_task(background_tasks,
                deps.vectorize_document_content,
                markdown_text=deps.build_vector_markdown(payload.title, payload.raw_content),
                device_uuid=device_uuid,
                doc_id=doc_id,
                source_url="",
            )
        return DocumentCreateResponse(doc_id=created["id"])
    except HTTPException:
        raise
    except Exception as exc:
        raise deps.internal_error(exc, label="Create document failed") from exc


async def upload_voice_note(
    deps: DocumentParseDeps,
    background_tasks: BackgroundTasks,
    file: UploadFile,
    duration_sec: int,
    note: str,
    device_uuid: str,
    idempotency_key: str | None,
    document_purpose: DocumentPurpose | None = None,
) -> DocumentCreateResponse:
    """Upload a recorded voice note and persist a placeholder document row."""
    original_name = (file.filename or "").strip()
    if not original_name:
        raise HTTPException(status_code=400, detail="Voice note file must include a filename")

    suffix = deps.infer_voice_suffix(original_name, file.content_type)
    if suffix not in deps.voice_allowed_suffixes:
        detail = "Unsupported voice note type. Allowed suffixes: " + ", ".join(sorted(deps.voice_allowed_suffixes))
        raise HTTPException(status_code=400, detail=detail)

    safe_duration = max(1, min(duration_sec, 15 * 60))
    trimmed_note = note.strip()
    tmp_path: Path | None = None

    try:
        key = deps.normalize_idempotency_key(idempotency_key)
        operation = "upload_voice"
        fingerprint = build_idempotency_fingerprint(
            operation,
            {
                "file_name": original_name,
                "duration_sec": safe_duration,
                "note": trimmed_note,
                "document_purpose": document_purpose,
            },
        )
        def _lookup_upload():
            if not key:
                return None, None
            lookup_client = deps.scoped_client(deps.get_supabase_client(), device_uuid)
            return lookup_client, _lookup_idempotent_document(
                deps,
                client=lookup_client,
                device_uuid=device_uuid,
                key=key,
                operation=operation,
                fingerprint=fingerprint,
            )

        client, previous = await deps.anyio.to_thread.run_sync(_lookup_upload)
        if previous:
            return DocumentCreateResponse(doc_id=previous["id"])
        upload = await deps.store_validated_voice_upload(file, suffix=suffix)
        tmp_path = upload.path

        def _schedule_voice_upload() -> DocumentCreateResponse:
            nonlocal tmp_path
            local_client = client or deps.scoped_client(deps.get_supabase_client(), device_uuid)
            title = deps.datetime.now().strftime("闪录灵感｜%m月%d日 %H:%M")
            raw_content = deps.build_voice_note_raw_content(
                duration_sec=safe_duration,
                audio_url="",
                transcript_text=None,
                summary_text=None,
                note=trimmed_note or None,
            )
            insert_kwargs = {
                "client": local_client,
                "device_uuid": device_uuid,
                "title": title,
                "raw_content": raw_content,
                "source_url": None,
                "document_type": "voice_note",
                "parse_status": "processing",
                "source_file_name": original_name,
                "idempotency_key": key,
                "document_purpose": document_purpose,
            }
            try:
                created = deps.insert_document_row(
                    **insert_kwargs,
                    idempotency_operation=operation,
                    idempotency_fingerprint=fingerprint,
                )
            except TypeError:
                created = deps.insert_document_row(**insert_kwargs)
            doc_id = str(created["id"])
            if created.get("_idempotent_replay"):
                return DocumentCreateResponse(doc_id=doc_id)
            background_job_id = deps.create_background_job(
                client=local_client,
                device_uuid=device_uuid,
                job_type=deps.background_job_document_parse,
                resource_id=doc_id,
                metadata={
                    "source_file_name": original_name,
                    "provider": "voice_note",
                    "rag_status": "processing",
                },
            )
            deps.schedule_background_task(
                background_tasks,
                deps.run_voice_note_task,
                doc_id=doc_id,
                device_uuid=device_uuid,
                title=title,
                original_name=original_name,
                safe_duration=safe_duration,
                trimmed_note=trimmed_note,
                local_path=str(tmp_path),
                background_job_id=background_job_id,
            )
            tmp_path = None
            return DocumentCreateResponse(doc_id=doc_id)

        with deps.anyio.CancelScope(shield=True):
            return await deps.anyio.to_thread.run_sync(_schedule_voice_upload)
    except HTTPException:
        raise
    except Exception as exc:
        raise deps.internal_error(exc, label="Upload voice note failed") from exc
    finally:
        if tmp_path is not None:
            tmp_path.unlink(missing_ok=True)


def import_link_document_sync(
    deps: DocumentParseDeps,
    payload: DocumentLinkImportRequest,
    device_uuid: str,
    idempotency_key: str | None,
) -> DocumentLinkImportResponse:
    try:
        url = deps.normalize_link_url_for_storage(str(payload.url))
        client = deps.scoped_client(deps.get_supabase_client(), device_uuid)
        key = deps.normalize_idempotency_key(idempotency_key)
        operation = "import_link"
        fingerprint = build_idempotency_fingerprint(
            operation,
            {"url": url, "document_purpose": payload.document_purpose},
        )
        existing = _lookup_idempotent_document(
            deps,
            client=client,
            device_uuid=device_uuid,
            key=key,
            operation=operation,
            fingerprint=fingerprint,
        ) or deps.find_existing_link_document(
            client=client,
            device_uuid=device_uuid,
            source_url=url,
        )
        if existing:
            status = existing.get("parse_status") or "ready"
            quality_status = "degraded" if status == "degraded" else "ready"
            rag_status = "skipped" if status == "degraded" else None
            return DocumentLinkImportResponse(
                doc_id=existing["id"],
                status=status,
                document_type=existing.get("document_type") or "link",
                source_url=existing.get("source_url") or url,
                quality_status=quality_status,
                quality_reason=None,
                quality_reason_code=None,
                rag_status=rag_status,
                rag_error_code="quality_degraded_skipped" if rag_status == "skipped" else None,
                rag_error_message="网页质量不足，未加入知识库" if rag_status == "skipped" else None,
            )

        # Preserve the original string-only fetch hook for existing callers.
        if deps.fetch_clean_markdown is deps.default_markdown_fetch:
            markdown_raw, source_kind = deps.fetch_clean_markdown_with_source(url)
        else:
            markdown_raw, source_kind = deps.fetch_clean_markdown(url), "web"
        document_type = "arxiv_html" if source_kind == "arxiv_html" else "link"
        markdown = deps.normalize_mineru_markdown(markdown_raw)
        clean_result = deps.clean_web_markdown(markdown)
        readable_markdown = clean_result.clean_markdown or markdown
        title = deps.normalize_web_document_title(
            deps.extract_title_from_markdown(
                readable_markdown,
                fallback_title=deps.fallback_link_title(url),
            ),
            url,
        )
        quality = deps.inspect_web_markdown(readable_markdown, url)
        parse_status = "degraded" if quality.is_degraded else "ready"
        stored_markdown = (
            deps.build_degraded_web_markdown(source_url=url, title=title, quality=quality)
            if quality.is_degraded
            else readable_markdown
        )
        insert_kwargs = {
            "client": client,
            "device_uuid": device_uuid,
            "title": title,
            "raw_content": stored_markdown,
            "source_url": url,
            "document_type": document_type,
            "document_purpose": payload.document_purpose,
            "parse_status": parse_status,
            "quality_status": quality.status,
            "quality_reason": quality.reason,
            "quality_reason_code": quality.reason_code,
            "idempotency_key": key,
        }
        try:
            created = deps.insert_document_row(
                **insert_kwargs,
                idempotency_operation=operation,
                idempotency_fingerprint=fingerprint,
            )
        except TypeError:
            created = deps.insert_document_row(**insert_kwargs)
        if created.get("_idempotent_replay"):
            return DocumentLinkImportResponse(
                doc_id=created["id"],
                status=created.get("parse_status") or "ready",
                document_type=created.get("document_type") or "link",
                source_url=created.get("source_url") or url,
            )
        deps.persist_indexability(client, created["id"], "blocked" if quality.is_degraded else "recommended")
        vector_result = None
        rag_status = "skipped"
        rag_error_code = "quality_degraded_skipped"
        rag_error_message = "网页质量不足，未加入知识库"
        if not quality.is_degraded:
            vector_result = deps.vectorize_document_content(
                markdown_text=readable_markdown,
                device_uuid=device_uuid,
                doc_id=str(created["id"]),
                source_url=url,
            )
            if vector_result:
                rag_status = "ready"
                rag_error_code = None
                rag_error_message = None
            else:
                rag_status = "failed"
                rag_error_code = "unknown"
                rag_error_message = "网页可读，但暂未加入知识库"
        return DocumentLinkImportResponse(
            doc_id=created["id"],
            status=parse_status,
            document_type=document_type,
            source_url=url,
            quality_status=quality.status,
            quality_reason=quality.reason,
            quality_reason_code=quality.reason_code,
            rag_status=rag_status,
            rag_error_code=rag_error_code,
            rag_error_message=rag_error_message,
            vector_chunk_count=int(vector_result["chunk_count"]) if vector_result else None,
            vector_collection_count=int(vector_result["collection_count"]) if vector_result else None,
        )
    except deps.mineru_parse_error as exc:
        raise deps.internal_error(exc, label="Import link failed", status_code=502) from exc
    except HTTPException:
        raise
    except Exception as exc:
        raise deps.internal_error(exc, label="Import link failed") from exc


def check_document_duplicate_sync(
    deps: DocumentParseDeps,
    request: DocumentDuplicateCheckRequest, device_uuid: str,
) -> DocumentDuplicateCheckResponse:
    digest = (request.source_sha256 or "").strip().lower()
    name = (request.file_name or "").strip()
    response = DocumentDuplicateCheckResponse(exact_matches=[], name_matches=[])
    if not digest and not name:
        return response
    client = deps.scoped_client(deps.get_supabase_client(), device_uuid)
    fields = "id, title, source_file_name, created_at, updated_at"

    def fetch(column: str, value: str, columns: str):
        return (client.table("documents").select(columns).eq("device_uuid", device_uuid)
                .eq(column, value).execute().data or [])

    try:
        rows = []
        if digest:
            rows.extend(fetch("source_sha256", digest, fields + ", source_sha256"))
        if name:
            rows.extend(fetch("source_file_name", name, fields + ", source_sha256"))
    except Exception as exc:
        if not deps.missing_source_columns(exc):
            raise deps.internal_error(exc, label="Check duplicate failed") from exc
        rows = fetch("source_file_name", name, fields) if name else []
        digest = ""

    seen = set()
    for row in rows:
        doc_id = str(row["id"])
        if doc_id in seen:
            continue
        exact = bool(digest and (row.get("source_sha256") or "").strip().lower() == digest)
        if not exact and (not name or (row.get("source_file_name") or "").strip() != name):
            continue
        seen.add(doc_id)
        match = DocumentDuplicateMatch(
            doc_id=doc_id, title=row["title"], file_name=row.get("source_file_name"),
            match_kind="exact_hash" if exact else "same_name_different_content",
            created_at=row.get("created_at"), updated_at=row.get("updated_at"),
        )
        if exact:
            response.exact_matches.append(match)
        else:
            response.name_matches.append(match)
    return response


async def upload_document_for_parse(
    deps: DocumentParseDeps,
    background_tasks: BackgroundTasks,
    file: UploadFile,
    device_uuid: str,
    idempotency_key: str | None,
    retain_source: bool,
    force_index: bool,
    document_purpose: DocumentPurpose | None,
) -> DocumentUploadResponse:
    """Create a parse task for a local PDF / DOC / DOCX style document."""
    original_name = (file.filename or "").strip()
    if not original_name:
        raise HTTPException(status_code=400, detail="Uploaded file must include a filename")

    suffix = deps.path(original_name).suffix.lower()
    if suffix not in deps.upload_allowed_suffixes:
        detail = (
            "Unsupported file type. Allowed suffixes: "
            + ", ".join(sorted(deps.upload_allowed_suffixes))
        )
        raise HTTPException(status_code=400, detail=detail)

    try:
        key = deps.normalize_idempotency_key(idempotency_key)
        operation = "upload_file"
        fingerprint = build_idempotency_fingerprint(
            operation,
            {
                "file_name": original_name,
                "suffix": suffix,
                "retain_source": retain_source,
                "force_index": force_index,
                "document_purpose": document_purpose,
            },
        )
        previous = await deps.anyio.to_thread.run_sync(
            lambda: _lookup_idempotent_document(
                deps,
                client=deps.scoped_client(deps.get_supabase_client(), device_uuid),
                device_uuid=device_uuid,
                key=key,
                operation=operation,
                fingerprint=fingerprint,
            )
        ) if key else None
        if previous:
            return DocumentUploadResponse(
                task_id=previous["id"], doc_id=previous["id"], device_uuid=device_uuid,
                source_file_name=previous.get("source_file_name") or original_name,
                status=previous.get("parse_status") or "pending",
                created_at=previous.get("created_at") or deps.utc_now(),
            )
        upload = await deps.store_validated_document_upload(file, suffix=suffix)
        # Once the file exists, ensure the scheduler either transfers ownership or unlinks it.
        with deps.anyio.CancelScope(shield=True):
            return await deps.anyio.to_thread.run_sync(
                deps.schedule_upload, background_tasks, upload.path, device_uuid, original_name, suffix, key, retain_source, force_index,
                document_purpose,
            )
    except HTTPException:
        raise
    except Exception as exc:
        raise deps.internal_error(exc, label="Upload document failed") from exc


def lookup_upload(deps: DocumentParseDeps, device_uuid: str, key: str) -> dict | None:
    client = deps.scoped_client(deps.get_supabase_client(), device_uuid)
    return deps.find_idempotent_document(client=client, device_uuid=device_uuid, key=key)


def process_uploaded_document(
    deps: DocumentParseDeps,
    *, client, tmp_path: Path, device_uuid: str, doc_id: str, suffix: str, retain_source: bool,
) -> None:
    def persist(values: dict):
        return (client.table("documents").update(values).eq("device_uuid", device_uuid)
                .eq("id", doc_id).execute())

    # Confirm migration 017 before creating an object that needs a durable reference.
    try:
        digest = deps.hashlib.sha256()
        with tmp_path.open("rb") as stream:
            for block in iter(lambda: stream.read(1024 * 1024), b""):
                digest.update(block)
        persist({
            "source_sha256": digest.hexdigest(),
            "source_mime_type": deps.mimetypes.guess_type("source" + suffix)[0] or "application/octet-stream",
        })
    except Exception:
        deps.logger.warning("Could not persist source metadata: doc_id=%s", doc_id)
        return
    if not retain_source or not deps.is_oss_configured():
        return
    try:
        object_key = deps.upload_source_original(tmp_path, device_uuid=device_uuid, doc_id=doc_id, extension=suffix)
    except Exception:
        deps.logger.warning("Original upload failed: doc_id=%s", doc_id)
        return
    try:
        result = persist({"source_object_key": object_key})
        if result.data != []:
            return
    except Exception as exc:
        deps.logger.warning("Could not persist original key: doc_id=%s", doc_id)
        if not deps.missing_source_columns(exc):
            # A timed-out update may have committed. Avoid deleting a referenced object.
            return
    deps.delete_original(client=client, device_uuid=device_uuid, doc_id=doc_id, object_key=object_key)


def schedule_upload(
    deps: DocumentParseDeps,
    background_tasks: BackgroundTasks, tmp_path: Path, device_uuid: str,
    original_name: str, suffix: str, key: str | None, retain_source: bool = True, force_index: bool = False,
    document_purpose: DocumentPurpose | None = None,
) -> DocumentUploadResponse:
    try:
        client = deps.scoped_client(deps.get_supabase_client(), device_uuid)

        operation = "upload_file"
        fingerprint = build_idempotency_fingerprint(
            operation,
            {
                "file_name": original_name,
                "suffix": suffix,
                "retain_source": retain_source,
                "force_index": force_index,
                "document_purpose": document_purpose,
            },
        )
        insert_kwargs = {
            "client": client,
            "device_uuid": device_uuid,
            "title": deps.normalize_uploaded_title(original_name),
            "raw_content": "",
            "source_url": None,
            "document_type": deps.infer_document_type(original_name),
            "document_purpose": document_purpose,
            "parse_status": "pending",
            "source_file_name": original_name,
            "image_assets": [],
            "idempotency_key": key,
        }
        try:
            created_doc = deps.insert_document_row(
                **insert_kwargs,
                idempotency_operation=operation,
                idempotency_fingerprint=fingerprint,
            )
        except TypeError:
            created_doc = deps.insert_document_row(**insert_kwargs)
        doc_id = str(created_doc["id"])
        task_id = doc_id
        if created_doc.get("_idempotent_replay"):
            return DocumentUploadResponse(
                task_id=task_id, doc_id=doc_id, device_uuid=device_uuid,
                source_file_name=created_doc.get("source_file_name") or original_name,
                status=created_doc.get("parse_status") or "pending",
                created_at=created_doc.get("created_at") or deps.utc_now(),
            )

        deps.process_uploaded_document(
            client=client, tmp_path=tmp_path, device_uuid=device_uuid, doc_id=doc_id,
            suffix=suffix, retain_source=retain_source,
        )
        created_at = deps.utc_now_iso()
        is_markdown_upload = suffix in deps.markdown_upload_suffixes
        task_payload = {
            "task_id": task_id,
            "doc_id": doc_id,
            "device_uuid": device_uuid,
            "source_file_name": original_name,
            "status": "pending",
            "rag_status": "pending",
            "provider": deps.markdown_upload_provider if is_markdown_upload else deps.document_upload_provider,
            "provider_task_id": None,
            "provider_batch_id": None,
            "vector_chunk_count": None,
            "vector_collection_count": None,
            "error_message": None,
            "created_at": created_at,
            "updated_at": created_at,
        }
        deps.persist_upload_task(task_payload)
        background_job_id = deps.create_background_job(
            client=client,
            device_uuid=device_uuid,
            job_type=deps.background_job_document_parse,
            resource_id=doc_id,
            metadata={
                "task_id": task_id,
                "source_file_name": original_name,
                "provider": task_payload["provider"],
                "rag_status": "pending",
            },
        )
        if background_job_id:
            deps.update_upload_task(task_id, background_job_id=background_job_id)
        deps.schedule_background_task(background_tasks,
            deps.run_markdown_upload_task if is_markdown_upload else deps.run_document_parse_task,
            task_id=task_id,
            doc_id=doc_id,
            device_uuid=device_uuid,
            local_path=str(tmp_path),
            background_job_id=background_job_id,
            **({} if is_markdown_upload else {"force_index": force_index}),
        )
        tmp_path = None

        return DocumentUploadResponse(
            task_id=task_id,
            doc_id=doc_id,
            device_uuid=device_uuid,
            source_file_name=original_name,
            status="pending",
            created_at=deps.utc_now(),
        )
    finally:
        if tmp_path is not None:
            tmp_path.unlink(missing_ok=True)


def get_document_parse_task(
    deps: DocumentParseDeps,
    task_id: UUID,
    device_uuid: str,
) -> DocumentParseTaskItem:
    """Get current parse task status for this device."""
    task = deps.get_upload_task(str(task_id))
    if not task or (task.get("recovered_from_document") and task.get("status") in {"pending", "processing"}):
        client = deps.scoped_client(deps.get_supabase_client(), device_uuid)
        deps.fail_stale_document_parse_jobs(client, device_uuid)
        task = deps.recover_upload_task_from_document(task_id=str(task_id), device_uuid=device_uuid)
    if not task or task.get("device_uuid") != device_uuid:
        raise HTTPException(status_code=404, detail="Parse task not found")
    return deps.to_upload_task_item(task)


def revectorize_document_sync(
    deps: DocumentParseDeps,
    doc_id: UUID,
    device_uuid: str,
    enqueue: bool,
    client=None,
    payload: DocumentRevectorizeRequest | None = None,
) -> DocumentRevectorizeResponse:
    try:
        if client is None:
            client = deps.scoped_client(deps.get_supabase_client(), device_uuid)
        result = deps.select_with_source_columns(
            lambda fields: deps.fetch_document(client, device_uuid, doc_id, fields),
            "id, title, raw_content, source_url, document_type, parse_status, image_assets, source_file_name, quality_status",
            extra=", ".join((*deps.index_columns, "parser_provider", "structured_blocks_meta")),
        )
        docs = result.data or []
        if not docs:
            raise HTTPException(status_code=404, detail="Document not found")

        doc = docs[0]
        parse_status = str(doc.get("parse_status") or "").strip()
        if parse_status == "degraded" or doc.get("quality_status") == "degraded":
            raise HTTPException(status_code=409, detail="Degraded web documents cannot be revectorized")
        if parse_status != "ready":
            raise HTTPException(
                status_code=409,
                detail="Only ready documents can be revectorized",
            )

        raw_content = str(doc.get("raw_content") or "").strip()
        title = str(doc.get("title") or "").strip()
        if not raw_content:
            raise HTTPException(status_code=400, detail="Document content is empty")

        document_type = str(doc.get("document_type") or "").strip()
        source_url = str(doc.get("source_url") or "").strip()
        markdown_text = raw_content or title
        if document_type in ("link", "arxiv_html"):
            quality = deps.inspect_web_markdown(markdown_text, source_url)
            if quality.is_degraded:
                raise HTTPException(
                    status_code=409,
                    detail="Degraded web documents cannot be revectorized",
                )
        else:
            markdown_text = deps.build_vector_markdown(title, raw_content)

        assessment = deps.evaluate_indexability(
            document_type=document_type, parse_status=parse_status, quality_status=doc.get("quality_status"),
            raw_content=raw_content, source_file_name=doc.get("source_file_name"),
            parser_provider=doc.get("parser_provider"), image_assets=doc.get("image_assets"),
        )
        persisted = doc.get("indexability_level")
        level = persisted if persisted in deps.levels else assessment.level
        overridden = bool(doc.get("indexability_override"))
        if level == "blocked" and not overridden:
            req = payload or DocumentRevectorizeRequest()
            if not ((req.force_index or req.indexability_override) and req.confirm_low_confidence):
                raise HTTPException(
                    status_code=409,
                    detail="Blocked document requires secondary confirmation (force_index + confirm_low_confidence) "
                           "because low-confidence OCR may pollute RAG",
                )
            overridden = True
            if not deps.persist_indexability(client, doc_id, level, overridden) and enqueue:
                raise HTTPException(503, "Unable to persist indexability override for queued revectorization")
        response_fields = {"doc_id": doc_id, "indexability_level": level, "indexability_override": overridden}
        if enqueue:
            job_type = "document_vectorize"
            resource_id = str(doc_id)
            # Multi-process deployments should also add a PostgreSQL partial
            # unique index on (device_uuid, job_type, resource_id) WHERE status IN
            # ('pending', 'processing'); this lock only closes the in-process race.
            with deps.get_background_enqueue_lock(device_uuid, job_type, resource_id):
                existing = (
                    client.table(deps.background_jobs_table).select("id")
                    .eq("device_uuid", device_uuid).eq("job_type", job_type)
                    .eq("resource_id", resource_id).in_("status", ["pending", "processing"])
                    .limit(1).execute().data
                )
                if existing:
                    job_id = existing[0]["id"]
                else:
                    try:
                        job_id = deps.create_background_job(
                            client=client, device_uuid=device_uuid, job_type=job_type,
                            resource_id=resource_id, metadata={"doc_id": resource_id, "source": "revectorize"},
                        )
                    except Exception as enqueue_exc:
                        err_text = str(enqueue_exc)
                        if "23505" not in err_text and "idx_background_jobs_one_active_resource" not in err_text:
                            raise
                        raced = (
                            client.table(deps.background_jobs_table).select("id")
                            .eq("device_uuid", device_uuid).eq("job_type", job_type)
                            .eq("resource_id", resource_id).in_("status", ["pending", "processing"])
                            .limit(1).execute().data
                        )
                        if not raced:
                            raise
                        job_id = raced[0]["id"]
            if not job_id:
                raise HTTPException(status_code=503, detail="Unable to queue vectorization")
            return DocumentRevectorizeResponse(**response_fields, rag_status="pending", job_id=str(job_id))

        vector_result = deps.vectorize_document_content(
            markdown_text=markdown_text,
            device_uuid=device_uuid,
            doc_id=str(doc_id),
            source_url=source_url,
            image_assets=doc.get("image_assets") if isinstance(doc.get("image_assets"), list) else None,
            block_anchors=deps.stored_block_anchors(doc.get("structured_blocks_meta")),
        )
        if not vector_result:
            return DocumentRevectorizeResponse(
                **response_fields,
                rag_status="failed",
                rag_error_code="unknown",
                rag_error_message="文档可读，但重新向量化失败",
            )
        return DocumentRevectorizeResponse(
            **response_fields,
            rag_status="ready",
            vector_chunk_count=int(vector_result["chunk_count"]),
            vector_collection_count=int(vector_result["collection_count"]),
        )
    except HTTPException:
        raise
    except Exception as exc:
        raise deps.internal_error(exc, label="Revectorize document failed") from exc


def update_document_title_sync(
    deps: DocumentParseDeps,
    doc_id: UUID,
    payload: DocumentTitleUpdateRequest,
    device_uuid: str,
) -> DocumentTitleUpdateResponse:
    new_title = payload.title.strip()
    if not new_title:
        raise HTTPException(status_code=400, detail="Document title cannot be empty")

    try:
        client = deps.scoped_client(deps.get_supabase_client(), device_uuid)
        result = (
            client.table("documents")
            .select("id, title")
            .eq("id", str(doc_id))
            .eq("device_uuid", device_uuid)
            .limit(1)
            .execute()
        )
        docs = result.data or []
        if not docs:
            raise HTTPException(status_code=404, detail="Document not found")

        old_title = str(docs[0].get("title") or "").strip()
        if new_title == old_title:
            return DocumentTitleUpdateResponse(
                doc_id=doc_id,
                title=new_title,
                vector_followup="skipped_unchanged",
            )

        (
            client.table("documents")
            .update({"title": new_title})
            .eq("id", str(doc_id))
            .eq("device_uuid", device_uuid)
            .execute()
        )

        deps.refresh_vector_title_context(
            device_uuid=device_uuid,
            doc_id=str(doc_id),
            old_title=old_title,
            new_title=new_title,
        )
        deps.clear_inline_rag_cache(device_uuid=device_uuid)

        return DocumentTitleUpdateResponse(
            doc_id=doc_id,
            title=new_title,
            vector_followup="title_synced",
        )
    except HTTPException:
        raise
    except Exception as exc:
        raise deps.internal_error(exc, label="Update document title failed") from exc
