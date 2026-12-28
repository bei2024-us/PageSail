"""Device-scoped document deletion and best-effort object cleanup."""

from collections.abc import Callable, MutableMapping
from contextlib import AbstractContextManager
from dataclasses import dataclass
import logging
import re
from typing import Any
from uuid import UUID

from fastapi import HTTPException

from app.schemas.document import DocumentDeleteResponse


@dataclass(frozen=True)
class DocumentDeletionDeps:
    get_supabase_client: Callable[[], Any]
    scoped_client: Callable[[Any, str], Any]
    get_or_create_collection: Callable[[], Any]
    invalidate_device_inline_cache: Callable[[str], int]
    delete_file_by_public_url: Callable[..., bool]
    delete_file_by_object_key: Callable[..., bool]
    enqueue_pending_object_deletion_from_public_url: Callable[..., bool]
    enqueue_pending_object_deletion_from_key: Callable[..., bool]
    retry_pending_object_deletions: Callable[..., dict]
    is_valid_source_object_key_for_device: Callable[[str, str], bool]
    delete_handwritten_card_vector: Callable[..., bool]
    delete_memory_vector: Callable[..., bool]
    upload_tasks: MutableMapping[str, dict]
    upload_tasks_lock: AbstractContextManager
    logger: logging.Logger
    fetch_document: Callable[..., Any]
    select_with_source_columns: Callable[..., Any]
    utc_now_iso: Callable[[], str]
    is_optional_missing_table_error: Callable[[Exception], bool]
    internal_error: Callable[..., HTTPException]
    background_job_document_parse: str
    background_job_document_podcast: str
    delete_document_vectors: Callable[..., int]
    delete_document_source_objects: Callable[..., int]
    delete_original: Callable[..., None]
    delete_document_podcast_audio_objects: Callable[..., int]
    delete_background_jobs_for_document: Callable[..., None]


def delete_document_vectors(deps: DocumentDeletionDeps, *, device_uuid: str, doc_id: str) -> int:
    collection = deps.get_or_create_collection()
    result = collection.get(
        where={"$and": [{"device_uuid": device_uuid}, {"doc_id": doc_id}]},
        include=["metadatas"],
    )
    ids: list[str] = []
    if isinstance(result, dict):
        raw_ids = list(result.get("ids") or [])
        metadatas = list(result.get("metadatas") or [])
        for idx, raw_id in enumerate(raw_ids):
            metadata = metadatas[idx] if idx < len(metadatas) and isinstance(metadatas[idx], dict) else {}
            if str(metadata.get("device_uuid") or "") != device_uuid:
                continue
            if str(metadata.get("doc_id") or "") != doc_id:
                continue
            ids.append(str(raw_id))
    if ids:
        collection.delete(ids=ids)
    deps.invalidate_device_inline_cache(device_uuid)
    return len(ids)


def delete_or_queue_public_object(
    deps: DocumentDeletionDeps, *, client, device_uuid: str, object_url: str,
    allowed_prefix: str, source_type: str, source_id: str,
) -> bool:
    try:
        return deps.delete_file_by_public_url(object_url, allowed_prefix=allowed_prefix)
    except Exception as exc:
        label = "Podcast audio" if source_type == "document_podcast" else "Document source"
        deps.logger.warning("%s OSS deletion failed: type=%s id=%s", label, source_type, source_id)
        try:
            enqueued = deps.enqueue_pending_object_deletion_from_public_url(
                client=client, device_uuid=device_uuid, object_url=object_url, allowed_prefix=allowed_prefix,
                source_type=source_type, source_id=source_id, last_error=exc,
            )
        except Exception as enqueue_exc:
            raise HTTPException(status_code=503, detail=f"Unable to delete or queue {label.lower()}") from enqueue_exc
        if not enqueued:
            raise HTTPException(status_code=503, detail=f"Unable to queue {label.lower()} deletion")
        return False  # Queued, not deleted yet.


def delete_document_podcast_audio_objects(
    deps: DocumentDeletionDeps,
    *,
    client,
    device_uuid: str,
    doc_id: str,
    podcast_rows: list[dict],
) -> int:
    deleted_count = 0
    allowed_prefix = f"podcasts/{device_uuid}/"
    for row in podcast_rows:
        audio_url = str(row.get("audio_url") or "").strip()
        if not audio_url:
            continue
        if delete_or_queue_public_object(
            deps, client=client, device_uuid=device_uuid, object_url=audio_url, allowed_prefix=allowed_prefix,
            source_type="document_podcast", source_id=str(row.get("id") or doc_id),
        ):
            deleted_count += 1
    return deleted_count


def delete_original(deps: DocumentDeletionDeps, *, client, device_uuid: str, doc_id: str, object_key: str) -> None:
    if not deps.is_valid_source_object_key_for_device(object_key, device_uuid):
        return
    prefix = f"sources/{device_uuid}/"
    try:
        deps.delete_file_by_object_key(object_key, allowed_prefix=prefix)
    except Exception as exc:
        deps.logger.warning("Original deletion failed: doc_id=%s", doc_id)
        try:
            enqueued = deps.enqueue_pending_object_deletion_from_key(
                client=client, device_uuid=device_uuid, object_key=object_key, allowed_prefix=prefix,
                source_type="document_source", source_id=doc_id, last_error=exc,
            )
        except Exception as enqueue_exc:
            raise HTTPException(
                status_code=503,
                detail="Unable to delete or queue the document source object",
            ) from enqueue_exc
        if not enqueued:
            raise HTTPException(status_code=503, detail="Unable to queue the document source object deletion")


def delete_document_source_objects(deps: DocumentDeletionDeps, *, client, device_uuid: str, document: dict) -> int:
    """Delete owned MinerU images and voice originals, queuing failed OSS deletes."""
    doc_id = str(document.get("id") or "")
    owned: list[tuple[str, str, str]] = []
    for asset in document.get("image_assets") or []:
        if isinstance(asset, dict) and asset.get("image_url"):
            owned.append((str(asset["image_url"]), "mineru-images/", "document_image"))
    if str(document.get("document_type") or "") == "voice_note":
        content = str(document.get("raw_content") or "")
        match = re.search(r"^原始语音：([^\s]+)", content, flags=re.MULTILINE)
        if match:
            owned.append((match.group(1), f"voice-notes/{device_uuid}/", "voice_note"))

    deleted = 0
    for object_url, allowed_prefix, source_type in owned:
        if delete_or_queue_public_object(
            deps, client=client, device_uuid=device_uuid, object_url=object_url, allowed_prefix=allowed_prefix,
            source_type=source_type, source_id=doc_id,
        ):
            deleted += 1
    return deleted


def delete_background_jobs_for_document(
    deps: DocumentDeletionDeps, *, client, device_uuid: str, doc_id: str, podcast_rows: list[dict],
) -> None:
    try:
        (
            client.table("background_jobs")
            .delete()
            .in_("job_type", [deps.background_job_document_parse, "document_vectorize"])
            .eq("resource_id", doc_id)
            .eq("device_uuid", device_uuid)
            .execute()
        )
        podcast_ids = [str(row.get("id")) for row in podcast_rows if row.get("id")]
        if podcast_ids:
            (
                client.table("background_jobs")
                .delete()
                .eq("job_type", deps.background_job_document_podcast)
                .in_("resource_id", podcast_ids)
                .eq("device_uuid", device_uuid)
                .execute()
            )
    except Exception:
        deps.logger.warning("Background job cleanup skipped for deleted document: doc_id=%s", doc_id, exc_info=True)


def retry_pending_object_deletions_best_effort(deps: DocumentDeletionDeps, *, client, device_uuid: str) -> None:
    try:
        stats = deps.retry_pending_object_deletions(client=client, device_uuid=device_uuid, limit=5)
        if stats.get("attempted"):
            deps.logger.info(
                "Retried pending OSS deletions: device_uuid=%s attempted=%s deleted=%s failed=%s skipped=%s",
                device_uuid,
                stats.get("attempted", 0),
                stats.get("deleted", 0),
                stats.get("failed", 0),
                stats.get("skipped", 0),
            )
    except Exception:
        deps.logger.warning("Pending OSS deletion retry failed: device_uuid=%s", device_uuid, exc_info=True)


def delete_document_sync(deps: DocumentDeletionDeps, doc_id: UUID, device_uuid: str) -> DocumentDeleteResponse:
    try:
        client = deps.scoped_client(deps.get_supabase_client(), device_uuid)
        existing = deps.select_with_source_columns(
            lambda fields: deps.fetch_document(client, device_uuid, doc_id, fields),
            "id, document_type, raw_content, image_assets", "source_object_key",
        )
        if not (existing.data or []):
            raise HTTPException(status_code=404, detail="Document not found")

        # Persist the tombstone before touching Chroma. A worker that finishes
        # after this point sees it and removes any vectors it just wrote.
        (
            client.table("documents")
            .update({"parse_status": "deleting", "updated_at": deps.utc_now_iso()})
            .eq("id", str(doc_id))
            .eq("device_uuid", device_uuid)
            .execute()
        )
        deps.invalidate_device_inline_cache(device_uuid)
        for table_name in ("handwritten_index_cards", "document_study_guides", "document_translations"):
            try:
                client.table(table_name).delete().eq("doc_id", str(doc_id)).execute()
            except Exception as exc:
                if deps.is_optional_missing_table_error(exc):
                    deps.logger.info("Optional table unavailable during document deletion: table=%s", table_name)
                    continue
                raise HTTPException(
                    status_code=503,
                    detail=f"Unable to clean up {table_name}; document deletion can be retried",
                ) from exc
        try:
            client.table("learning_memories").update({
                "source_doc_id": None, "source_unarchived": True,
                "allow_rag_index": False, "updated_at": deps.utc_now_iso(),
            }).eq("source_doc_id", str(doc_id)).execute()
        except Exception as exc:
            if deps.is_optional_missing_table_error(exc):
                deps.logger.info("Optional table unavailable during memory detach")
            else:
                raise HTTPException(
                    status_code=503,
                    detail="Unable to detach learning memories; document deletion can be retried",
                ) from exc
        try:
            from app.services.knowledge_graph_service import revoke_document_from_knowledge_graph

            revoke_document_from_knowledge_graph(client, device_uuid, str(doc_id))
        except Exception as exc:
            if deps.is_optional_missing_table_error(exc):
                deps.logger.info("Optional table unavailable during knowledge graph revoke")
            else:
                deps.logger.warning(
                    "Knowledge graph revoke skipped for deleted document: doc_id=%s",
                    doc_id,
                    exc_info=True,
                )
        deleted_vector_count = deps.delete_document_vectors(device_uuid=device_uuid, doc_id=str(doc_id))
        deps.delete_document_source_objects(client=client, device_uuid=device_uuid, document=existing.data[0])
        if object_key := existing.data[0].get("source_object_key"):
            deps.delete_original(client=client, device_uuid=device_uuid, doc_id=str(doc_id), object_key=object_key)
        podcast_rows_result = (
            client.table("document_podcasts")
            .select("id, audio_url")
            .eq("doc_id", str(doc_id))
            .eq("device_uuid", device_uuid)
            .execute()
        )
        podcast_rows = podcast_rows_result.data or []
        deleted_audio_count = deps.delete_document_podcast_audio_objects(
            client=client,
            device_uuid=device_uuid,
            doc_id=str(doc_id),
            podcast_rows=podcast_rows,
        )
        if deleted_audio_count:
            deps.logger.info(
                "Deleted document podcast audio objects: doc_id=%s count=%s",
                doc_id,
                deleted_audio_count,
            )
        deps.delete_background_jobs_for_document(
            client=client,
            device_uuid=device_uuid,
            doc_id=str(doc_id),
            podcast_rows=podcast_rows,
        )
        (
            client.table("document_podcasts")
            .delete()
            .eq("doc_id", str(doc_id))
            .eq("device_uuid", device_uuid)
            .execute()
        )
        (
            client.table("documents")
            .delete()
            .eq("id", str(doc_id))
            .eq("device_uuid", device_uuid)
            .execute()
        )
        with deps.upload_tasks_lock:
            for task_id in [
                task_id
                for task_id, task in deps.upload_tasks.items()
                if str(task.get("doc_id") or "") == str(doc_id)
            ]:
                del deps.upload_tasks[task_id]
        return DocumentDeleteResponse(
            doc_id=doc_id,
            deleted=True,
            deleted_vector_count=deleted_vector_count,
        )
    except HTTPException:
        raise
    except Exception as exc:
        raise deps.internal_error(exc, label="Delete document failed") from exc
