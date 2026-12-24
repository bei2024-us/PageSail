"""Persistent compensation for best-effort OSS and vector deletions."""

from __future__ import annotations

from datetime import datetime, timezone

from app.utils.oss_client import delete_file_by_object_key, extract_object_key_from_public_url


PENDING_OBJECT_DELETIONS_TABLE = "pending_object_deletions"
_MAX_ERROR_CHARS = 1000


def _utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _error_message(exc: Exception | str | None) -> str:
    if exc is None:
        return ""
    message = str(exc).strip()
    return message[:_MAX_ERROR_CHARS]


def enqueue_pending_object_deletion_from_public_url(
    *,
    client,
    device_uuid: str,
    object_url: str,
    allowed_prefix: str,
    source_type: str,
    source_id: str,
    last_error: Exception | str | None = None,
) -> bool:
    """Persist a retry task for a safe, app-owned public OSS URL."""
    try:
        object_key = extract_object_key_from_public_url(object_url, allowed_prefix=allowed_prefix)
    except Exception:
        return False
    if not object_key:
        return False

    return _enqueue_deletion(client=client, device_uuid=device_uuid, object_url=object_url,
                             object_key=object_key, allowed_prefix=allowed_prefix,
                             source_type=source_type, source_id=source_id, last_error=last_error)


def enqueue_pending_object_deletion_from_key(
    *, client, device_uuid: str, object_key: str, allowed_prefix: str,
    source_type: str, source_id: str, last_error: Exception | str | None = None,
) -> bool:
    if not object_key or not allowed_prefix or ".." in object_key or not object_key.startswith(allowed_prefix):
        return False
    return _enqueue_deletion(client=client, device_uuid=device_uuid, object_url="",
                             object_key=object_key, allowed_prefix=allowed_prefix,
                             source_type=source_type, source_id=source_id, last_error=last_error)


def _enqueue_deletion(
    *, client, device_uuid: str, object_url: str, object_key: str, allowed_prefix: str,
    source_type: str, source_id: str, last_error: Exception | str | None,
) -> bool:
    now = _utc_now_iso()
    payload = {
        "device_uuid": device_uuid,
        "object_url": object_url,
        "object_key": object_key,
        "allowed_prefix": allowed_prefix,
        "source_type": source_type,
        "source_id": source_id,
        "status": "pending",
        "attempt_count": 0,
        "last_error": _error_message(last_error),
        "created_at": now,
        "updated_at": now,
    }
    client.table(PENDING_OBJECT_DELETIONS_TABLE).insert(payload).execute()
    return True


def _retry_card_vector(client, device_uuid: str, card_id: str, key: str) -> bool:
    from app.services.handwritten_card_service import card_vector_id, delete_handwritten_card_vector

    if not card_id or key != card_vector_id(card_id):
        return False
    rows = (client.table("handwritten_index_cards").select("confirmed, allow_rag_index")
            .eq("device_uuid", device_uuid).eq("id", card_id).limit(1).execute().data)
    if rows and rows[0]["confirmed"] and rows[0]["allow_rag_index"]:
        return False  # Reauthorized since the failed deletion.
    if not delete_handwritten_card_vector(device_uuid=device_uuid, card_id=card_id):
        raise RuntimeError("Chroma deletion failed")
    return True


def _retry_memory_vector(client, device_uuid: str, memory_id: str, key: str) -> bool:
    from app.services.memory_rag_service import delete_learning_memory_vector, memory_vector_id

    if not memory_id or key != memory_vector_id(memory_id):
        return False
    rows = (client.table("learning_memories").select("status, allow_rag_index")
            .eq("device_uuid", device_uuid).eq("id", memory_id).limit(1).execute().data)
    if rows and rows[0]["status"] == "confirmed" and rows[0]["allow_rag_index"]:
        return False
    if not delete_learning_memory_vector(device_uuid=device_uuid, memory_id=memory_id):
        raise RuntimeError("Chroma deletion failed")
    return True


def retry_pending_object_deletions(
    *,
    client,
    device_uuid: str,
    limit: int = 5,
) -> dict[str, int]:
    """Retry pending object deletions for the current device scope."""
    result = (
        client.table(PENDING_OBJECT_DELETIONS_TABLE)
        .select("id, object_key, allowed_prefix, attempt_count, source_type, source_id")
        .eq("device_uuid", device_uuid)
        .eq("status", "pending")
        .order("created_at", desc=False)
        .limit(max(1, min(limit, 50)))
        .execute()
    )

    attempted = 0
    deleted = 0
    failed = 0
    skipped = 0
    for row in result.data or []:
        task_id = str(row.get("id") or "")
        object_key = str(row.get("object_key") or "").strip()
        allowed_prefix = str(row.get("allowed_prefix") or "").strip()
        if not task_id or not object_key:
            skipped += 1
            continue

        attempted += 1
        try:
            if row.get("source_type") == "handwritten_card_vector":
                did_delete = _retry_card_vector(client, device_uuid, row.get("source_id"), object_key)
            elif row.get("source_type") == "learning_memory_vector":
                did_delete = _retry_memory_vector(client, device_uuid, row.get("source_id"), object_key)
            else:
                did_delete = delete_file_by_object_key(object_key, allowed_prefix=allowed_prefix or None)
            now = _utc_now_iso()
            if did_delete:
                deleted += 1
                (
                    client.table(PENDING_OBJECT_DELETIONS_TABLE)
                    .update(
                        {
                            "status": "done",
                            "updated_at": now,
                            "completed_at": now,
                            "last_error": None,
                        }
                    )
                    .eq("id", task_id)
                    .execute()
                )
            else:
                skipped += 1
                (
                    client.table(PENDING_OBJECT_DELETIONS_TABLE)
                    .update(
                        {
                            "status": "skipped",
                            "updated_at": now,
                            "completed_at": now,
                            "last_error": "Object key rejected by deletion guard",
                        }
                    )
                    .eq("id", task_id)
                    .execute()
                )
        except Exception as exc:
            failed += 1
            attempt_count = int(row.get("attempt_count") or 0) + 1
            (
                client.table(PENDING_OBJECT_DELETIONS_TABLE)
                .update(
                    {
                        "attempt_count": attempt_count,
                        "updated_at": _utc_now_iso(),
                        "last_error": _error_message(exc),
                    }
                )
                .eq("id", task_id)
                .execute()
            )

    return {
        "attempted": attempted,
        "deleted": deleted,
        "failed": failed,
        "skipped": skipped,
    }
