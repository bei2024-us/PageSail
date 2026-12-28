"""Best-effort persistence for ReadVerse background job state."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
import logging
import re
from typing import Any, Sequence


BACKGROUND_JOBS_TABLE = "background_jobs"

logger = logging.getLogger(__name__)


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _safe_metadata(metadata: dict[str, Any] | None) -> dict[str, Any]:
    if not isinstance(metadata, dict):
        return {}
    safe: dict[str, Any] = {}
    for key, value in metadata.items():
        if isinstance(key, str) and value is not None:
            safe[key] = value
    return safe


def _with_filters(query, *, device_uuid: str, job_id: str | None, job_type: str | None, resource_id: str | None):
    if job_id:
        return query.eq("id", job_id).eq("device_uuid", device_uuid)
    query = query.eq("device_uuid", device_uuid)
    if job_type:
        query = query.eq("job_type", job_type)
    if resource_id:
        query = query.eq("resource_id", resource_id)
    return query


def create_background_job(
    *,
    client,
    device_uuid: str,
    job_type: str,
    resource_id: str,
    metadata: dict[str, Any] | None = None,
) -> str | None:
    """Create a background job row.

    The feature is intentionally best effort: migration lag must not break the
    user-facing action that already has its own domain row.
    """
    now = _now_iso()
    try:
        result = (
            client.table(BACKGROUND_JOBS_TABLE)
            .insert(
                {
                    "device_uuid": device_uuid,
                    "job_type": job_type,
                    "resource_id": resource_id,
                    "status": "pending",
                    "metadata": _safe_metadata(metadata),
                    "error_code": None,
                    "error_message": None,
                    "created_at": now,
                    "updated_at": now,
                }
            )
            .execute()
        )
        rows = result.data or []
        return str(rows[0].get("id")) if rows and rows[0].get("id") else None
    except Exception as exc:
        logger.warning(
            "Background job create skipped: job_type=%s resource_id=%s error=%s",
            job_type,
            resource_id,
            exc,
        )
        return None


def get_latest_background_job(
    *,
    client,
    device_uuid: str,
    job_type: str,
    resource_id: str,
) -> dict[str, Any] | None:
    try:
        result = (
            client.table(BACKGROUND_JOBS_TABLE)
            .select("*")
            .eq("device_uuid", device_uuid)
            .eq("job_type", job_type)
            .eq("resource_id", resource_id)
            .order("created_at", desc=True)
            .limit(1)
            .execute()
        )
        rows = result.data or []
        return dict(rows[0]) if rows else None
    except Exception as exc:
        logger.warning(
            "Background job lookup skipped: job_type=%s resource_id=%s error=%s",
            job_type,
            resource_id,
            exc,
        )
        return None


def _merge_replay_metadata(metadata: dict[str, Any] | None) -> dict[str, Any]:
    merged = _safe_metadata(metadata)
    replay_count = merged.get("replay_count")
    try:
        merged["replay_count"] = int(replay_count) + 1
    except (TypeError, ValueError):
        merged["replay_count"] = 1
    merged["replayed_at"] = _now_iso()
    return merged


def claim_stale_background_jobs_for_replay(
    *,
    client,
    device_uuid: str,
    job_type: str,
    stale_minutes: int,
    limit: int = 5,
) -> list[dict[str, Any]]:
    """Claim stale pending/processing jobs so callers can safely replay them.

    This is a lightweight lock: rows are selected by old ``updated_at`` then
    updated with a fresh heartbeat before the caller dispatches work. A second
    process using the same cutoff will no longer match the claimed rows.
    """
    now = _now_iso()
    cutoff = (datetime.now(timezone.utc) - timedelta(minutes=stale_minutes)).isoformat()
    try:
        result = (
            client.table(BACKGROUND_JOBS_TABLE)
            .select("*")
            .eq("device_uuid", device_uuid)
            .eq("job_type", job_type)
            .in_("status", ["pending", "processing"])
            .lt("updated_at", cutoff)
            .order("updated_at", desc=False)
            .limit(max(1, min(limit, 50)))
            .execute()
        )
        claimed: list[dict[str, Any]] = []
        for row in result.data or []:
            heartbeat = _timestamp(row.get("heartbeat_at"))
            if heartbeat is not None and heartbeat >= datetime.fromisoformat(cutoff):
                continue
            job_id = str(row.get("id") or "").strip()
            if not job_id:
                continue
            metadata = _merge_replay_metadata(row.get("metadata") if isinstance(row.get("metadata"), dict) else {})
            update_result = (
                client.table(BACKGROUND_JOBS_TABLE)
                .update(
                    {
                        "status": "processing",
                        "metadata": metadata,
                        "updated_at": now,
                        "started_at": now,
                        "heartbeat_at": now,
                    }
                )
                .eq("id", job_id)
                .eq("device_uuid", device_uuid)
                .eq("job_type", job_type)
                .in_("status", ["pending", "processing"])
                .lt("updated_at", cutoff)
                .execute()
            )
            claimed.extend(dict(item) for item in (update_result.data or []))
        return claimed
    except Exception as exc:
        logger.warning("Background job replay claim skipped: job_type=%s error=%s", job_type, exc)
        return []


def mark_background_job_processing(
    *,
    client,
    device_uuid: str,
    job_id: str | None = None,
    job_type: str | None = None,
    resource_id: str | None = None,
    metadata: dict[str, Any] | None = None,
) -> None:
    if not job_id:
        return
    now = _now_iso()
    payload: dict[str, Any] = {
        "status": "processing",
        "updated_at": now,
        "started_at": now,
        "heartbeat_at": now,
    }
    if metadata:
        payload["metadata"] = _safe_metadata(metadata)
    try:
        _with_filters(
            client.table(BACKGROUND_JOBS_TABLE).update(payload),
            device_uuid=device_uuid,
            job_id=job_id,
            job_type=job_type,
            resource_id=resource_id,
        ).execute()
    except Exception as exc:
        logger.warning("Background job processing update skipped: resource_id=%s error=%s", resource_id or job_id, exc)


def mark_background_job_ready(
    *,
    client,
    device_uuid: str,
    job_id: str | None = None,
    job_type: str | None = None,
    resource_id: str | None = None,
    metadata: dict[str, Any] | None = None,
) -> None:
    if not job_id:
        return
    now = _now_iso()
    payload: dict[str, Any] = {
        "status": "ready",
        "error_code": None,
        "error_message": None,
        "updated_at": now,
        "completed_at": now,
        "heartbeat_at": now,
    }
    if metadata:
        payload["metadata"] = _safe_metadata(metadata)
    try:
        _with_filters(
            client.table(BACKGROUND_JOBS_TABLE).update(payload),
            device_uuid=device_uuid,
            job_id=job_id,
            job_type=job_type,
            resource_id=resource_id,
        ).execute()
    except Exception as exc:
        logger.warning("Background job ready update skipped: resource_id=%s error=%s", resource_id or job_id, exc)


def mark_background_job_failed(
    *,
    client,
    device_uuid: str,
    job_id: str | None = None,
    job_type: str | None = None,
    resource_id: str | None = None,
    error_code: str | None = None,
    error_message: str | None = None,
    metadata: dict[str, Any] | None = None,
) -> None:
    if not job_id:
        return
    now = _now_iso()
    payload: dict[str, Any] = {
        "status": "failed",
        "error_code": error_code,
        "error_message": (error_message or "")[:500] or None,
        "updated_at": now,
        "completed_at": now,
        "heartbeat_at": now,
    }
    if metadata:
        payload["metadata"] = _safe_metadata(metadata)
    try:
        _with_filters(
            client.table(BACKGROUND_JOBS_TABLE).update(payload),
            device_uuid=device_uuid,
            job_id=job_id,
            job_type=job_type,
            resource_id=resource_id,
        ).execute()
    except Exception as exc:
        logger.warning("Background job failed update skipped: resource_id=%s error=%s", resource_id or job_id, exc)


def mark_stale_background_jobs_failed(
    *,
    client,
    device_uuid: str,
    job_type: str,
    stale_minutes: int,
    error_code: str,
    error_message: str,
) -> None:
    now = _now_iso()
    cutoff = (datetime.now(timezone.utc) - timedelta(minutes=stale_minutes)).isoformat()
    try:
        rows = (
            client.table(BACKGROUND_JOBS_TABLE)
            .select("id, heartbeat_at")
            .eq("device_uuid", device_uuid)
            .eq("job_type", job_type)
            .in_("status", ["pending", "processing"])
            .lt("updated_at", cutoff)
            .execute()
            .data
            or []
        )
        cutoff_dt = datetime.fromisoformat(cutoff)
        for row in rows:
            heartbeat = _timestamp(row.get("heartbeat_at"))
            if heartbeat is not None and heartbeat >= cutoff_dt:
                continue
            (
                client.table(BACKGROUND_JOBS_TABLE)
                .update(
                    {
                        "status": "failed",
                        "error_code": error_code,
                        "error_message": error_message,
                        "updated_at": now,
                        "completed_at": now,
                    }
                )
                .eq("id", row.get("id"))
                .eq("device_uuid", device_uuid)
                .eq("job_type", job_type)
                .in_("status", ["pending", "processing"])
                .lt("updated_at", cutoff)
                .execute()
            )
    except Exception as exc:
        logger.warning("Background stale job reap skipped: job_type=%s error=%s", job_type, exc)


def _timestamp(value: Any) -> datetime | None:
    try:
        parsed = datetime.fromisoformat(str(value))
    except (TypeError, ValueError):
        return None
    return parsed if parsed.tzinfo else parsed.replace(tzinfo=timezone.utc)


def has_active_fresh_background_job(
    *,
    client,
    device_uuid: str,
    job_type: str,
    resource_id: str,
    cutoff: datetime,
) -> bool:
    try:
        rows = (
            client.table(BACKGROUND_JOBS_TABLE)
            .select("heartbeat_at, updated_at, created_at")
            .eq("device_uuid", device_uuid)
            .eq("job_type", job_type)
            .eq("resource_id", resource_id)
            .in_("status", ["pending", "processing"])
            .execute()
            .data
            or []
        )
    except Exception:
        return False
    for row in rows:
        activity = (
            _timestamp(row.get("heartbeat_at"))
            or _timestamp(row.get("updated_at"))
            or _timestamp(row.get("created_at"))
        )
        if activity is not None and activity >= cutoff:
            return True
    return False


def is_stale_resource(row: dict[str, Any], cutoff: datetime) -> bool:
    last_activity = _timestamp(row.get("updated_at")) or _timestamp(row.get("created_at"))
    return last_activity is not None and last_activity < cutoff


_MISSING_CLAIM_RPC_WARNED = False


def claim_next_pending_jobs(
    *, client, worker_id: str, job_types: Sequence[str] | None = None,
    max_concurrent_per_device: int = 2, limit: int = 5, now: datetime | None = None,
) -> list[dict[str, Any]]:
    """Claim pending jobs atomically via Migration 022 RPC, with optimistic fallback."""
    global _MISSING_CLAIM_RPC_WARNED
    if limit <= 0 or max_concurrent_per_device <= 0 or (job_types is not None and not job_types):
        return []
    now = _timestamp(now) or datetime.now(timezone.utc)
    stamp = now.isoformat()
    if hasattr(client, "rpc"):
        try:
            rpc_result = client.rpc(
                "claim_background_jobs",
                {
                    "p_worker_id": worker_id,
                    "p_job_types": list(job_types) if job_types is not None else None,
                    "p_max_concurrent_per_device": max_concurrent_per_device,
                    "p_limit": limit,
                    "p_now": stamp,
                },
            ).execute()
            return [dict(row) for row in (rpc_result.data or [])]
        except Exception as exc:
            err_lower = str(exc).lower()
            if "claim_background_jobs" in err_lower or "pgrst202" in err_lower or "42883" in err_lower:
                if not _MISSING_CLAIM_RPC_WARNED:
                    _MISSING_CLAIM_RPC_WARNED = True
                    logger.warning("claim_background_jobs RPC missing; falling back to optimistic claims (run migration 022)")
            else:
                raise
    active = (
        client.table(BACKGROUND_JOBS_TABLE).select("device_uuid, job_type, resource_id")
        .eq("status", "processing")
    )
    if job_types is not None:
        active = active.in_("job_type", list(job_types))
    active_resources = set()
    counts: dict[str, int] = {}
    for row in active.execute().data or []:
        device = row["device_uuid"]
        active_resources.add((device, row.get("job_type"), row.get("resource_id")))
        counts[device] = counts.get(device, 0) + 1

    pending = client.table(BACKGROUND_JOBS_TABLE).select("*").eq("status", "pending")
    if job_types is not None:
        pending = pending.in_("job_type", list(job_types))
    claimed = []
    for row in pending.order("created_at", desc=False).execute().data or []:
        device = row.get("device_uuid")
        due = _timestamp(row.get("next_run_at"))
        if not device or not row.get("id") or (due and due > now):
            continue
        key = (device, row.get("job_type"), row.get("resource_id"))
        if key in active_resources or counts.get(device, 0) >= max_concurrent_per_device:
            continue
        attempt = int(row.get("attempt_count") or 0)
        query = client.table(BACKGROUND_JOBS_TABLE).update({
            "status": "processing", "worker_id": worker_id, "attempt_count": attempt + 1,
            "started_at": stamp, "heartbeat_at": stamp, "updated_at": stamp, "next_run_at": None,
        }).eq("id", row["id"]).eq("status", "pending")
        if "attempt_count" in row:
            query = query.eq("attempt_count", attempt)
        updated = query.execute().data
        if updated:
            claimed.append(dict(updated[0]))
            active_resources.add(key)
            counts[device] = counts.get(device, 0) + 1
            if len(claimed) >= limit:
                break
    return claimed


def heartbeat_background_job(
    *, client, job_id: str, worker_id: str, device_uuid: str, now: datetime | None = None,
    attempt_count: int | None = None,
) -> bool:
    stamp = (now or datetime.now(timezone.utc)).isoformat()
    query = (
        client.table(BACKGROUND_JOBS_TABLE).update({"heartbeat_at": stamp, "updated_at": stamp})
        .eq("id", job_id).eq("device_uuid", device_uuid).eq("worker_id", worker_id)
        .eq("status", "processing")
    )
    if attempt_count is not None:
        query = query.eq("attempt_count", attempt_count)
    result = query.execute()
    return bool(result.data)


def schedule_background_job_retry_or_fail(
    *, client, job_id: str, device_uuid: str, attempt_count: int, max_attempts: int,
    error_code: str, error_message: str, base_backoff_sec: float = 15.0,
    now: datetime | None = None, expected_row: dict[str, Any] | None = None,
) -> str:
    now = now or datetime.now(timezone.utc)
    retry = attempt_count < max_attempts
    message = " ".join(error_message.split())
    if re.search(r"(?i)bearer\s|sk-|api[_-]?key|password|token[=:]|secret", message):
        message = "Job failed (sensitive details omitted)"
    payload = {
        "status": "pending" if retry else "failed", "worker_id": None,
        "updated_at": now.isoformat(), "next_run_at": None,
        "error_code": re.sub(r"[^a-zA-Z0-9_.-]", "_", error_code.strip())[:100],
        "error_message": message[:500],
    }
    if retry:
        delay = base_backoff_sec * 2 ** max(0, attempt_count - 1)
        payload["next_run_at"] = (now + timedelta(seconds=delay)).isoformat()
    else:
        payload["completed_at"] = now.isoformat()
    query = (
        client.table(BACKGROUND_JOBS_TABLE).update(payload).eq("id", job_id)
        .eq("device_uuid", device_uuid).eq("status", "processing")
    )
    if expected_row:
        for field in ("worker_id", "attempt_count", "updated_at", "heartbeat_at"):
            if expected_row.get(field) is not None:
                query = query.eq(field, expected_row[field])
    if not query.execute().data:
        return "lease_lost"
    return "retry_scheduled" if retry else "failed"


def reap_stale_processing_jobs(
    *, client, stale_minutes: int, base_backoff_sec: float = 15.0, limit: int = 20,
    now: datetime | None = None, job_types: Sequence[str] | None = None,
) -> list[dict[str, Any]]:
    now = _timestamp(now) or datetime.now(timezone.utc)
    cutoff = now - timedelta(minutes=stale_minutes)
    query = client.table(BACKGROUND_JOBS_TABLE).select("*").eq("status", "processing")
    if job_types is not None:
        query = query.in_("job_type", list(job_types))
    results = []
    for row in query.order("updated_at", desc=False).execute().data or []:
        if len(results) >= limit:
            break
        last = _timestamp(row.get("heartbeat_at")) or _timestamp(row.get("updated_at"))
        if not last or last >= cutoff:
            continue
        outcome = schedule_background_job_retry_or_fail(
            client=client, job_id=row["id"], device_uuid=row["device_uuid"],
            attempt_count=int(row.get("attempt_count") or 0), max_attempts=int(row.get("max_attempts", 3)),
            error_code="stale_lock", error_message="Worker heartbeat expired",
            base_backoff_sec=base_backoff_sec, now=now, expected_row=row,
        )
        if outcome != "lease_lost":
            results.append({"id": row["id"], "device_uuid": row["device_uuid"], "outcome": outcome})
    return results
