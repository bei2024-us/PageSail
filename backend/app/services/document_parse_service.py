"""Document parse orchestration facade with runtime collaborators supplied by the API."""

from collections import OrderedDict
from contextlib import AbstractContextManager
from dataclasses import dataclass
from datetime import datetime
import logging
from pathlib import Path
from types import ModuleType
from typing import Any, Callable
from uuid import UUID

from fastapi import BackgroundTasks, HTTPException, UploadFile

from app.schemas.document import (
    DocumentCreate,
    DocumentCreateResponse,
    DocumentDuplicateCheckRequest,
    DocumentDuplicateCheckResponse,
    DocumentDuplicateMatch,
    DocumentLinkImportRequest,
    DocumentLinkImportResponse,
    DocumentParseTaskItem,
    DocumentUploadResponse,
)
from app.schemas.study_guide import DocumentPurpose
from app.services.document_parse_tasks import (
    run_document_parse_task,
    run_markdown_upload_task,
    run_voice_note_task,
)
from app.services.document_task_store import (
    _assert_idempotency_match,
    _is_missing_idempotency_metadata_column,
    _lookup_idempotent_document,
    _sanitize_task_error,
    build_idempotency_fingerprint,
    fail_stale_document_parse_jobs,
    find_idempotent_document,
    get_upload_task,
    insert_document_row,
    mark_document_parse_error,
    persist_upload_task,
    recover_upload_task_from_document,
    set_document_parse_status,
    to_upload_task_item,
    update_document_after_parse,
    update_upload_task,
)
from app.services.document_vector_pipeline import (
    chunk_and_store_with_retry,
    current_document_title,
    document_accepts_vectors,
    find_existing_link_document,
    persist_indexability,
    refresh_vector_title_context,
    revectorize_document_sync,
    update_document_title_sync,
    vectorize_document_content,
)
from app.services.web_content_cleaner_service import extract_jina_title, is_low_signal_web_title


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
        jina_title = extract_jina_title(markdown)
        clean_result = deps.clean_web_markdown(markdown)
        readable_markdown = clean_result.clean_markdown or markdown
        body_title = deps.extract_title_from_markdown(
            readable_markdown,
            fallback_title="",
        )
        chosen_title = next(
            (cand for cand in (body_title, jina_title) if cand and not is_low_signal_web_title(cand)),
            deps.fallback_link_title(url),
        )
        title = deps.normalize_web_document_title(chosen_title, url)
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
