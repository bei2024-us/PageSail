"""Mind Sync database, recovery, and audio generation service helpers."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
import logging
from typing import TYPE_CHECKING, Any, Callable

from fastapi import HTTPException

from app.core.config import settings
from app.core.scoped_db import scoped_client
from app.services.background_job_service import (
    claim_stale_background_jobs_for_replay,
    create_background_job,
    has_active_fresh_background_job,
    is_stale_resource,
    mark_background_job_failed,
    mark_background_job_processing,
    mark_background_job_ready,
    mark_stale_background_jobs_failed,
)
from app.services.mind_sync_script_service import (
    _BACKGROUND_JOB_MIND_SYNC,
    _MIND_SYNC_ERROR_MESSAGES,
    _MIND_SYNC_ERROR_STALE,
    _MIND_SYNC_FALLBACK_MESSAGE,
    _classify_mind_sync_error,
    _parse_archive_datetime,
)
from app.services.object_deletion_service import enqueue_pending_object_deletion_from_public_url

if TYPE_CHECKING:
    from fastapi import BackgroundTasks
    from app.schemas.mind_sync import MindSyncTriggerResponse

logger = logging.getLogger(__name__)


_STALE_PENDING_MINUTES = 10
_MIND_SYNC_TRIGGER_SELECT = (
    "id, device_uuid, theme, status, audio_url, script_text, "
    "error_code, error_message, source_doc_ids, created_at"
)


@dataclass(frozen=True)
class MindSyncDeps:
    get_supabase_client: Callable[[], Any]
    build_theme_and_script: Callable[..., Any]
    synthesize_measured_podcast: Callable[..., Any]
    synthesize_podcast_to_oss: Callable[..., Any]
    delete_file_by_public_url: Callable[..., Any]
    enqueue_pending_object_deletion_from_public_url: Callable[..., Any]
    schedule_background_task: Callable[..., Any]
    logger: logging.Logger
    reap_stale_pending: Callable[..., Any] | None = None
    generate_audio_and_update_archive: Callable[..., Any] | None = None
    fetch_pending_mind_sync_archive: Callable[..., Any] | None = None
    fetch_recent_mind_sync_documents: Callable[..., Any] | None = None
    create_mind_sync_archive: Callable[..., Any] | None = None
    to_trigger_response: Callable[..., Any] | None = None


def recover_stale_mind_sync_jobs(deps, 
    *,
    client,
    device_uuid: str,
    background_tasks: BackgroundTasks,
) -> set[str]:
    recovered: set[str] = set()
    claimed = claim_stale_background_jobs_for_replay(
        client=client,
        device_uuid=device_uuid,
        job_type=_BACKGROUND_JOB_MIND_SYNC,
        stale_minutes=_STALE_PENDING_MINUTES,
        limit=5,
    )
    for job in claimed:
        archive_id = str(job.get("resource_id") or "").strip()
        job_id = str(job.get("id") or "").strip() or None
        metadata = job.get("metadata") if isinstance(job.get("metadata"), dict) else {}
        if not archive_id:
            continue
        try:
            result = (
                client.table("mind_sync_archives")
                .select(_MIND_SYNC_TRIGGER_SELECT)
                .eq("id", archive_id)
                .eq("device_uuid", device_uuid)
                .limit(1)
                .execute()
            )
            rows = result.data or []
            if not rows:
                mark_background_job_failed(
                    client=client,
                    device_uuid=device_uuid,
                    job_id=job_id,
                    job_type=_BACKGROUND_JOB_MIND_SYNC,
                    resource_id=archive_id,
                    error_code=_MIND_SYNC_ERROR_STALE,
                    error_message=_MIND_SYNC_ERROR_MESSAGES[_MIND_SYNC_ERROR_STALE],
                    metadata=metadata,
                )
                continue

            archive = rows[0]
            status = str(archive.get("status") or "").strip().lower()
            if status == "ready":
                mark_background_job_ready(
                    client=client,
                    device_uuid=device_uuid,
                    job_id=job_id,
                    job_type=_BACKGROUND_JOB_MIND_SYNC,
                    resource_id=archive_id,
                    metadata={"audio_url": archive.get("audio_url")},
                )
                continue
            if status != "pending":
                mark_background_job_failed(
                    client=client,
                    device_uuid=device_uuid,
                    job_id=job_id,
                    job_type=_BACKGROUND_JOB_MIND_SYNC,
                    resource_id=archive_id,
                    error_code=archive.get("error_code") or _MIND_SYNC_ERROR_STALE,
                    error_message=archive.get("error_message") or _MIND_SYNC_ERROR_MESSAGES[_MIND_SYNC_ERROR_STALE],
                    metadata=metadata,
                )
                continue

            deps.schedule_background_task(background_tasks,
                deps.generate_audio_and_update_archive,
                archive_id,
                device_uuid,
                archive.get("script_text", ""),
                metadata.get("tts_voice"),
                metadata.get("speech_rate"),
                job_id,
                *([metadata["hosts"]] if metadata.get("hosts") else []),
            )
            recovered.add(archive_id)
        except Exception:
            deps.logger.exception("Recover stale mind-sync job failed: archive_id=%s", archive_id)
    return recovered


def reap_stale_pending(
    deps: MindSyncDeps,
    client,
    device_uuid: str,
    background_tasks: BackgroundTasks | None = None,
) -> set[str]:
    recovered = (
        recover_stale_mind_sync_jobs(deps, 
            client=client,
            device_uuid=device_uuid,
            background_tasks=background_tasks,
        )
        if background_tasks is not None
        else set()
    )
    try:
        cutoff = datetime.now(timezone.utc) - timedelta(minutes=_STALE_PENDING_MINUTES)
        stale_rows = (
            client.table("mind_sync_archives")
            .select("id, status, updated_at, created_at")
            .eq("device_uuid", device_uuid)
            .eq("status", "pending")
            .execute()
            .data
            or []
        )
        for row in stale_rows:
            archive_id = str(row.get("id") or "").strip()
            if (
                archive_id in recovered
                or not is_stale_resource(row, cutoff)
                or has_active_fresh_background_job(
                    client=client,
                    device_uuid=device_uuid,
                    job_type=_BACKGROUND_JOB_MIND_SYNC,
                    resource_id=archive_id,
                    cutoff=cutoff,
                )
            ):
                continue
            update = (
                client.table("mind_sync_archives")
                .update(
                    {
                        "status": "failed",
                        "error_code": _MIND_SYNC_ERROR_STALE,
                        "error_message": _MIND_SYNC_ERROR_MESSAGES[_MIND_SYNC_ERROR_STALE],
                        "updated_at": datetime.now(timezone.utc).isoformat(),
                    }
                )
                .eq("id", archive_id)
                .eq("device_uuid", device_uuid)
                .eq("status", "pending")
            )
            if row.get("updated_at"):
                update = update.eq("updated_at", row["updated_at"])
            update.execute()
        mark_stale_background_jobs_failed(
            client=client,
            device_uuid=device_uuid,
            job_type=_BACKGROUND_JOB_MIND_SYNC,
            stale_minutes=_STALE_PENDING_MINUTES,
            error_code=_MIND_SYNC_ERROR_STALE,
            error_message=_MIND_SYNC_ERROR_MESSAGES[_MIND_SYNC_ERROR_STALE],
        )
    except Exception:
        deps.logger.exception("Reap stale pending mind-sync failed: device_uuid=%s", device_uuid)
    return recovered


def generate_audio_and_update_archive(
    deps: MindSyncDeps,
    archive_id: str,
    device_uuid: str,
    script_text: str,
    tts_voice: str | None = None,
    speech_rate: str | None = None,
    background_job_id: str | None = None,
    hosts: list[str] | None = None,
) -> None:
    """Background worker: generate audio then update pending archive status."""
    client = scoped_client(deps.get_supabase_client(), device_uuid)
    mark_background_job_processing(
        client=client,
        device_uuid=device_uuid,
        job_id=background_job_id,
        job_type=_BACKGROUND_JOB_MIND_SYNC,
        resource_id=archive_id,
    )
    try:
        measured = {}
        if hosts:
            audio_url, lines = deps.synthesize_measured_podcast(script_text, device_uuid, hosts, speech_rate)
            measured = {"transcript": lines, "duration_sec": round(lines[-1]["endTime"])}
        else:
            audio_url = deps.synthesize_podcast_to_oss(script_text=script_text, device_uuid=device_uuid,
                                                  vcn=tts_voice, speech_rate=speech_rate)
        (
            client.table("mind_sync_archives")
            .update(
                {
                    **measured,
                    "audio_url": audio_url,
                    "status": "ready",
                    "error_code": None,
                    "error_message": None,
                    "updated_at": datetime.now(timezone.utc).isoformat(),
                }
            )
            .eq("id", archive_id)
            .eq("device_uuid", device_uuid)
            .execute()
        )
        mark_background_job_ready(
            client=client,
            device_uuid=device_uuid,
            job_id=background_job_id,
            job_type=_BACKGROUND_JOB_MIND_SYNC,
            resource_id=archive_id,
            metadata={"audio_url": audio_url},
        )
    except Exception as exc:
        deps.logger.exception("Mind sync background generation failed: archive_id=%s", archive_id)
        error_code = _classify_mind_sync_error(exc)
        (
            client.table("mind_sync_archives")
            .update(
                {
                    "status": "failed",
                    "error_code": error_code,
                    "error_message": _MIND_SYNC_ERROR_MESSAGES.get(error_code, _MIND_SYNC_FALLBACK_MESSAGE),
                    "updated_at": datetime.now(timezone.utc).isoformat(),
                }
            )
            .eq("id", archive_id)
            .eq("device_uuid", device_uuid)
            .execute()
        )
        mark_background_job_failed(
            client=client,
            device_uuid=device_uuid,
            job_id=background_job_id,
            job_type=_BACKGROUND_JOB_MIND_SYNC,
            resource_id=archive_id,
            error_code=error_code,
            error_message=_MIND_SYNC_ERROR_MESSAGES.get(error_code, _MIND_SYNC_FALLBACK_MESSAGE),
        )


def delete_mind_sync_audio_object(
    deps: MindSyncDeps,
    *,
    client,
    device_uuid: str,
    archive_id: str,
    audio_url: str,
) -> bool:
    audio_url = audio_url.strip()
    if not audio_url:
        return False
    allowed_prefix = f"podcasts/{device_uuid}/"
    try:
        return deps.delete_file_by_public_url(audio_url, allowed_prefix=allowed_prefix)
    except Exception as exc:
        deps.logger.warning(
            "Mind sync audio OSS deletion failed: archive_id=%s",
            archive_id,
            exc_info=True,
        )
        try:
            enqueued = deps.enqueue_pending_object_deletion_from_public_url(
                client=client,
                device_uuid=device_uuid,
                object_url=audio_url,
                allowed_prefix=allowed_prefix,
                source_type="mind_sync_archive",
                source_id=archive_id,
                last_error=exc,
            )
            if enqueued:
                deps.logger.info("Enqueued pending mind sync audio deletion: archive_id=%s", archive_id)
        except Exception:
            deps.logger.warning(
                "Pending mind sync audio deletion enqueue failed: archive_id=%s",
                archive_id,
                exc_info=True,
            )
        return False


def delete_background_jobs_for_archive(*, client, device_uuid: str, archive_id: str) -> None:
    try:
        (
            client.table("background_jobs")
            .delete()
            .eq("job_type", _BACKGROUND_JOB_MIND_SYNC)
            .eq("resource_id", archive_id)
            .eq("device_uuid", device_uuid)
            .execute()
        )
    except Exception:
        logger.warning("Background job cleanup skipped for deleted mind sync archive: archive_id=%s", archive_id, exc_info=True)


def fetch_pending_mind_sync_archive(client, device_uuid: str) -> dict | None:
    result = (
        client.table("mind_sync_archives")
        .select(_MIND_SYNC_TRIGGER_SELECT)
        .eq("device_uuid", device_uuid)
        .eq("status", "pending")
        .order("created_at", desc=True)
        .limit(1)
        .execute()
    )
    data = result.data or []
    return data[0] if data else None


def fetch_latest_mind_sync_archive(client, device_uuid: str, *, ready_only: bool = False) -> dict | None:
    query = (
        client.table("mind_sync_archives")
        .select(_MIND_SYNC_TRIGGER_SELECT)
        .eq("device_uuid", device_uuid)
    )
    if ready_only:
        query = query.eq("status", "ready")
    result = query.order("created_at", desc=True).limit(1).execute()
    data = result.data or []
    return data[0] if data else None


def fetch_recent_mind_sync_documents(client, device_uuid: str, limit: int) -> list[dict]:
    result = (
        client.table("documents")
        .select("id, title, raw_content, created_at")
        .eq("device_uuid", device_uuid)
        .order("created_at", desc=True)
        .limit(limit)
        .execute()
    )
    return result.data or []


def count_mind_sync_new_documents(
    client,
    device_uuid: str,
    latest_archive_at: datetime | None,
) -> int:
    query = (
        client.table("documents")
        .select("id, created_at")
        .eq("device_uuid", device_uuid)
    )
    if latest_archive_at is not None:
        query = query.gt("created_at", latest_archive_at.isoformat())
    result = query.execute()
    return len(result.data or [])


def create_mind_sync_archive(
    deps: MindSyncDeps,
    *,
    client,
    background_tasks: BackgroundTasks,
    device_uuid: str,
    docs: list[dict],
    force_regenerate: bool,
    tts_voice: str | None,
    speech_rate: str | None,
    trigger_source: str,
    hosts: list[str] | None = None,
    mode: str = "overview",
    focus_topic: str = "",
    target_length: str = "medium",
    density: str = "balanced",
) -> MindSyncTriggerResponse:
    source_doc_ids = [str(item["id"]) for item in docs]
    has_custom_options = (
        mode != "overview"
        or bool((focus_topic or "").strip())
        or target_length != "medium"
        or density != "balanced"
    )
    if has_custom_options and docs:
        from app.services.podcast_planner_service import plan_podcast_episode

        plan = plan_podcast_episode(
            docs=docs,
            scope="mind_sync",
            mode=mode,  # type: ignore[arg-type]
            focus_topic=focus_topic,
            target_length=target_length,  # type: ignore[arg-type]
            density=density,  # type: ignore[arg-type]
            host_a=(hosts[0] if hosts else settings.qwen_tts_voice_a),
            host_b=(hosts[1] if hosts and len(hosts) > 1 else settings.qwen_tts_voice_b),
            speech_rate=(speech_rate or "normal"),  # type: ignore[arg-type]
            use_llm=False,
        )
        theme = plan.theme
        script_text = "\n".join(f"{seg.speaker}：{seg.text}" for seg in plan.segments)
    else:
        theme, script_text = deps.build_theme_and_script(docs, force_regenerate)

    result = (
        client.table("mind_sync_archives")
        .insert(
            {
                "device_uuid": device_uuid,
                "theme": theme,
                "script_text": script_text,
                "audio_url": "",
                "status": "pending",
                "error_code": None,
                "error_message": None,
                "progress_sec": 0,
                "duration_sec": 0,
                "source_doc_ids": source_doc_ids,
            }
        )
        .execute()
    )

    data = result.data or []
    if not data:
        raise HTTPException(status_code=500, detail="Failed to create mind sync archive")

    created = data[0]
    background_job_id = create_background_job(
        client=client,
        device_uuid=device_uuid,
        job_type=_BACKGROUND_JOB_MIND_SYNC,
        resource_id=str(created["id"]),
        metadata={
            "theme": theme,
            "source_doc_ids": source_doc_ids,
            "trigger_source": trigger_source,
            "hosts": hosts,
            "tts_voice": tts_voice,
            "speech_rate": speech_rate,
        },
    )
    deps.schedule_background_task(background_tasks,
        deps.generate_audio_and_update_archive,
        str(created["id"]),
        device_uuid,
        script_text,
        tts_voice,
        speech_rate,
        background_job_id,
        *([hosts] if hosts else []),
    )
    return deps.to_trigger_response(created)
