"""Mind sync APIs for Quest 3.4."""

from collections import Counter
from datetime import datetime, timedelta, timezone
import functools
import logging
import threading
from uuid import UUID
from weakref import WeakValueDictionary

import anyio
from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Query

from app.core.background_executor import schedule_background_task
from app.core.config import settings
from app.core.db import get_supabase_client
from app.core.deps import get_device_uuid
from app.core.errors import internal_error
from app.core.rate_limit import enforce_paid_rate_limit
from app.core.scoped_db import scoped_client
from app.schemas.mind_sync import (
    MindSyncAutoTriggerRequest,
    MindSyncAutoTriggerResponse,
    MindSyncDeleteResponse,
    MindSyncLatestResponse,
    MindSyncProgressUpdateRequest,
    MindSyncProgressUpdateResponse,
    MindSyncTriggerRequest,
    MindSyncTriggerResponse,
)
from app.services import mind_sync_service as svc
from app.services.background_job_service import (
    create_background_job,
    mark_background_job_failed,
)
from app.services.mind_sync_script_service import (
    _BACKGROUND_JOB_MIND_SYNC,
    _CN_STOPWORDS,
    _EN_STOPWORDS,
    _MIND_SYNC_ERROR_AUTH,
    _MIND_SYNC_ERROR_INVALID_PARAM,
    _MIND_SYNC_ERROR_MESSAGES,
    _MIND_SYNC_ERROR_NETWORK,
    _MIND_SYNC_ERROR_RATE_LIMIT,
    _MIND_SYNC_ERROR_STALE,
    _MIND_SYNC_ERROR_TIMEOUT,
    _MIND_SYNC_ERROR_UNKNOWN,
    _MIND_SYNC_FALLBACK_MESSAGE,
    _build_theme_and_script,
    _classify_mind_sync_error,
    _extract_terms,
    _normalize_comparable,
    _normalize_term,
    _parse_archive_datetime,
    _pick_summary_sentence,
    _safe_script_title,
    _strip_inline_markdown,
    _to_latest_response,
    _to_trigger_response,
)
from app.services.mind_sync_service import (
    MindSyncDeps,
    _MIND_SYNC_TRIGGER_SELECT,
    _STALE_PENDING_MINUTES,
    count_mind_sync_new_documents as _count_mind_sync_new_documents,
    delete_background_jobs_for_archive as _delete_background_jobs_for_archive,
    fetch_latest_mind_sync_archive as _fetch_latest_mind_sync_archive,
    fetch_pending_mind_sync_archive as _fetch_pending_mind_sync_archive,
    fetch_recent_mind_sync_documents as _fetch_recent_mind_sync_documents,
)
from app.services.object_deletion_service import enqueue_pending_object_deletion_from_public_url
from app.services.tts_service import synthesize_measured_podcast, synthesize_podcast_to_oss
from app.utils.oss_client import delete_file_by_public_url

router = APIRouter(prefix="/api/v1/mind-sync", tags=["Mind Sync"])
logger = logging.getLogger(__name__)

_locks = WeakValueDictionary()
_locks_guard = threading.Lock()


def _get_mind_sync_lock(device_uuid: str) -> threading.Lock:
    with _locks_guard:
        lock = _locks.get(device_uuid)
        if lock is None:
            lock = _locks[device_uuid] = threading.Lock()
        return lock


def _offload_sync_route(fn):
    @functools.wraps(fn)
    async def wrapper(*args, **kwargs):
        return await anyio.to_thread.run_sync(functools.partial(fn, *args, **kwargs))

    return wrapper


def _deps() -> MindSyncDeps:
    return MindSyncDeps(
        get_supabase_client=get_supabase_client,
        build_theme_and_script=_build_theme_and_script,
        synthesize_measured_podcast=synthesize_measured_podcast,
        synthesize_podcast_to_oss=synthesize_podcast_to_oss,
        delete_file_by_public_url=delete_file_by_public_url,
        enqueue_pending_object_deletion_from_public_url=enqueue_pending_object_deletion_from_public_url,
        schedule_background_task=schedule_background_task,
        logger=logger,
        reap_stale_pending=_reap_stale_pending,
        generate_audio_and_update_archive=_generate_audio_and_update_archive,
        fetch_pending_mind_sync_archive=_fetch_pending_mind_sync_archive,
        fetch_recent_mind_sync_documents=_fetch_recent_mind_sync_documents,
        create_mind_sync_archive=_create_mind_sync_archive,
        to_trigger_response=_to_trigger_response,
    )


def _recover_stale_mind_sync_jobs(*, client, device_uuid: str, background_tasks: BackgroundTasks) -> set[str]:
    return svc.recover_stale_mind_sync_jobs(
        _deps(), client=client, device_uuid=device_uuid, background_tasks=background_tasks,
    )


def _reap_stale_pending(
    client,
    device_uuid: str,
    background_tasks: BackgroundTasks | None = None,
) -> set[str]:
    return svc.reap_stale_pending(_deps(), client, device_uuid, background_tasks=background_tasks)


def _generate_audio_and_update_archive(
    archive_id: str,
    device_uuid: str,
    script_text: str,
    tts_voice: str | None = None,
    speech_rate: str | None = None,
    background_job_id: str | None = None,
    hosts: list[str] | None = None,
) -> None:
    return svc.generate_audio_and_update_archive(
        _deps(), archive_id, device_uuid, script_text,
        tts_voice=tts_voice, speech_rate=speech_rate,
        background_job_id=background_job_id, hosts=hosts,
    )


def _delete_mind_sync_audio_object(*, client, device_uuid: str, archive_id: str, audio_url: str) -> bool:
    return svc.delete_mind_sync_audio_object(
        _deps(), client=client, device_uuid=device_uuid,
        archive_id=archive_id, audio_url=audio_url,
    )


def _create_mind_sync_archive(*args, **kwargs):
    return svc.create_mind_sync_archive(_deps(), *args, **kwargs)




@router.post("/trigger", response_model=MindSyncTriggerResponse, status_code=201, dependencies=[Depends(enforce_paid_rate_limit)])
async def retired_trigger_mind_sync(
    payload: MindSyncTriggerRequest,
    background_tasks: BackgroundTasks,
    device_uuid: str = Depends(get_device_uuid),
) -> MindSyncTriggerResponse:
    raise HTTPException(status_code=410, detail={
        "code": "legacy_podcast_retired",
        "message": "旧版思想织锦生成接口已下线，请使用 /api/v1/podcasts/episodes/generate",
    })


# Compatibility for direct Python callers only; this function is not an HTTP route.
@_offload_sync_route
def trigger_mind_sync(
    payload: MindSyncTriggerRequest,
    background_tasks: BackgroundTasks,
    device_uuid: str = Depends(get_device_uuid),
) -> MindSyncTriggerResponse:
    """Manual trigger endpoint for latest mind sync archive generation."""
    with _get_mind_sync_lock(device_uuid):
        return _trigger_mind_sync_sync(payload, background_tasks, device_uuid)


def _trigger_mind_sync_sync(
    payload: MindSyncTriggerRequest, background_tasks: BackgroundTasks, device_uuid: str,
) -> MindSyncTriggerResponse:
    try:
        client = scoped_client(get_supabase_client(), device_uuid)
        _reap_stale_pending(client, device_uuid, background_tasks=background_tasks)
        # 去重：已有在途 pending 时直接返回它，不再重复生成（防刷接口堆积 pending）。
        existing_pending = _fetch_pending_mind_sync_archive(client, device_uuid)
        if existing_pending:
            return _to_trigger_response(existing_pending)
        if payload.source_doc_ids is None:
            docs = _fetch_recent_mind_sync_documents(client, device_uuid, 5)
        else:
            source_ids = [str(value) for value in payload.source_doc_ids]
            docs = (client.table("documents").select("id,title,raw_content,created_at")
                    .in_("id", source_ids).execute().data or []) if source_ids else []
            by_id = {str(row["id"]): row for row in docs}
            if any(doc_id not in by_id for doc_id in source_ids):
                raise HTTPException(status_code=404, detail="本期来源文档未同步到当前设备的业务账户")
            docs = [by_id[doc_id] for doc_id in source_ids]
        return _create_mind_sync_archive(
            client=client,
            device_uuid=device_uuid,
            background_tasks=background_tasks,
            docs=docs,
            force_regenerate=payload.force_regenerate,
            tts_voice=payload.tts_voice,
            speech_rate=payload.speech_rate,
            trigger_source="manual",
            hosts=[payload.host_a or settings.qwen_tts_voice_a, payload.host_b or settings.qwen_tts_voice_b] if payload.host_a or payload.host_b else None,
            mode=payload.mode,
            focus_topic=payload.focus_topic,
            target_length=payload.target_length,
            density=payload.density,
        )
    except HTTPException:
        raise
    except Exception as exc:
        raise internal_error(exc, label="Mind sync trigger failed") from exc


@router.post(
    "/auto-trigger-if-needed",
    response_model=MindSyncAutoTriggerResponse,
    dependencies=[Depends(enforce_paid_rate_limit)],
)
async def retired_auto_trigger_mind_sync_if_needed(
    payload: MindSyncAutoTriggerRequest,
    background_tasks: BackgroundTasks,
    device_uuid: str = Depends(get_device_uuid),
) -> MindSyncAutoTriggerResponse:
    raise HTTPException(status_code=410, detail={
        "code": "legacy_podcast_retired",
        "message": "旧版思想织锦生成接口已下线，请使用 /api/v1/podcasts/episodes/generate",
    })


# Compatibility for direct Python callers only; this function is not an HTTP route.
@_offload_sync_route
def auto_trigger_mind_sync_if_needed(
    payload: MindSyncAutoTriggerRequest,
    background_tasks: BackgroundTasks,
    device_uuid: str = Depends(get_device_uuid),
) -> MindSyncAutoTriggerResponse:
    """Lightweight entry-time auto trigger for periodic mind sync archives."""
    if not payload.enabled:
        return MindSyncAutoTriggerResponse(
            status="skipped",
            reason="disabled",
            period_days=payload.period_days,
            min_new_docs=payload.min_new_docs,
        )

    with _get_mind_sync_lock(device_uuid):
        return _auto_trigger_mind_sync_if_needed_sync(payload, background_tasks, device_uuid)


def _auto_trigger_mind_sync_if_needed_sync(
    payload: MindSyncAutoTriggerRequest, background_tasks: BackgroundTasks, device_uuid: str,
) -> MindSyncAutoTriggerResponse:
    try:
        client = scoped_client(get_supabase_client(), device_uuid)
        _reap_stale_pending(client, device_uuid, background_tasks=background_tasks)
        pending = _fetch_pending_mind_sync_archive(client, device_uuid)
        if pending:
            pending_at = _parse_archive_datetime(pending.get("created_at"))
            next_at = pending_at + timedelta(days=payload.period_days) if pending_at else None
            return MindSyncAutoTriggerResponse(
                status="skipped",
                reason="pending_exists",
                archive=None,
                latest_archive_at=pending_at,
                next_eligible_at=next_at,
                new_doc_count=0,
                period_days=payload.period_days,
                min_new_docs=payload.min_new_docs,
            )

        latest_archive = _fetch_latest_mind_sync_archive(client, device_uuid, ready_only=True)
        latest_archive_at = _parse_archive_datetime(latest_archive.get("created_at")) if latest_archive else None
        next_eligible_at = (
            latest_archive_at + timedelta(days=payload.period_days)
            if latest_archive_at
            else None
        )
        docs = _fetch_recent_mind_sync_documents(client, device_uuid, payload.max_source_docs)
        if not docs:
            return MindSyncAutoTriggerResponse(
                status="skipped",
                reason="no_documents",
                archive=None,
                latest_archive_at=latest_archive_at,
                next_eligible_at=next_eligible_at,
                new_doc_count=0,
                period_days=payload.period_days,
                min_new_docs=payload.min_new_docs,
            )

        now = datetime.now(timezone.utc)
        if latest_archive_at and next_eligible_at and now < next_eligible_at:
            return MindSyncAutoTriggerResponse(
                status="skipped",
                reason="not_due",
                archive=None,
                latest_archive_at=latest_archive_at,
                next_eligible_at=next_eligible_at,
                new_doc_count=_count_mind_sync_new_documents(client, device_uuid, latest_archive_at),
                period_days=payload.period_days,
                min_new_docs=payload.min_new_docs,
            )

        new_doc_count = _count_mind_sync_new_documents(client, device_uuid, latest_archive_at)
        if new_doc_count < payload.min_new_docs:
            return MindSyncAutoTriggerResponse(
                status="skipped",
                reason="not_enough_new_docs",
                archive=None,
                latest_archive_at=latest_archive_at,
                next_eligible_at=next_eligible_at,
                new_doc_count=new_doc_count,
                period_days=payload.period_days,
                min_new_docs=payload.min_new_docs,
            )

        if payload.dry_run:
            return MindSyncAutoTriggerResponse(
                status="skipped",
                reason="dry_run",
                archive=None,
                latest_archive_at=latest_archive_at,
                next_eligible_at=next_eligible_at,
                new_doc_count=new_doc_count,
                period_days=payload.period_days,
                min_new_docs=payload.min_new_docs,
            )

        archive = _create_mind_sync_archive(
            client=client,
            background_tasks=background_tasks,
            device_uuid=device_uuid,
            docs=docs,
            force_regenerate=False,
            tts_voice=None,
            speech_rate="normal",
            trigger_source="auto",
            hosts=[payload.host_a or settings.qwen_tts_voice_a, payload.host_b or settings.qwen_tts_voice_b] if payload.host_a or payload.host_b else None,
        )
        return MindSyncAutoTriggerResponse(
            status="triggered",
            reason="triggered",
            archive=archive,
            latest_archive_at=latest_archive_at,
            next_eligible_at=next_eligible_at,
            new_doc_count=new_doc_count,
            period_days=payload.period_days,
            min_new_docs=payload.min_new_docs,
        )
    except HTTPException:
        raise
    except Exception as exc:
        raise internal_error(exc, label="Mind sync auto trigger failed") from exc


@router.get("/latest", response_model=MindSyncLatestResponse | None)
@_offload_sync_route
def get_latest_mind_sync(
    background_tasks: BackgroundTasks,
    device_uuid: str = Depends(get_device_uuid),
) -> MindSyncLatestResponse | None:
    """Return latest mind sync archive for current anonymous device, or null if none exists."""
    try:
        client = scoped_client(get_supabase_client(), device_uuid)
        _reap_stale_pending(client, device_uuid, background_tasks=background_tasks)
        result = (
            client.table("mind_sync_archives")
            .select("id, device_uuid, theme, status, audio_url, script_text, error_code, error_message, source_doc_ids, transcript, progress_sec, duration_sec, created_at")
            .eq("device_uuid", device_uuid)
            .order("created_at", desc=True)
            .limit(1)
            .execute()
        )
        data = result.data or []
        if not data:
            return None
        return _to_latest_response(data[0])
    except HTTPException:
        raise
    except Exception as exc:
        raise internal_error(exc, label="Get latest mind sync failed") from exc


@router.get("/archives", response_model=list[MindSyncLatestResponse])
@_offload_sync_route
def list_mind_sync_archives(
    background_tasks: BackgroundTasks,
    device_uuid: str = Depends(get_device_uuid),
    limit: int = Query(default=20, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
) -> list[MindSyncLatestResponse]:
    """Return latest archives list for current anonymous device."""
    try:
        client = scoped_client(get_supabase_client(), device_uuid)
        _reap_stale_pending(client, device_uuid, background_tasks=background_tasks)
        result = (
            client.table("mind_sync_archives")
            .select("id, device_uuid, theme, status, audio_url, script_text, error_code, error_message, source_doc_ids, transcript, progress_sec, duration_sec, created_at")
            .eq("device_uuid", device_uuid)
            .order("created_at", desc=True)
            .range(offset, offset + limit - 1)
            .execute()
        )
        data = result.data or []
        return [_to_latest_response(item) for item in data]
    except Exception as exc:
        raise internal_error(exc, label="List mind sync archives failed") from exc


@router.delete("/{archive_id}", response_model=MindSyncDeleteResponse)
@_offload_sync_route
def delete_mind_sync_archive(
    archive_id: UUID,
    device_uuid: str = Depends(get_device_uuid),
) -> MindSyncDeleteResponse:
    """Delete one mind-sync archive and its cloud audio for this device."""
    try:
        client = scoped_client(get_supabase_client(), device_uuid)
        result = (
            client.table("mind_sync_archives")
            .select("id, device_uuid, audio_url, status")
            .eq("id", str(archive_id))
            .eq("device_uuid", device_uuid)
            .limit(1)
            .execute()
        )
        data = result.data or []
        if not data:
            raise HTTPException(status_code=404, detail="Mind sync archive not found")

        archive = data[0]
        if archive.get("status") == "pending":
            raise HTTPException(status_code=409, detail="Archive generation is still in progress")

        deleted_audio = _delete_mind_sync_audio_object(
            client=client,
            device_uuid=device_uuid,
            archive_id=str(archive_id),
            audio_url=str(archive.get("audio_url") or ""),
        )
        _delete_background_jobs_for_archive(
            client=client,
            device_uuid=device_uuid,
            archive_id=str(archive_id),
        )
        (
            client.table("mind_sync_archives")
            .delete()
            .eq("id", str(archive_id))
            .eq("device_uuid", device_uuid)
            .execute()
        )
        return MindSyncDeleteResponse(
            archive_id=archive_id,
            deleted=True,
            deleted_audio=deleted_audio,
        )
    except HTTPException:
        raise
    except Exception as exc:
        raise internal_error(exc, label="Delete mind sync archive failed") from exc


@router.post("/{archive_id}/retry", response_model=MindSyncTriggerResponse, dependencies=[Depends(enforce_paid_rate_limit)])
@_offload_sync_route
def retry_mind_sync_archive(
    archive_id: UUID,
    background_tasks: BackgroundTasks,
    payload: MindSyncTriggerRequest | None = None,
    device_uuid: str = Depends(get_device_uuid),
) -> MindSyncTriggerResponse:
    """Retry failed mind sync archive generation for current device."""
    try:
        client = scoped_client(get_supabase_client(), device_uuid)
        query_result = (
            client.table("mind_sync_archives")
            .select("id, device_uuid, theme, script_text, status, audio_url, error_code, error_message, source_doc_ids, created_at")
            .eq("id", str(archive_id))
            .eq("device_uuid", device_uuid)
            .limit(1)
            .execute()
        )
        existing = (query_result.data or [])
        if not existing:
            raise HTTPException(status_code=404, detail="Mind sync archive not found")

        archive = existing[0]
        if archive.get("status") != "failed":
            raise HTTPException(status_code=400, detail="Only failed archive can be retried")

        update_result = (
            client.table("mind_sync_archives")
            .update(
                {
                    "status": "pending",
                    "audio_url": "",
                    "error_code": None,
                    "error_message": None,
                    "updated_at": datetime.now(timezone.utc).isoformat(),
                }
            )
            .eq("id", str(archive_id))
            .eq("device_uuid", device_uuid)
            .eq("status", "failed")
            .execute()
        )
        updated = (update_result.data or [])
        if not updated:
            # CAS：状态已不是 failed（多为另一并发 retry 抢先翻成 pending）→ 不重复派发。
            raise HTTPException(status_code=409, detail="Archive not in retryable state")

        hosts = ([payload.host_a or settings.qwen_tts_voice_a, payload.host_b or settings.qwen_tts_voice_b] if payload.host_a or payload.host_b else None) if payload else None
        background_job_id = create_background_job(
            client=client,
            device_uuid=device_uuid,
            job_type=_BACKGROUND_JOB_MIND_SYNC,
            resource_id=str(archive_id),
            metadata={
                "theme": archive.get("theme"),
                "source_doc_ids": archive.get("source_doc_ids") or [],
                "retry": True,
                "hosts": hosts,
                "tts_voice": payload.tts_voice if payload else None,
                "speech_rate": payload.speech_rate if payload else None,
            },
        )
        schedule_background_task(background_tasks,
            _generate_audio_and_update_archive,
            str(archive_id),
            device_uuid,
            archive.get("script_text", ""),
            payload.tts_voice if payload else None,
            payload.speech_rate if payload else None,
            background_job_id,
            *([hosts] if hosts else []),
        )
        return _to_trigger_response(updated[0])
    except HTTPException:
        raise
    except Exception as exc:
        raise internal_error(exc, label="Retry mind sync failed") from exc


@router.put("/{archive_id}/progress", response_model=MindSyncProgressUpdateResponse)
@_offload_sync_route
def update_mind_sync_progress(
    archive_id: UUID,
    payload: MindSyncProgressUpdateRequest,
    device_uuid: str = Depends(get_device_uuid),
) -> MindSyncProgressUpdateResponse:
    """Update playback progress for a specific archive of current device."""
    if payload.progress_sec < 0:
        raise HTTPException(status_code=400, detail="progress_sec must be >= 0")
    if payload.duration_sec < 0:
        raise HTTPException(status_code=400, detail="duration_sec must be >= 0")

    try:
        client = scoped_client(get_supabase_client(), device_uuid)
        result = (
            client.table("mind_sync_archives")
            .update(
                {
                    "progress_sec": payload.progress_sec,
                    "duration_sec": payload.duration_sec,
                    "updated_at": datetime.now(timezone.utc).isoformat(),
                }
            )
            .eq("id", str(archive_id))
            .eq("device_uuid", device_uuid)
            .execute()
        )

        data = result.data or []
        if not data:
            raise HTTPException(status_code=404, detail="Mind sync archive not found")

        item = data[0]
        return MindSyncProgressUpdateResponse(
            archive_id=item["id"],
            device_uuid=item["device_uuid"],
            progress_sec=item.get("progress_sec", 0),
            duration_sec=item.get("duration_sec", 0),
            updated_at=item["updated_at"],
        )
    except HTTPException:
        raise
    except Exception as exc:
        raise internal_error(exc, label="Update mind sync progress failed") from exc
