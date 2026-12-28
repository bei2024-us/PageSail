"""Upload task state persistence, idempotency lookup, and document status updates."""

from __future__ import annotations

from datetime import datetime, timezone
import hashlib
import json
import re
from typing import TYPE_CHECKING, Any
from uuid import UUID

from fastapi import HTTPException

from app.schemas.document import DocumentParseTaskItem
from app.schemas.study_guide import DocumentPurpose
from app.services.parser_provider import ParsedBlockAnchor

if TYPE_CHECKING:
    from app.services.document_parse_service import DocumentParseDeps


def _sanitize_task_error(exc: Exception, *, fallback: str) -> str:
    text = str(exc).strip()
    if not text:
        return fallback
    text = re.sub(r"(https?://[^\s?'\"<>]+)\?[^\s'\"<>]+", r"\1?[redacted]", text)
    text = re.sub(r"(?i)(bearer\s+)[A-Za-z0-9._~+/=-]+", r"\1[redacted]", text)
    text = re.sub(r"(?i)(api[_-]?key|token|secret|signature)=([^&\s'\"]+)", r"\1=[redacted]", text)
    return text[:300] or fallback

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
